import fs from 'node:fs';
import path from 'node:path';
import type { AgentOpsPaths } from '../config/paths.js';
import type { TimelineStep, TimelineToolCall } from '../types/contracts.js';
import {
  estimateJsonTokens,
  estimateTextTokens,
} from '../utils/token-estimate.js';
import {
  sanitizeSecretString,
  sanitizeToolValue,
  truncateString,
} from '../utils/security.js';
import {
  appendFtsChunk,
  buildPreview,
  bumpModelUsage,
  bumpToolUsage,
  normalizeTitle,
  pickPrimaryModel,
  safeJsonParse,
  type DiscoveredFileItem,
  type ParsedModelUsage,
  type ParsedSessionIndexRecord,
  type ParsedSessionReplayResult,
  type ParsedToolUsage,
} from './types.js';

/**
 * 豆包（Doubao 桌面端 agent 模式）本地会话解析（只读）。
 *
 * 数据位置：
 *   <Doubao>/Default/.doubao/agent_mode/workspace/.sessions/<sessionId>/
 *     agents/<agentId>/system/trajectory.jsonl   ← OpenAI 风格消息流
 *     agents/<agentId>/system/assignment.md      ← 角色 / 创建时间 / 每轮需求（带时间戳）
 *
 * 说明：本地 trajectory 不含 timestamp 与 token usage 字段，因此
 * 时间取 assignment.md 的创建时间与文件 mtime，精确 token 记 0，
 * 另按消息文本字符量写入 est_tokens_input / est_tokens_output 估算字段；
 * 会话仍然贡献消息数、工具调用数、思考/错误与全文检索。
 * 主 Agent（m_ 前缀 / Role: main）作为会话主体，Organizer（o_）与
 * Subagent（s_）作为子会话挂到 parent_session_id 下。
 */

const DOUBAO_PROVIDER = 'doubao';
const NEEDS_HEADER_RE = /^## \[([^\]]+)\]\s*需求\s*$/gm;

export function discoverDoubaoFiles(paths: AgentOpsPaths): DiscoveredFileItem[] {
  const root = paths.doubaoAgentSessionsDir;
  if (!fs.existsSync(root)) return [];
  const results: DiscoveredFileItem[] = [];
  let sessionDirs: fs.Dirent[];
  try {
    sessionDirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const sEntry of sessionDirs) {
    if (!sEntry.isDirectory()) continue;
    const agentsDir = path.join(root, sEntry.name, 'agents');
    if (!fs.existsSync(agentsDir)) continue;
    let agents: fs.Dirent[];
    try {
      agents = fs.readdirSync(agentsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const aEntry of agents) {
      if (!aEntry.isDirectory()) continue;
      const filePath = path.join(agentsDir, aEntry.name, 'system', 'trajectory.jsonl');
      if (!fs.existsSync(filePath)) continue;
      try {
        const st = fs.statSync(filePath);
        results.push({
          sourceKey: filePath,
          filePath,
          mtimeMs: Math.round(st.mtimeMs),
          sizeBytes: st.size,
        });
      } catch {
        // ignore vanished file
      }
    }
  }
  return results;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function readStr(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function parseMaybeJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

function parseIsoMs(raw: string): number {
  const cleaned = raw.trim().replace(/(\.\d{3})\d+/, '$1');
  if (!cleaned) return 0;
  const parsed = Date.parse(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

interface DoubaoNeed {
  ts: number;
  text: string;
}

interface DoubaoAssignment {
  role: string;
  createdMs: number;
  needs: DoubaoNeed[];
}

function parseDoubaoAssignment(raw: string): DoubaoAssignment {
  let role = '';
  const roleMatch = raw.match(/^-\s*Role:\s*(\S+)/m);
  if (roleMatch) role = roleMatch[1]!.trim().toLowerCase();
  let createdMs = 0;
  const createdMatch = raw.match(/^-\s*Created:\s*([^\n]+)/m);
  if (createdMatch) createdMs = parseIsoMs(createdMatch[1]!);

  const needs: DoubaoNeed[] = [];
  const matches = Array.from(raw.matchAll(NEEDS_HEADER_RE));
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? raw.length) : raw.length;
    const text = raw.slice(start, end).trim();
    const ts = parseIsoMs(m[1] ?? '');
    if (text) needs.push({ ts, text });
  }
  return { role, createdMs, needs };
}

function extractDoubaoContent(content: unknown): { text: string; thinking: string } {
  if (typeof content === 'string') return { text: content.trim(), thinking: '' };
  if (!Array.isArray(content)) return { text: '', thinking: '' };
  const texts: string[] = [];
  const thinkings: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      texts.push(block);
      continue;
    }
    const rec = asRecord(block);
    if (!rec) continue;
    const type = readStr(rec.type).toLowerCase();
    const text = typeof rec.text === 'string' ? rec.text : '';
    if (type === 'thinking' || type === 'reasoning' || type === 'reasoning_text') {
      if (text) thinkings.push(text);
    } else if (text) {
      texts.push(text);
    }
  }
  return { text: texts.join('\n').trim(), thinking: thinkings.join('\n').trim() };
}

function parseExitCode(text: string): number | null {
  const m = text.match(/exited with code (\d+)/i) || text.match(/exit code[:= ]+(\d+)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

interface DoubaoPathInfo {
  sessionId: string;
  agentId: string;
  agentDir: string;
  sessionDir: string;
}

function parseDoubaoFilePath(filePath: string): DoubaoPathInfo | null {
  const systemDir = path.dirname(filePath);
  const agentDir = path.dirname(systemDir);
  const agentsDir = path.dirname(agentDir);
  const sessionDir = path.dirname(agentsDir);
  if (path.basename(agentsDir) !== 'agents') return null;
  return {
    sessionId: path.basename(sessionDir),
    agentId: path.basename(agentDir),
    agentDir,
    sessionDir,
  };
}

interface DoubaoRecord {
  role?: string;
  content?: unknown;
  tool_calls?: unknown;
  tool_call_id?: string;
}

export function parseDoubaoFile(
  filePath: string,
  opts: { maxBodyFtsChars: number; includeSteps: boolean },
): ParsedSessionReplayResult {
  const st = fs.statSync(filePath);
  const info = parseDoubaoFilePath(filePath);
  const sessionId = info?.sessionId ?? path.basename(path.dirname(path.dirname(path.dirname(filePath))));
  const agentId = info?.agentId ?? 'main';
  const sessionDir = info?.sessionDir ?? path.dirname(path.dirname(path.dirname(path.dirname(filePath))));

  let assignment: DoubaoAssignment = { role: '', createdMs: 0, needs: [] };
  const assignmentPath = path.join(path.dirname(filePath), 'assignment.md');
  try {
    if (fs.existsSync(assignmentPath)) {
      assignment = parseDoubaoAssignment(fs.readFileSync(assignmentPath, 'utf8'));
    }
  } catch {
    // ignore unreadable assignment
  }

  let startedAt = assignment.createdMs || (assignment.needs[0]?.ts ?? 0) || 0;
  if (startedAt === 0) {
    try {
      const dst = fs.statSync(sessionDir);
      startedAt = Math.round(dst.birthtimeMs || dst.ctimeMs || 0);
    } catch {
      startedAt = 0;
    }
  }
  const updatedAt = Math.round(st.mtimeMs);

  const roleLower = assignment.role;
  const isMain =
    roleLower === 'main' ||
    (!roleLower && (agentId.startsWith('m_') || !agentId.startsWith('o_') && !agentId.startsWith('s_')));
  const agentRole =
    roleLower || (isMain ? 'main' : agentId.startsWith('o_') ? 'organizer' : 'subagent');

  let titleCandidate = assignment.needs[0]?.text
    ? assignment.needs[0].text.split('\n')[0]!.trim().slice(0, 100)
    : '';
  let previewCandidate = assignment.needs[0]?.text ?? '';
  let firstUserText = '';
  let firstAssistantText = '';
  let messageCount = 0;
  let stepCount = 0;
  let toolCallCount = 0;
  let toolErrorCount = 0;
  let hasThinking = false;
  let hasToolError = false;
  let estInputTokens = 0;
  let estOutputTokens = 0;

  const modelMap = new Map<string, ParsedModelUsage>();
  const toolMap = new Map<string, ParsedToolUsage>();
  const toolCallById = new Map<string, { name: string; tc?: TimelineToolCall }>();
  const steps: TimelineStep[] = [];
  const ftsChunks: string[] = [];
  const ftsLen = { len: 0 };

  const rawContent = fs.readFileSync(filePath, 'utf8');
  for (const line of rawContent.split('\n')) {
    if (!line.trim()) continue;
    const ev = safeJsonParse<DoubaoRecord>(line);
    if (!ev || typeof ev !== 'object') continue;

    if (ev.role === 'user') {
      const { text } = extractDoubaoContent(ev.content);
      if (!text) continue;
      messageCount += 1;
      stepCount += 1;
      if (!firstUserText) firstUserText = text;
      if (!titleCandidate) titleCandidate = text.slice(0, 80);
      if (!previewCandidate) previewCandidate = text;
      estInputTokens += estimateTextTokens(text);
      appendFtsChunk(ftsChunks, ftsLen, text, opts.maxBodyFtsChars);
      if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'user',
          timestamp: null,
          text: truncateString(sanitizeSecretString(text), 64 * 1024),
        });
      }
      continue;
    }

    if (ev.role === 'assistant') {
      const { text, thinking } = extractDoubaoContent(ev.content);
      const rawCalls = Array.isArray(ev.tool_calls) ? ev.tool_calls : [];
      if (!text && !thinking && rawCalls.length === 0) continue;

      messageCount += 1;
      if (thinking) estOutputTokens += estimateTextTokens(thinking);
      if (text) estOutputTokens += estimateTextTokens(text);
      if (thinking) hasThinking = true;
      if (text) {
        if (!firstAssistantText) firstAssistantText = text;
        appendFtsChunk(ftsChunks, ftsLen, text, opts.maxBodyFtsChars);
      }

      bumpModelUsage(modelMap, DOUBAO_PROVIDER, 'doubao', { calls: 1 });

      if (text || thinking) {
        stepCount += 1;
        if (opts.includeSteps) {
          steps.push({
            index: steps.length,
            kind: 'assistant',
            timestamp: null,
            model: 'doubao',
            provider: DOUBAO_PROVIDER,
            text: text ? truncateString(sanitizeSecretString(text), 64 * 1024) : undefined,
            thinking: thinking
              ? truncateString(sanitizeSecretString(thinking), 64 * 1024)
              : undefined,
          });
        }
      }

      if (thinking && opts.includeSteps) {
        // thinking 与文本同处一条 assistant 记录时已并入 text 步骤；此处不重复建步
      }

      for (const rawCall of rawCalls) {
        const callRec = asRecord(rawCall);
        if (!callRec) continue;
        const fn = asRecord(callRec.function) ?? callRec;
        const name = readStr(fn.name) || 'unknown';
        const callId = readStr(callRec.id) || `call_${toolCallCount}`;
        const args = parseMaybeJson(fn.arguments ?? fn.input ?? {});
        estOutputTokens += estimateJsonTokens(args);
        toolCallCount += 1;
        bumpToolUsage(toolMap, name, { calls: 1, errors: 0 });
        const tc: TimelineToolCall | undefined = opts.includeSteps
          ? {
              callId,
              name,
              args: sanitizeToolValue(args ?? {}),
              status: 'completed',
            }
          : undefined;
        toolCallById.set(callId, { name, tc });
        stepCount += 1;
        if (opts.includeSteps) {
          steps.push({
            index: steps.length,
            kind: 'tool',
            timestamp: null,
            model: 'doubao',
            provider: DOUBAO_PROVIDER,
            toolCalls: tc ? [tc] : undefined,
          });
        }
      }
      continue;
    }

    if (ev.role === 'tool') {
      const { text } = extractDoubaoContent(ev.content);
      estInputTokens += estimateTextTokens(text);
      const callId = readStr(ev.tool_call_id);
      const linked = toolCallById.get(callId);
      const safeOut = sanitizeSecretString(text);
      const exitCode = parseExitCode(safeOut);
      const isErr = exitCode !== null && exitCode !== 0;
      if (isErr) {
        toolErrorCount += 1;
        hasToolError = true;
        bumpToolUsage(toolMap, linked?.name ?? 'unknown', { calls: 0, errors: 1 });
      }
      if (linked?.tc) {
        if (exitCode !== null) linked.tc.exitCode = exitCode;
        linked.tc.output = truncateString(safeOut);
        linked.tc.status = isErr ? 'failed' : 'completed';
        if (isErr) linked.tc.error = truncateString(safeOut, 4096);
      } else if (opts.includeSteps && safeOut) {
        steps.push({
          index: steps.length,
          kind: 'tool',
          timestamp: null,
          toolCalls: [
            {
              callId: callId || `res_${stepCount}`,
              name: linked?.name ?? 'tool_result',
              args: {},
              output: truncateString(safeOut),
              status: isErr ? 'failed' : 'completed',
              error: isErr ? truncateString(safeOut, 4096) : null,
            },
          ],
        });
      }
      continue;
    }
  }

  if (startedAt === 0) startedAt = updatedAt;
  if (!titleCandidate) titleCandidate = firstUserText || `${agentRole} ${agentId}`;
  if (!previewCandidate) previewCandidate = firstUserText || firstAssistantText || titleCandidate;

  const primary = pickPrimaryModel(modelMap, DOUBAO_PROVIDER, 'doubao');
  const rawId = isMain ? sessionId : `${sessionId}:${agentId}`;
  const record: ParsedSessionIndexRecord = {
    id: `doubao:${rawId}`,
    source: 'doubao',
    rawId,
    title: normalizeTitle(titleCandidate, `豆包 ${sessionId.slice(0, 8)}`),
    preview: buildPreview(previewCandidate),
    projectPath: '',
    projectName: '',
    primaryModel: primary.model,
    primaryProvider: primary.provider,
    startedAt,
    updatedAt,
    messageCount,
    stepCount,
    toolCallCount,
    toolErrorCount,
    hasThinking,
    hasToolError,
    tokensInput: 0,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
    tokensOutput: 0,
    tokensReasoning: 0,
    tokensEstimatedInput: estInputTokens,
    tokensEstimatedOutput: estOutputTokens,
    costUsd: 0,
    parentSessionId: isMain ? null : `doubao:${sessionId}`,
    nativeSessionId: null,
    agentRole,
    teamPreset: null,
    sourceFile: filePath,
    isInternal: false,
    modelUsages: Array.from(modelMap.values()),
    toolUsages: Array.from(toolMap.values()),
    bodyText: ftsChunks.join(' '),
  };

  return { record, steps, truncatedSteps: 0 };
}