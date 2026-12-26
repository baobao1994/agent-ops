import fs from 'node:fs';
import path from 'node:path';
import type { AgentOpsPaths } from '../config/paths.js';
import { openReadOnlyExternalDb } from '../db/connection.js';
import type { TimelineStep, TimelineToolCall } from '../types/contracts.js';
import {
  projectNameFromPath,
  sanitizeSecretString,
  sanitizeToolValue,
  toEpochMs,
  truncateString,
} from '../utils/security.js';
import {
  estimateJsonTokens,
  estimateTextTokens,
} from '../utils/token-estimate.js';
import {
  appendFtsChunk,
  buildPreview,
  bumpModelUsage,
  bumpToolUsage,
  normalizeTitle,
  pickPrimaryModel,
  safeJsonParse,
  type ParsedModelUsage,
  type ParsedSessionIndexRecord,
  type ParsedSessionReplayResult,
  type ParsedToolUsage,
} from './types.js';

/**
 * Trae（Trae CN / 国际版 / Trae CLI）本地会话解析（只读）。
 *
 * 数据位置：<User>/workspaceStorage/<workspaceHash>/state.vscdb
 * SQLite 表 ItemTable，key = `memento/icube-ai-agent-storage`，
 * 值为 JSON：{ list: [{ sessionId, title, createdAt, updatedAt, messages: [...] }] }。
 *
 * 说明：Trae 大多数历史会话只在本地保留标题/时间（消息懒加载在云端），
 * 仅最近会话的 messages 会落地；tokenUsage 字段存在但常见为 null/0，
 * 有真实值时按 input/output 计入，否则 token 记 0。
 */

const TRAE_MEMENTO_KEY = 'memento/icube-ai-agent-storage';
const TRAE_PROVIDER = 'trae';

export interface TraeDbRef {
  dbPath: string;
  workspaceHash: string;
  workspaceFolder: string;
  mtimeMs: number;
  sizeBytes: number;
}

export interface TraeParsedSessionEntry {
  sourceKey: string;
  rawId: string;
  record: ParsedSessionIndexRecord;
}

export interface TraeWorkspaceBatch extends TraeDbRef {
  entries: TraeParsedSessionEntry[];
}

function readWorkspaceFolder(dbPath: string): string {
  const wsJson = path.join(path.dirname(dbPath), 'workspace.json');
  try {
    const parsed = safeJsonParse<{ folder?: unknown }>(fs.readFileSync(wsJson, 'utf8'));
    const folder = typeof parsed?.folder === 'string' ? parsed.folder : '';
    if (!folder) return '';
    if (folder.startsWith('file://')) {
      const raw = folder.slice('file://'.length);
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
    return folder;
  } catch {
    return '';
  }
}

export function discoverTraeDbs(paths: AgentOpsPaths): TraeDbRef[] {
  const results: TraeDbRef[] = [];
  for (const root of paths.traeWorkspaceStorageDirs) {
    if (!fs.existsSync(root)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const wsDir = path.join(root, entry.name);
      const dbPath = path.join(wsDir, 'state.vscdb');
      if (!fs.existsSync(dbPath)) continue;
      try {
        const st = fs.statSync(dbPath);
        let mtimeMs = Math.round(st.mtimeMs);
        let sizeBytes = st.size;
        const walPath = `${dbPath}-wal`;
        if (fs.existsSync(walPath)) {
          try {
            const wst = fs.statSync(walPath);
            mtimeMs = Math.max(mtimeMs, Math.round(wst.mtimeMs));
            sizeBytes += wst.size;
          } catch {
            // ignore vanished wal
          }
        }
        results.push({
          dbPath,
          workspaceHash: entry.name,
          workspaceFolder: readWorkspaceFolder(dbPath),
          mtimeMs,
          sizeBytes,
        });
      } catch {
        // ignore vanished db
      }
    }
  }
  return results;
}

function readTraeDbRawSessions(dbPath: string): Record<string, unknown>[] {
  let db: ReturnType<typeof openReadOnlyExternalDb> | null = null;
  try {
    db = openReadOnlyExternalDb(dbPath);
    const row = db
      .prepare('SELECT value FROM ItemTable WHERE key = ?')
      .get(TRAE_MEMENTO_KEY) as { value?: unknown } | undefined;
    if (!row || row.value == null) return [];
    let raw: string;
    if (typeof row.value === 'string') raw = row.value;
    else if (row.value instanceof Uint8Array) raw = Buffer.from(row.value).toString('utf8');
    else raw = String(row.value);
    const parsed = safeJsonParse<{ list?: unknown }>(raw);
    if (!parsed || !Array.isArray(parsed.list)) return [];
    return parsed.list.filter(
      (x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && !Array.isArray(x),
    );
  } catch {
    return [];
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function readStr(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function toNonNegInt(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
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

function extractTraeMessageText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
      continue;
    }
    const rec = asRecord(block);
    if (rec && typeof rec.text === 'string') parts.push(rec.text);
  }
  return parts.join('\n').trim();
}

function extractTraeUserText(msg: Record<string, unknown>): string {
  const fromContent = extractTraeMessageText(msg.content);
  if (fromContent) return fromContent;
  const pq = msg.parsedQuery;
  if (Array.isArray(pq)) {
    const joined = pq.filter((x): x is string => typeof x === 'string').join('\n').trim();
    if (joined) return joined;
  }
  if (typeof pq === 'string') return pq.trim();
  return '';
}

function traeModelName(msg: Record<string, unknown>): string {
  const mi = asRecord(msg.modelInfo);
  if (!mi) return '';
  return (
    readStr(mi.display_model_name) ||
    readStr(mi.config_name) ||
    readStr(mi.model_name)
  );
}

function traeTokenUsage(
  msg: Record<string, unknown>,
): { input: number; cacheRead: number; output: number; reasoning: number } | null {
  const tu = asRecord(parseMaybeJson(msg.tokenUsage));
  if (!tu) return null;
  const input = toNonNegInt(tu.input ?? tu.input_tokens ?? tu.prompt_tokens);
  const output = toNonNegInt(tu.output ?? tu.output_tokens ?? tu.completion_tokens);
  const cacheRead = toNonNegInt(
    tu.cache_read_input_tokens ?? tu.cacheRead ?? tu.cached_tokens ?? tu.cached,
  );
  const reasoning = toNonNegInt(tu.reasoning_tokens ?? tu.reasoning);
  if (input + output + cacheRead + reasoning <= 0) return null;
  return { input, cacheRead, output, reasoning };
}

interface BuildTraeContext {
  dbPath: string;
  workspaceHash: string;
  workspaceFolder: string;
  fallbackTimeMs: number;
}

function buildTraeSession(
  session: Record<string, unknown>,
  ctx: BuildTraeContext,
  opts: { maxBodyFtsChars: number; includeSteps: boolean },
): { record: ParsedSessionIndexRecord; steps: TimelineStep[] } | null {
  const rawId = readStr(session.sessionId);
  if (!rawId) return null;

  const titleRaw = readStr(session.title) || readStr(session.name);
  const createdAt = toEpochMs(session.createdAt, 0);
  const updatedAtRaw = toEpochMs(session.updatedAt, 0);
  const rawMessages = Array.isArray(session.messages) ? session.messages : [];
  const messages = rawMessages.filter(
    (x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && !Array.isArray(x),
  );

  // 本地只有 sessionId + 空 messages 的占位记录，没有标题/时间/内容，直接跳过
  if (!titleRaw && messages.length === 0 && createdAt === 0) return null;

  let titleCandidate = titleRaw;
  let previewCandidate = '';
  let startedAt = 0;
  let updatedAt = updatedAtRaw;
  let messageCount = 0;
  let stepCount = 0;
  let toolCallCount = 0;
  let toolErrorCount = 0;
  let hasThinking = false;
  let hasToolError = false;
  let tokensInput = 0;
  let tokensCacheRead = 0;
  let tokensOutput = 0;
  let tokensReasoning = 0;
  let estInputTokens = 0;
  let estOutputTokens = 0;
  let currentModel = '';

  const modelMap = new Map<string, ParsedModelUsage>();
  const toolMap = new Map<string, ParsedToolUsage>();
  const steps: TimelineStep[] = [];
  const ftsChunks: string[] = [];
  const ftsLen = { len: 0 };

  for (const msg of messages) {
    const role = readStr(msg.role);
    const ts = toEpochMs(msg.timestamp, 0);
    if (ts > 0) {
      if (startedAt === 0 || ts < startedAt) startedAt = ts;
      if (ts > updatedAt) updatedAt = ts;
    }
    const model = traeModelName(msg);
    if (model) currentModel = model;

    if (role === 'user') {
      const text = extractTraeUserText(msg);
      if (!text) continue;
      messageCount += 1;
      stepCount += 1;
      if (!titleCandidate) titleCandidate = text.slice(0, 80);
      if (!previewCandidate) previewCandidate = text;
      estInputTokens += estimateTextTokens(text);
      appendFtsChunk(ftsChunks, ftsLen, text, opts.maxBodyFtsChars);
      if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'user',
          timestamp: ts || null,
          text: truncateString(sanitizeSecretString(text), 64 * 1024),
        });
      }
      continue;
    }

    if (role !== 'assistant') continue;

    const contentText = extractTraeMessageText(msg.content);
    const atc = asRecord(parseMaybeJson(msg.agentTaskContent));
    const proposal = atc ? readStr(atc.proposal) : '';
    const proposalReasoning = atc ? readStr(atc.proposalReasoningContent) : '';
    const guideline = atc ? asRecord(parseMaybeJson(atc.guideline)) : null;
    const planItems = guideline && Array.isArray(guideline.planItems) ? guideline.planItems : [];

    const usage = traeTokenUsage(msg);
    const modelName = model || currentModel || 'trae';
    if (usage) {
      tokensInput += usage.input;
      tokensCacheRead += usage.cacheRead;
      tokensOutput += usage.output;
      tokensReasoning += usage.reasoning;
    }
    if (model || usage) {
      bumpModelUsage(modelMap, TRAE_PROVIDER, modelName, {
        calls: 1,
        input: usage?.input ?? 0,
        cacheRead: usage?.cacheRead ?? 0,
        output: usage?.output ?? 0,
        reasoning: usage?.reasoning ?? 0,
      });
    }

    const hasAnyContent = Boolean(contentText || proposal || proposalReasoning || planItems.length > 0);
    if (!hasAnyContent && !usage) continue;

    messageCount += 1;
    if (contentText) estOutputTokens += estimateTextTokens(contentText);
    if (proposal) estOutputTokens += estimateTextTokens(proposal);
    if (proposalReasoning) estOutputTokens += estimateTextTokens(proposalReasoning);
    if (proposalReasoning) hasThinking = true;
    if (contentText) {
      if (!previewCandidate) previewCandidate = contentText;
      appendFtsChunk(ftsChunks, ftsLen, contentText, opts.maxBodyFtsChars);
    }
    if (proposal) appendFtsChunk(ftsChunks, ftsLen, proposal, opts.maxBodyFtsChars);

    const assistantStepToolCalls: TimelineToolCall[] = [];

    for (const item of planItems) {
      const pi = asRecord(item);
      if (!pi) continue;
      const toolName = readStr(pi.toolName) || readStr(pi.name);
      const thought = readStr(pi.thought);
      const reasoningContent = readStr(pi.reasoningContent);
      const callId = readStr(pi.toolCallId) || `trae_${toolCallCount}`;
      const statusRaw = readStr(pi.status).toLowerCase();
      const failed = statusRaw === 'failed' || statusRaw === 'error' || statusRaw === 'errored';
      if (thought || reasoningContent) hasThinking = true;

      if (toolName) {
        toolCallCount += 1;
        bumpToolUsage(toolMap, toolName, { calls: 1, errors: failed ? 1 : 0 });
        if (failed) {
          toolErrorCount += 1;
          hasToolError = true;
        }
      }
      const params = parseMaybeJson(pi.params);
      const result = parseMaybeJson(pi.result);
      if (thought) estOutputTokens += estimateTextTokens(thought);
      if (reasoningContent) estOutputTokens += estimateTextTokens(reasoningContent);
      estOutputTokens += estimateJsonTokens(params);
      const resultText =
        typeof result === 'string'
          ? result
          : result == null
            ? ''
            : typeof result === 'object' && typeof (result as Record<string, unknown>).text === 'string'
              ? String((result as Record<string, unknown>).text)
              : (() => {
                  try {
                    return JSON.stringify(result);
                  } catch {
                    return '';
                  }
                })();
      estInputTokens += estimateTextTokens(resultText);

      const tc: TimelineToolCall = {
        callId,
        name: toolName || 'plan',
        args: sanitizeToolValue(params ?? {}),
        output: truncateString(sanitizeSecretString(resultText)),
        status: failed ? 'failed' : 'completed',
        ...(failed ? { error: truncateString(sanitizeSecretString(resultText), 4096) } : {}),
      };
      if (opts.includeSteps) assistantStepToolCalls.push(tc);
      stepCount += 1;
      if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'tool',
          timestamp: ts || null,
          model: model || undefined,
          provider: TRAE_PROVIDER,
          thinking: thought || reasoningContent
            ? truncateString(sanitizeSecretString(thought || reasoningContent), 64 * 1024)
            : undefined,
          toolCalls: [tc],
          usage: usage
            ? {
                input: usage.input,
                cacheRead: usage.cacheRead,
                cacheWrite: 0,
                output: usage.output,
                reasoning: usage.reasoning,
              }
            : undefined,
        });
      }
    }

    // 无 planItems 时补一个 assistant 步骤承载文本/思考
    if (assistantStepToolCalls.length === 0) {
      stepCount += 1;
      if (opts.includeSteps && (contentText || proposal || proposalReasoning || usage)) {
        steps.push({
          index: steps.length,
          kind: 'assistant',
          timestamp: ts || null,
          model: model || undefined,
          provider: TRAE_PROVIDER,
          text: contentText || proposal
            ? truncateString(sanitizeSecretString(contentText || proposal), 64 * 1024)
            : undefined,
          thinking: proposalReasoning
            ? truncateString(sanitizeSecretString(proposalReasoning), 64 * 1024)
            : undefined,
          usage: usage
            ? {
                input: usage.input,
                cacheRead: usage.cacheRead,
                cacheWrite: 0,
                output: usage.output,
                reasoning: usage.reasoning,
              }
            : undefined,
        });
      }
    }
  }

  if (startedAt === 0) startedAt = createdAt || ctx.fallbackTimeMs;
  if (updatedAt === 0) updatedAt = updatedAtRaw || ctx.fallbackTimeMs;

  const primary = pickPrimaryModel(modelMap, TRAE_PROVIDER, currentModel || 'trae');
  const record: ParsedSessionIndexRecord = {
    id: `trae:${rawId}`,
    source: 'trae',
    rawId,
    title: normalizeTitle(titleCandidate, `Trae ${rawId.slice(0, 8)}`),
    preview: buildPreview(previewCandidate || titleCandidate),
    projectPath: ctx.workspaceFolder,
    projectName: projectNameFromPath(ctx.workspaceFolder),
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
    tokensInput,
    tokensCacheRead,
    tokensCacheWrite: 0,
    tokensOutput,
    tokensReasoning,
    ...(tokensInput + tokensCacheRead + tokensOutput + tokensReasoning === 0
      ? { tokensEstimatedInput: estInputTokens, tokensEstimatedOutput: estOutputTokens }
      : {}),
    costUsd: 0,
    parentSessionId: null,
    nativeSessionId: null,
    agentRole: null,
    teamPreset: null,
    sourceFile: ctx.dbPath,
    isInternal: false,
    modelUsages: Array.from(modelMap.values()),
    toolUsages: Array.from(toolMap.values()),
    bodyText: ftsChunks.join(' '),
  };

  return { record, steps };
}

/**
 * 读取全部 Trae workspaceStorage 下的会话（索引阶段使用；includeSteps=false）。
 */
export function loadTraeWorkspaceBatches(
  paths: AgentOpsPaths,
  opts: { maxBodyFtsChars: number },
): TraeWorkspaceBatch[] {
  const dbs = discoverTraeDbs(paths);
  const batches: TraeWorkspaceBatch[] = [];
  for (const ref of dbs) {
    const sessions = readTraeDbRawSessions(ref.dbPath);
    if (sessions.length === 0) continue;
    const entries: TraeParsedSessionEntry[] = [];
    for (const session of sessions) {
      const built = buildTraeSession(
        session,
        {
          dbPath: ref.dbPath,
          workspaceHash: ref.workspaceHash,
          workspaceFolder: ref.workspaceFolder,
          fallbackTimeMs: ref.mtimeMs,
        },
        { maxBodyFtsChars: opts.maxBodyFtsChars, includeSteps: false },
      );
      if (!built) continue;
      entries.push({
        sourceKey: `${ref.dbPath}#${built.record.rawId}`,
        rawId: built.record.rawId,
        record: built.record,
      });
    }
    if (entries.length > 0) batches.push({ ...ref, entries });
  }
  return batches;
}

export function parseTraeSessionFile(
  dbPath: string,
  rawId: string,
  opts: { maxBodyFtsChars: number; includeSteps: boolean },
): ParsedSessionReplayResult {
  const st = fs.statSync(dbPath);
  const sessions = readTraeDbRawSessions(dbPath);
  const session = sessions.find((s) => readStr(s.sessionId) === rawId);
  if (!session) {
    throw new Error(`Trae session not found: ${rawId}`);
  }
  const built = buildTraeSession(
    session,
    {
      dbPath,
      workspaceHash: path.basename(path.dirname(dbPath)),
      workspaceFolder: readWorkspaceFolder(dbPath),
      fallbackTimeMs: Math.round(st.mtimeMs),
    },
    opts,
  );
  if (!built) {
    throw new Error(`Trae session is empty: ${rawId}`);
  }
  return { record: built.record, steps: built.steps, truncatedSteps: 0 };
}