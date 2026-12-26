import fs from 'node:fs';
import path from 'node:path';
import type { AgentOpsPaths } from '../config/paths.js';
import type { TimelineStep, TimelineToolCall } from '../types/contracts.js';
import {
  projectNameFromPath,
  sanitizeSecretString,
  sanitizeToolValue,
  toEpochMs,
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
  stringifyOutput,
  type DiscoveredFileItem,
  type ParsedModelUsage,
  type ParsedSessionIndexRecord,
  type ParsedSessionReplayResult,
  type ParsedToolUsage,
} from './types.js';

/**
 * Cursor 本地会话解析（只读，best-effort）。
 *
 * 数据位置：~/.cursor/projects/<project>/agent-transcripts/ 下的 JSONL
 * （兼容扁平 <sessionId>.jsonl 与嵌套 <sessionId>/<sessionId>.jsonl 两种布局）。
 * 行格式接近 Claude：{ role, message: { content: [...] } }，也兼容 AI SDK
 * 风格（type: 'tool-call' / 'tool-result'）与顶层 content/tool_calls。
 *
 * 说明：Cursor 本地不保存 token 用量（账单在 Cursor 服务端），有 usage
 * 字段时按通用口径累加，否则 token 记 0。
 */

const CURSOR_PROVIDER = 'cursor';

function walkCursorJsonl(dir: string, out: DiscoveredFileItem[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkCursorJsonl(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      try {
        const st = fs.statSync(full);
        out.push({
          sourceKey: full,
          filePath: full,
          mtimeMs: Math.round(st.mtimeMs),
          sizeBytes: st.size,
        });
      } catch {
        // ignore vanished file
      }
    }
  }
}

export function discoverCursorFiles(paths: AgentOpsPaths): DiscoveredFileItem[] {
  const root = paths.cursorProjectsDir;
  if (!fs.existsSync(root)) return [];
  const results: DiscoveredFileItem[] = [];
  let projDirs: fs.Dirent[];
  try {
    projDirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const proj of projDirs) {
    if (!proj.isDirectory()) continue;
    const transcriptsDir = path.join(root, proj.name, 'agent-transcripts');
    if (!fs.existsSync(transcriptsDir)) continue;
    walkCursorJsonl(transcriptsDir, results);
  }
  return results;
}

interface CursorLine {
  role?: string;
  type?: string;
  timestamp?: string | number;
  cwd?: string;
  sessionId?: string;
  model?: string;
  usage?: unknown;
  content?: unknown;
  isSidechain?: boolean;
  message?: {
    role?: string;
    model?: string;
    content?: unknown;
    usage?: unknown;
    timestamp?: string | number;
  };
  tool_calls?: unknown;
  toolCalls?: unknown;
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

function extractTextValue(val: unknown): string {
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    const parts: string[] = [];
    for (const item of val) {
      if (typeof item === 'string') parts.push(item);
      else {
        const rec = asRecord(item);
        if (rec && typeof rec.text === 'string') parts.push(rec.text);
      }
    }
    return parts.join('\n');
  }
  const rec = asRecord(val);
  if (rec && typeof rec.text === 'string') return rec.text;
  return stringifyOutput(val);
}

interface CursorUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}

function extractCursorUsage(raw: unknown): CursorUsage | null {
  const u = asRecord(raw);
  if (!u) return null;
  const input = toNonNegInt(u.input_tokens ?? u.inputTokens ?? u.prompt_tokens);
  const output = toNonNegInt(u.output_tokens ?? u.outputTokens ?? u.completion_tokens);
  const cacheRead = toNonNegInt(
    u.cache_read_input_tokens ?? u.cacheReadInputTokens ?? u.cached_tokens ?? u.cached_input_tokens,
  );
  const cacheWrite = toNonNegInt(
    u.cache_creation_input_tokens ?? u.cacheWriteInputTokens ?? u.cache_write_tokens,
  );
  const reasoning = toNonNegInt(
    u.reasoning_tokens ?? u.reasoningTokens ?? asRecord(u.completion_tokens_details)?.reasoning_tokens,
  );
  if (input + output + cacheRead + cacheWrite + reasoning <= 0) return null;
  return { input, cacheRead, cacheWrite, output, reasoning };
}

export function parseCursorFile(
  filePath: string,
  opts: { maxBodyFtsChars: number; includeSteps: boolean },
): ParsedSessionReplayResult {
  const st = fs.statSync(filePath);
  const rawContent = fs.readFileSync(filePath, 'utf8');
  const lines = rawContent.split('\n');

  const fallbackRawId = path.basename(filePath, '.jsonl');
  let rawId = fallbackRawId;
  let projectPath = '';
  let currentModel = '';
  let titleCandidate = '';
  let previewCandidate = '';
  let startedAt = 0;
  let updatedAt = 0;
  let messageCount = 0;
  let stepCount = 0;
  let toolCallCount = 0;
  let toolErrorCount = 0;
  let hasThinking = false;
  let hasToolError = false;
  let tokensInput = 0;
  let tokensCacheRead = 0;
  let tokensCacheWrite = 0;
  let tokensOutput = 0;
  let tokensReasoning = 0;
  let isInternal = false;

  const modelMap = new Map<string, ParsedModelUsage>();
  const toolMap = new Map<string, ParsedToolUsage>();
  const toolCallById = new Map<string, { name: string; tc?: TimelineToolCall }>();
  const steps: TimelineStep[] = [];
  const ftsChunks: string[] = [];
  const ftsLen = { len: 0 };

  const registerToolCall = (
    callId: string,
    name: string,
    args: unknown,
    stepToolCalls: TimelineToolCall[],
  ): void => {
    const safeCallId = callId || `tc_${toolCallCount}`;
    const safeName = name || 'unknown';
    toolCallCount += 1;
    bumpToolUsage(toolMap, safeName, { calls: 1, errors: 0 });
    const tc: TimelineToolCall | undefined = opts.includeSteps
      ? {
          callId: safeCallId,
          name: safeName,
          args: sanitizeToolValue(args ?? {}),
          status: 'completed',
        }
      : undefined;
    toolCallById.set(safeCallId, { name: safeName, tc });
    if (tc) stepToolCalls.push(tc);
  };

  const registerToolResult = (
    callId: string,
    name: string,
    rawOutput: unknown,
    isErr: boolean,
    stepToolCalls: TimelineToolCall[],
  ): void => {
    const linked = toolCallById.get(callId);
    const outText = sanitizeSecretString(extractTextValue(rawOutput));
    if (isErr) {
      toolErrorCount += 1;
      hasToolError = true;
      bumpToolUsage(toolMap, linked?.name ?? (name || 'unknown'), { calls: 0, errors: 1 });
    }
    if (linked?.tc) {
      linked.tc.output = truncateString(outText);
      linked.tc.status = isErr ? 'failed' : 'completed';
      if (isErr) linked.tc.error = truncateString(outText, 4096);
    } else if (opts.includeSteps) {
      stepToolCalls.push({
        callId: callId || `tr_${stepCount}`,
        name: linked?.name ?? (name || 'tool_result'),
        args: {},
        output: truncateString(outText),
        status: isErr ? 'failed' : 'completed',
        error: isErr ? truncateString(outText, 4096) : null,
      });
    }
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    const ev = safeJsonParse<CursorLine>(line);
    if (!ev || typeof ev !== 'object') continue;

    if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
      rawId = ev.sessionId.trim();
    }
    if (!projectPath && typeof ev.cwd === 'string' && ev.cwd.trim()) {
      projectPath = ev.cwd.trim();
    }
    const ts = toEpochMs(ev.timestamp ?? ev.message?.timestamp, 0);
    if (ts > 0) {
      if (startedAt === 0 || ts < startedAt) startedAt = ts;
      if (ts > updatedAt) updatedAt = ts;
    }
    if (ev.isSidechain === true) isInternal = true;

    const msg = ev.message;
    const role = msg?.role ?? ev.role ?? (ev.type === 'user' || ev.type === 'assistant' ? ev.type : '');
    if (role !== 'user' && role !== 'assistant') continue;

    const content = msg?.content ?? ev.content;
    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    const stepToolCalls: TimelineToolCall[] = [];
    let sawToolResult = false;

    const handleBlock = (block: unknown): void => {
      if (typeof block === 'string') {
        textParts.push(block);
        return;
      }
      const b = asRecord(block);
      if (!b) return;
      const bType = readStr(b.type);
      if (bType === 'text' || bType === 'input_text' || bType === 'output_text') {
        if (typeof b.text === 'string') textParts.push(b.text);
        return;
      }
      if (bType === 'thinking' || bType === 'reasoning' || bType === 'reasoning_text') {
        const t = typeof b.thinking === 'string' ? b.thinking : typeof b.text === 'string' ? b.text : '';
        if (t) {
          thinkingParts.push(t);
          hasThinking = true;
        }
        return;
      }
      if (bType === 'tool_use' || bType === 'tool-call' || bType === 'toolCall') {
        const name = readStr(b.name) || readStr(b.toolName) || 'unknown';
        const callId = readStr(b.id) || readStr(b.toolCallId);
        registerToolCall(callId, name, b.input ?? b.args ?? b.arguments ?? {}, stepToolCalls);
        return;
      }
      if (bType === 'tool_result' || bType === 'tool-result') {
        sawToolResult = true;
        const callId = readStr(b.tool_use_id) || readStr(b.toolCallId);
        const name = readStr(b.toolName) || readStr(b.name);
        const isErr = b.is_error === true || b.isError === true;
        registerToolResult(callId, name, b.content ?? b.result ?? b.output, isErr, stepToolCalls);
        return;
      }
      if (typeof b.text === 'string') textParts.push(b.text);
    };

    if (Array.isArray(content)) {
      for (const block of content) handleBlock(block);
    } else if (typeof content === 'string') {
      textParts.push(content);
    } else if (content && typeof content === 'object') {
      handleBlock(content);
    }

    const rawToolCalls = Array.isArray(ev.tool_calls)
      ? ev.tool_calls
      : Array.isArray(ev.toolCalls)
        ? ev.toolCalls
        : [];
    for (const rawCall of rawToolCalls) {
      const callRec = asRecord(rawCall);
      if (!callRec) continue;
      const fn = asRecord(callRec.function) ?? callRec;
      const name = readStr(fn.name) || readStr(callRec.name) || 'unknown';
      const callId = readStr(callRec.id) || readStr(callRec.toolCallId);
      const args = parseMaybeJson(fn.arguments ?? fn.input ?? callRec.args ?? {});
      registerToolCall(callId, name, args, stepToolCalls);
    }

    const joinedText = textParts.join('\n').trim();
    const joinedThinking = thinkingParts.join('\n').trim();
    const hasToolResultOnly = sawToolResult && !joinedText && !joinedThinking && stepToolCalls.length === 0;

    if (role === 'user' && !hasToolResultOnly && joinedText) {
      messageCount += 1;
      if (!titleCandidate) titleCandidate = joinedText.slice(0, 80);
      if (!previewCandidate) previewCandidate = joinedText;
      appendFtsChunk(ftsChunks, ftsLen, joinedText, opts.maxBodyFtsChars);
    } else if (role === 'assistant') {
      const usage = extractCursorUsage(msg?.usage ?? ev.usage);
      const model = readStr(msg?.model) || readStr(ev.model) || currentModel;
      if (model) currentModel = model;
      if (joinedText || joinedThinking || stepToolCalls.length > 0 || usage) {
        messageCount += 1;
      }
      if (!previewCandidate && joinedText) previewCandidate = joinedText;
      appendFtsChunk(ftsChunks, ftsLen, joinedText, opts.maxBodyFtsChars);
      if (usage || model) {
        const inp = usage?.input ?? 0;
        const out = usage?.output ?? 0;
        const cr = usage?.cacheRead ?? 0;
        const cw = usage?.cacheWrite ?? 0;
        const reason = usage?.reasoning ?? 0;
        tokensInput += inp;
        tokensCacheRead += cr;
        tokensCacheWrite += cw;
        tokensOutput += out;
        tokensReasoning += reason;
        bumpModelUsage(modelMap, CURSOR_PROVIDER, model || 'cursor', {
          calls: 1,
          input: inp,
          cacheRead: cr,
          cacheWrite: cw,
          output: out,
          reasoning: reason,
        });
      }
    }

    if (hasToolResultOnly && !joinedText && !opts.includeSteps) continue;
    if (!joinedText && !joinedThinking && stepToolCalls.length === 0) continue;

    stepCount += 1;
    if (opts.includeSteps) {
      const usage = role === 'assistant' ? extractCursorUsage(msg?.usage ?? ev.usage) : null;
      steps.push({
        index: steps.length,
        kind: hasToolResultOnly ? 'tool' : role === 'user' ? 'user' : 'assistant',
        timestamp: ts || null,
        model: role === 'assistant' ? msg?.model ?? ev.model : undefined,
        provider: role === 'assistant' ? CURSOR_PROVIDER : undefined,
        text: joinedText ? truncateString(sanitizeSecretString(joinedText), 64 * 1024) : undefined,
        thinking: joinedThinking
          ? truncateString(sanitizeSecretString(joinedThinking), 64 * 1024)
          : undefined,
        toolCalls: stepToolCalls.length > 0 ? stepToolCalls : undefined,
        usage: usage
          ? {
              input: usage.input,
              cacheRead: usage.cacheRead,
              cacheWrite: usage.cacheWrite,
              output: usage.output,
              reasoning: usage.reasoning,
            }
          : undefined,
      });
    }
  }

  const fallbackTime = Math.round(st.mtimeMs);
  if (startedAt === 0) startedAt = fallbackTime;
  if (updatedAt === 0) updatedAt = fallbackTime;

  const primary = pickPrimaryModel(modelMap, CURSOR_PROVIDER, currentModel || 'cursor');
  const record: ParsedSessionIndexRecord = {
    id: `cursor:${rawId}`,
    source: 'cursor',
    rawId,
    title: normalizeTitle(titleCandidate, `Cursor ${rawId.slice(0, 8)}`),
    preview: buildPreview(previewCandidate || titleCandidate),
    projectPath,
    projectName: projectNameFromPath(projectPath),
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
    tokensCacheWrite,
    tokensOutput,
    tokensReasoning,
    costUsd: 0,
    parentSessionId: null,
    nativeSessionId: null,
    agentRole: null,
    teamPreset: null,
    sourceFile: filePath,
    isInternal,
    modelUsages: Array.from(modelMap.values()),
    toolUsages: Array.from(toolMap.values()),
    bodyText: ftsChunks.join(' '),
  };

  return { record, steps, truncatedSteps: 0 };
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