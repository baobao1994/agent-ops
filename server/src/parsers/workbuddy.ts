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
  type DiscoveredFileItem,
  type ParsedModelUsage,
  type ParsedSessionIndexRecord,
  type ParsedSessionReplayResult,
  type ParsedToolUsage,
} from './types.js';

/**
 * WorkBuddy（腾讯 CodeBuddy 桌面端）本地会话解析。
 *
 * 数据位置：~/.workbuddy/projects/<encoded-project>/<sessionId>.jsonl
 * 每行一个事件：message / reasoning / function_call / function_call_result /
 * ai-title / session-meta / context-usage / acp-terminal-state / ...
 * Token 用量出现在 function_call 与 assistant message 的
 * `message.usage`（snake_case）与 `providerData.usage`（camelCase）里。
 */

const SYSTEM_REMINDER_RE = /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi;
const USER_QUERY_RE = /<user_query>([\s\S]*?)<\/user_query>/i;
const WORKBUDDY_PROVIDER = 'workbuddy';

export function cleanWorkBuddyUserText(raw: string): string {
  let text = raw.replace(SYSTEM_REMINDER_RE, '').trim();
  const queryMatch = text.match(USER_QUERY_RE);
  if (queryMatch) text = queryMatch[1].trim();
  // 处理未闭合的 system-reminder 残片
  const stray = text.search(/<system-reminder\b/i);
  if (stray >= 0) text = text.slice(0, stray).trim();
  return text;
}

export function discoverWorkBuddyFiles(paths: AgentOpsPaths): DiscoveredFileItem[] {
  const root = paths.workbuddyProjectsDir;
  if (!fs.existsSync(root)) return [];
  const results: DiscoveredFileItem[] = [];
  let projectDirs: fs.Dirent[];
  try {
    projectDirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const proj of projectDirs) {
    if (!proj.isDirectory()) continue;
    const projPath = path.join(root, proj.name);
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(projPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
      const fullPath = path.join(projPath, file.name);
      try {
        const st = fs.statSync(fullPath);
        results.push({
          sourceKey: fullPath,
          filePath: fullPath,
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

interface WorkBuddyRecord {
  type?: string;
  id?: string;
  timestamp?: string | number;
  role?: string;
  content?: unknown;
  sessionId?: string;
  cwd?: string;
  aiTitle?: string;
  message?: unknown;
  providerData?: unknown;
  callId?: string;
  name?: string;
  arguments?: unknown;
  status?: string;
  output?: unknown;
  rawContent?: unknown;
}

interface WorkBuddyTokenUsage {
  input: number;
  cacheRead: number;
  output: number;
  reasoning: number;
}

function parseMaybeJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('"')
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function toNonNegInt(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

function readStr(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function extractContentText(content: unknown): string {
  const parsed = parseMaybeJson(content);
  if (typeof parsed === 'string') return parsed;
  if (!Array.isArray(parsed)) return '';
  const parts: string[] = [];
  for (const block of parsed) {
    if (typeof block === 'string') {
      parts.push(block);
      continue;
    }
    const rec = asRecord(block);
    if (!rec) continue;
    if (typeof rec.text === 'string') parts.push(rec.text);
  }
  return parts.join('\n').trim();
}

function extractReasoningText(raw: unknown): string {
  const parsed = parseMaybeJson(raw);
  if (typeof parsed === 'string') {
    if (parsed === '[]') return '';
    return parsed.trim();
  }
  if (!Array.isArray(parsed)) return '';
  const parts: string[] = [];
  for (const block of parsed) {
    const rec = asRecord(block);
    if (!rec) continue;
    if (typeof rec.text === 'string' && rec.text.trim()) parts.push(rec.text);
    else if (typeof rec.reasoning === 'string' && rec.reasoning.trim()) parts.push(rec.reasoning);
  }
  return parts.join('\n').trim();
}

function extractToolOutputText(output: unknown): string {
  const parsed = parseMaybeJson(output);
  if (typeof parsed === 'string') return parsed;
  if (Array.isArray(parsed)) {
    const parts: string[] = [];
    for (const block of parsed) {
      if (typeof block === 'string') {
        parts.push(block);
        continue;
      }
      const rec = asRecord(block);
      if (!rec) continue;
      if (typeof rec.text === 'string') parts.push(rec.text);
      else if (typeof rec.content === 'string') parts.push(rec.content);
    }
    return parts.join('\n');
  }
  const rec = asRecord(parsed);
  if (rec) {
    if (typeof rec.text === 'string') return rec.text;
    if (typeof rec.content === 'string') return rec.content;
    try {
      return JSON.stringify(rec);
    } catch {
      return '';
    }
  }
  return parsed == null ? '' : String(parsed);
}

/**
 * 从单条记录提取 usage。
 * 口径：WorkBuddy / OpenAI 兼容接口的 input_tokens 含 cache_read；
 * output_tokens 含 reasoning_tokens。AgentOps 账本中 reasoning 与 output
 * 分开累加，因此这里换算为：input=未命中缓存的输入，output=非 reasoning 输出。
 */
function extractWorkBuddyUsage(ev: WorkBuddyRecord): WorkBuddyTokenUsage | null {
  const msg = asRecord(parseMaybeJson(ev.message));
  const pd = asRecord(parseMaybeJson(ev.providerData));
  const msgUsage = msg ? asRecord(msg.usage) : null;
  const pdUsage = pd ? asRecord(pd.usage) : null;
  const rawUsage = pd ? asRecord(pd.rawUsage) : null;

  const inDetails =
    pdUsage && Array.isArray(pdUsage.inputTokensDetails)
      ? asRecord(pdUsage.inputTokensDetails[0])
      : null;
  const outDetails =
    pdUsage && Array.isArray(pdUsage.outputTokensDetails)
      ? asRecord(pdUsage.outputTokensDetails[0])
      : null;
  const rawInDetails = rawUsage ? asRecord(rawUsage.prompt_tokens_details) : null;
  const rawOutDetails = rawUsage ? asRecord(rawUsage.completion_tokens_details) : null;

  const reasoningDetail =
    toNonNegInt(outDetails?.reasoning_tokens) || toNonNegInt(rawOutDetails?.reasoning_tokens);

  const mPrompt = msgUsage
    ? toNonNegInt(msgUsage.input_tokens ?? msgUsage.inputTokens ?? msgUsage.prompt_tokens)
    : 0;
  const mCompletion = msgUsage
    ? toNonNegInt(msgUsage.output_tokens ?? msgUsage.outputTokens ?? msgUsage.completion_tokens)
    : 0;
  const mCached = msgUsage
    ? toNonNegInt(msgUsage.cache_read_input_tokens ?? msgUsage.cached_input_tokens ?? msgUsage.cached_tokens)
    : 0;

  const pPrompt = pdUsage
    ? toNonNegInt(pdUsage.inputTokens ?? pdUsage.input_tokens ?? pdUsage.prompt_tokens)
    : 0;
  const pCompletion = pdUsage
    ? toNonNegInt(pdUsage.outputTokens ?? pdUsage.output_tokens ?? pdUsage.completion_tokens)
    : 0;
  const pCached = pdUsage ? toNonNegInt(inDetails?.cached_tokens ?? pdUsage.cached_tokens) : 0;

  const rPrompt = rawUsage ? toNonNegInt(rawUsage.prompt_tokens) : 0;
  const rCompletion = rawUsage ? toNonNegInt(rawUsage.completion_tokens) : 0;
  const rCached = rawUsage
    ? toNonNegInt(rawInDetails?.cached_tokens ?? rawUsage.prompt_cache_hit_tokens)
    : 0;

  let prompt = 0;
  let completion = 0;
  let cached = 0;
  let reasoning = 0;

  if (mPrompt + mCompletion + mCached > 0) {
    prompt = mPrompt;
    completion = mCompletion;
    cached = mCached;
    reasoning = reasoningDetail || toNonNegInt(msgUsage?.reasoning_tokens);
  } else if (pPrompt + pCompletion + pCached > 0) {
    prompt = pPrompt;
    completion = pCompletion;
    cached = pCached;
    reasoning = reasoningDetail;
  } else if (rPrompt + rCompletion + rCached > 0) {
    // 中断/重试场景里 message.usage 可能全为 0，真实用量只在 providerData.rawUsage
    prompt = rPrompt;
    completion = rCompletion;
    cached = rCached;
    reasoning = toNonNegInt(rawOutDetails?.reasoning_tokens) || reasoningDetail;
  } else if (msgUsage || pdUsage || rawUsage) {
    return { input: 0, cacheRead: 0, output: 0, reasoning: 0 };
  } else {
    return null;
  }

  const freshInput = Math.max(0, prompt - cached);
  const freshOutput = Math.max(0, completion - reasoning);
  return { input: freshInput, cacheRead: cached, output: freshOutput, reasoning };
}

function extractModel(ev: WorkBuddyRecord): string {
  const pd = asRecord(parseMaybeJson(ev.providerData));
  const msg = asRecord(parseMaybeJson(ev.message));
  return (
    readStr(pd?.model) ||
    readStr(msg?.model) ||
    readStr(pd?.requestModelId) ||
    readStr(pd?.requestModelName)
  );
}

function parseExitCode(text: string): number | null {
  const m =
    text.match(/exited with code (\d+)/i) ||
    text.match(/exit code[:= ]+(\d+)/i) ||
    text.match(/Exit code: (\d+)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

export function parseWorkBuddyFile(
  filePath: string,
  opts: { maxBodyFtsChars: number; includeSteps: boolean },
): ParsedSessionReplayResult {
  const st = fs.statSync(filePath);
  const rawContent = fs.readFileSync(filePath, 'utf8');
  const lines = rawContent.split('\n');

  const fallbackRawId = path.basename(filePath, '.jsonl');
  let rawId = fallbackRawId;
  let projectPath = '';
  let aiTitle = '';
  let firstUserText = '';
  let firstAssistantText = '';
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
  let tokensOutput = 0;
  let tokensReasoning = 0;

  const modelMap = new Map<string, ParsedModelUsage>();
  const toolMap = new Map<string, ParsedToolUsage>();
  const toolCallById = new Map<string, { name: string; tc?: TimelineToolCall }>();
  const steps: TimelineStep[] = [];
  const ftsChunks: string[] = [];
  const ftsLen = { len: 0 };

  const accumulateUsage = (ev: WorkBuddyRecord, model: string): WorkBuddyTokenUsage | null => {
    const usage = extractWorkBuddyUsage(ev);
    if (!usage) return null;
    tokensInput += usage.input;
    tokensCacheRead += usage.cacheRead;
    tokensOutput += usage.output;
    tokensReasoning += usage.reasoning;
    bumpModelUsage(modelMap, WORKBUDDY_PROVIDER, model || 'workbuddy', {
      calls: 1,
      input: usage.input,
      cacheRead: usage.cacheRead,
      output: usage.output,
      reasoning: usage.reasoning,
    });
    return usage;
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    const ev = safeJsonParse<WorkBuddyRecord>(line);
    if (!ev || typeof ev !== 'object') continue;

    if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
      rawId = ev.sessionId.trim();
    }
    if (!projectPath && typeof ev.cwd === 'string' && ev.cwd.trim()) {
      projectPath = ev.cwd.trim();
    }
    const ts = toEpochMs(ev.timestamp, 0);
    if (ts > 0) {
      if (startedAt === 0 || ts < startedAt) startedAt = ts;
      if (ts > updatedAt) updatedAt = ts;
    }

    if (ev.type === 'ai-title') {
      if (typeof ev.aiTitle === 'string' && ev.aiTitle.trim()) aiTitle = ev.aiTitle.trim();
      continue;
    }

    if (ev.type === 'reasoning') {
      const thinking = sanitizeSecretString(extractReasoningText(ev.rawContent));
      if (!thinking) continue;
      hasThinking = true;
      stepCount += 1;
      if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'thinking',
          timestamp: ts || null,
          provider: WORKBUDDY_PROVIDER,
          thinking: truncateString(thinking, 64 * 1024),
        });
      }
      continue;
    }

    if (ev.type === 'message') {
      const role = ev.role;
      const rawText = extractContentText(ev.content);
      const text = role === 'user' ? cleanWorkBuddyUserText(rawText) : rawText;

      if (role === 'user') {
        if (!text) continue;
        messageCount += 1;
        stepCount += 1;
        if (!firstUserText) firstUserText = text;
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

      if (role === 'assistant') {
        const model = extractModel(ev);
        const usage = accumulateUsage(ev, model);
        if (!text && !usage) continue;
        messageCount += 1;
        if (text) {
          if (!firstAssistantText) firstAssistantText = text;
          appendFtsChunk(ftsChunks, ftsLen, text, opts.maxBodyFtsChars);
        }
        stepCount += 1;
        if (opts.includeSteps) {
          steps.push({
            index: steps.length,
            kind: 'assistant',
            timestamp: ts || null,
            model: model || undefined,
            provider: WORKBUDDY_PROVIDER,
            text: text ? truncateString(sanitizeSecretString(text), 64 * 1024) : undefined,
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
      continue;
    }

    if (ev.type === 'function_call') {
      const name = typeof ev.name === 'string' && ev.name.trim() ? ev.name.trim() : 'unknown';
      const callId = typeof ev.callId === 'string' && ev.callId ? ev.callId : `call_${toolCallCount}`;
      const args = parseMaybeJson(ev.arguments);
      const model = extractModel(ev);
      const usage = accumulateUsage(ev, model);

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
          timestamp: ts || null,
          model: model || undefined,
          provider: WORKBUDDY_PROVIDER,
          toolCalls: tc ? [tc] : undefined,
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
      continue;
    }

    if (ev.type === 'function_call_result') {
      const callId = typeof ev.callId === 'string' ? ev.callId : '';
      const linked = toolCallById.get(callId);
      const isErr = ev.status === 'error' || ev.status === 'failed' || ev.status === 'errored';
      const outText = sanitizeSecretString(extractToolOutputText(ev.output));
      if (isErr) {
        toolErrorCount += 1;
        hasToolError = true;
        bumpToolUsage(toolMap, linked?.name ?? (typeof ev.name === 'string' ? ev.name : 'unknown'), {
          calls: 0,
          errors: 1,
        });
      }
      const exitCode = parseExitCode(outText);
      if (linked?.tc) {
        if (exitCode !== null) linked.tc.exitCode = exitCode;
        linked.tc.output = truncateString(outText);
        const failed = isErr || (exitCode !== null && exitCode !== 0);
        linked.tc.status = failed ? 'failed' : 'completed';
        if (failed) linked.tc.error = truncateString(outText, 4096);
      } else if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'tool',
          timestamp: ts || null,
          toolCalls: [
            {
              callId: callId || `res_${stepCount}`,
              name: typeof ev.name === 'string' && ev.name ? ev.name : 'tool_result',
              args: {},
              output: truncateString(outText),
              status: isErr ? 'failed' : 'completed',
              error: isErr ? truncateString(outText, 4096) : null,
            },
          ],
        });
      }
      continue;
    }
  }

  const fallbackTime = Math.round(st.mtimeMs);
  if (startedAt === 0) startedAt = fallbackTime;
  if (updatedAt === 0) updatedAt = fallbackTime;

  const primary = pickPrimaryModel(modelMap, WORKBUDDY_PROVIDER, '');
  const titleCandidate = aiTitle || firstUserText;
  const record: ParsedSessionIndexRecord = {
    id: `workbuddy:${rawId}`,
    source: 'workbuddy',
    rawId,
    title: normalizeTitle(titleCandidate, `WorkBuddy ${rawId.slice(0, 8)}`),
    preview: buildPreview(firstUserText || firstAssistantText || titleCandidate),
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
    tokensCacheWrite: 0,
    tokensOutput,
    tokensReasoning,
    costUsd: 0,
    parentSessionId: null,
    nativeSessionId: null,
    agentRole: null,
    teamPreset: null,
    sourceFile: filePath,
    isInternal: false,
    modelUsages: Array.from(modelMap.values()),
    toolUsages: Array.from(toolMap.values()),
    bodyText: ftsChunks.join(' '),
  };

  return { record, steps, truncatedSteps: 0 };
}