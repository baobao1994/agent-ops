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

export function discoverClaudeFiles(paths: AgentOpsPaths): DiscoveredFileItem[] {
  const root = paths.claudeProjectsDir;
  if (!fs.existsSync(root)) return [];
  const results: DiscoveredFileItem[] = [];

  let projDirs: fs.Dirent[];
  try {
    projDirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const projEntry of projDirs) {
    if (!projEntry.isDirectory()) continue;
    const projPath = path.join(root, projEntry.name);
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

interface ClaudeLine {
  type?: string;
  sessionId?: string;
  cwd?: string;
  timestamp?: string | number;
  uuid?: string;
  isSidechain?: boolean;
  summary?: string;
  message?: {
    role?: string;
    model?: string;
    content?: unknown;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  };
}

export function parseClaudeFile(
  filePath: string,
  opts: { maxBodyFtsChars: number; includeSteps: boolean },
): ParsedSessionReplayResult {
  const st = fs.statSync(filePath);
  const rawContent = fs.readFileSync(filePath, 'utf8');
  const lines = rawContent.split('\n');

  const fallbackRawId = path.basename(filePath, '.jsonl');
  let rawId = fallbackRawId;
  let projectPath = '';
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
  let isInternal = false;

  const modelMap = new Map<string, ParsedModelUsage>();
  const toolMap = new Map<string, ParsedToolUsage>();
  const toolCallById = new Map<string, { name: string; tc?: TimelineToolCall }>();
  const steps: TimelineStep[] = [];
  const ftsChunks: string[] = [];
  const ftsLen = { len: 0 };

  for (const line of lines) {
    if (!line.trim()) continue;
    const ev = safeJsonParse<ClaudeLine>(line);
    if (!ev || typeof ev !== 'object') continue;

    if (!rawId || rawId === fallbackRawId) {
      if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
        rawId = ev.sessionId.trim();
      }
    }
    if (!projectPath && typeof ev.cwd === 'string' && ev.cwd.trim()) {
      projectPath = ev.cwd.trim();
    }
    if (ev.isSidechain === true) {
      isInternal = true;
    }

    const ts = toEpochMs(ev.timestamp, 0);
    if (ts > 0) {
      if (startedAt === 0 || ts < startedAt) startedAt = ts;
      if (ts > updatedAt) updatedAt = ts;
    }

    if (ev.type === 'summary' && typeof ev.summary === 'string' && ev.summary.trim()) {
      titleCandidate = ev.summary.trim();
      continue;
    }

    const role = ev.message?.role ?? (ev.type === 'user' || ev.type === 'assistant' ? ev.type : '');
    if (role !== 'user' && role !== 'assistant') continue;

    const content = ev.message?.content;
    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    const stepToolCalls: TimelineToolCall[] = [];
    let hasToolResultOnly = false;

    if (typeof content === 'string') {
      textParts.push(content);
    } else if (Array.isArray(content)) {
      let sawNonResult = false;
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'text' && typeof b.text === 'string') {
          textParts.push(b.text);
          sawNonResult = true;
        } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
          thinkingParts.push(b.thinking);
          hasThinking = true;
          sawNonResult = true;
        } else if (b.type === 'tool_use') {
          sawNonResult = true;
          const callId = typeof b.id === 'string' ? b.id : `tc_${toolCallCount}`;
          const name = typeof b.name === 'string' ? b.name : 'unknown';
          toolCallCount += 1;
          bumpToolUsage(toolMap, name, { calls: 1, errors: 0 });
          const tc: TimelineToolCall | undefined = opts.includeSteps
            ? {
                callId,
                name,
                args: sanitizeToolValue(b.input ?? {}),
                status: 'completed',
              }
            : undefined;
          toolCallById.set(callId, { name, tc });
          if (tc) stepToolCalls.push(tc);
        } else if (b.type === 'tool_result') {
          const callId = typeof b.tool_use_id === 'string' ? b.tool_use_id : '';
          const isErr = b.is_error === true;
          const outText =
            typeof b.content === 'string'
              ? b.content
              : Array.isArray(b.content)
                ? b.content
                    .map((c) => {
                      if (typeof c === 'string') return c;
                      if (c && typeof c === 'object' && typeof (c as Record<string, unknown>).text === 'string') {
                        return (c as Record<string, unknown>).text as string;
                      }
                      return stringifyOutput(c);
                    })
                    .join('\n')
                : stringifyOutput(b.content);
          const linked = toolCallById.get(callId);
          if (isErr) {
            toolErrorCount += 1;
            hasToolError = true;
            if (linked) {
              bumpToolUsage(toolMap, linked.name, { calls: 0, errors: 1 });
            } else {
              bumpToolUsage(toolMap, 'unknown', { calls: 0, errors: 1 });
            }
          }
          const safeOut = sanitizeSecretString(outText);
          if (linked?.tc) {
            linked.tc.output = truncateString(safeOut);
            linked.tc.status = isErr ? 'failed' : 'completed';
            if (isErr) linked.tc.error = truncateString(safeOut, 4096);
          } else if (opts.includeSteps) {
            stepToolCalls.push({
              callId: callId || `tr_${stepCount}`,
              name: linked?.name ?? 'tool_result',
              args: {},
              output: truncateString(safeOut),
              status: isErr ? 'failed' : 'completed',
              error: isErr ? truncateString(safeOut, 4096) : null,
            });
          }
        }
      }
      if (!sawNonResult && content.some((b) => (b as Record<string, unknown>)?.type === 'tool_result')) {
        hasToolResultOnly = true;
      }
    }

    const joinedText = textParts.join('\n').trim();
    const joinedThinking = thinkingParts.join('\n').trim();

    if (role === 'user' && !hasToolResultOnly && joinedText) {
      messageCount += 1;
      if (!titleCandidate) titleCandidate = joinedText.slice(0, 80);
      if (!previewCandidate) previewCandidate = joinedText;
      appendFtsChunk(ftsChunks, ftsLen, joinedText, opts.maxBodyFtsChars);
    } else if (role === 'assistant') {
      if (joinedText || stepToolCalls.length > 0 || joinedThinking) {
        messageCount += 1;
      }
      if (!previewCandidate && joinedText) previewCandidate = joinedText;
      appendFtsChunk(ftsChunks, ftsLen, joinedText, opts.maxBodyFtsChars);
      const u = ev.message?.usage;
      const model = typeof ev.message?.model === 'string' ? ev.message.model : '';
      if (u || model) {
        const inp = Math.max(0, Math.round(u?.input_tokens ?? 0));
        const out = Math.max(0, Math.round(u?.output_tokens ?? 0));
        const cr = Math.max(0, Math.round(u?.cache_read_input_tokens ?? 0));
        const cw = Math.max(0, Math.round(u?.cache_creation_input_tokens ?? 0));
        tokensInput += inp;
        tokensOutput += out;
        tokensCacheRead += cr;
        tokensCacheWrite += cw;
        bumpModelUsage(modelMap, 'anthropic', model || 'claude', {
          calls: 1,
          input: inp,
          cacheRead: cr,
          cacheWrite: cw,
          output: out,
        });
      }
    }

    if (hasToolResultOnly && !joinedText && !opts.includeSteps) {
      continue;
    }

    stepCount += 1;
    if (opts.includeSteps) {
      const u = ev.message?.usage;
      steps.push({
        index: steps.length,
        kind: hasToolResultOnly ? 'tool' : role === 'user' ? 'user' : 'assistant',
        timestamp: ts || null,
        model: role === 'assistant' ? ev.message?.model : undefined,
        provider: role === 'assistant' ? 'anthropic' : undefined,
        text: joinedText ? truncateString(sanitizeSecretString(joinedText), 64 * 1024) : undefined,
        thinking: joinedThinking ? truncateString(sanitizeSecretString(joinedThinking), 64 * 1024) : undefined,
        toolCalls: stepToolCalls.length > 0 ? stepToolCalls : undefined,
        usage: u
          ? {
              input: Math.max(0, Math.round(u.input_tokens ?? 0)),
              cacheRead: Math.max(0, Math.round(u.cache_read_input_tokens ?? 0)),
              cacheWrite: Math.max(0, Math.round(u.cache_creation_input_tokens ?? 0)),
              output: Math.max(0, Math.round(u.output_tokens ?? 0)),
              reasoning: 0,
            }
          : undefined,
      });
    }
  }

  const fallbackTime = Math.round(st.mtimeMs);
  if (startedAt === 0) startedAt = fallbackTime;
  if (updatedAt === 0) updatedAt = fallbackTime;

  const primary = pickPrimaryModel(modelMap, 'anthropic', '');
  const record: ParsedSessionIndexRecord = {
    id: `claude:${rawId}`,
    source: 'claude',
    rawId,
    title: normalizeTitle(titleCandidate, `Claude ${rawId.slice(0, 8)}`),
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
    tokensReasoning: 0,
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
