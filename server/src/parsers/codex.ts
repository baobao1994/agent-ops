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

function walkJsonlFiles(dir: string, out: DiscoveredFileItem[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsonlFiles(full, out);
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

export function discoverCodexFiles(paths: AgentOpsPaths): DiscoveredFileItem[] {
  if (!fs.existsSync(paths.codexSessionsDir)) return [];
  const results: DiscoveredFileItem[] = [];
  walkJsonlFiles(paths.codexSessionsDir, results);
  return results;
}

interface CodexLine {
  timestamp?: string | number;
  type?: string;
  payload?: Record<string, unknown>;
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (typeof rec.text === 'string') parts.push(rec.text);
    }
  }
  return parts.join('\n').trim();
}

export function parseCodexFile(
  filePath: string,
  opts: { maxBodyFtsChars: number; includeSteps: boolean },
): ParsedSessionReplayResult {
  const st = fs.statSync(filePath);
  const rawContent = fs.readFileSync(filePath, 'utf8');
  const lines = rawContent.split('\n');

  let rawId = path.basename(filePath, '.jsonl');
  let projectPath = '';
  let currentModel = '';
  let currentProvider = 'openai';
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
  let tokensOutput = 0;
  let tokensReasoning = 0;

  let lastTotalInput = 0;
  let lastTotalCached = 0;
  let lastTotalOutput = 0;
  let lastTotalReasoning = 0;

  const modelMap = new Map<string, ParsedModelUsage>();
  const toolMap = new Map<string, ParsedToolUsage>();
  const toolCallById = new Map<string, { name: string; tc?: TimelineToolCall }>();
  const steps: TimelineStep[] = [];
  const ftsChunks: string[] = [];
  const ftsLen = { len: 0 };

  for (const line of lines) {
    if (!line.trim()) continue;
    const ev = safeJsonParse<CodexLine>(line);
    if (!ev || typeof ev !== 'object') continue;

    const ts = toEpochMs(ev.timestamp, 0);
    if (ts > 0) {
      if (startedAt === 0 || ts < startedAt) startedAt = ts;
      if (ts > updatedAt) updatedAt = ts;
    }

    const payload = ev.payload ?? {};

    if (ev.type === 'session_meta') {
      if (typeof payload.id === 'string' && payload.id.trim()) {
        rawId = payload.id.trim();
      }
      if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
        projectPath = payload.cwd.trim();
      }
      if (typeof payload.model === 'string' && payload.model.trim()) {
        currentModel = payload.model.trim();
      }
      if (typeof payload.model_provider === 'string' && payload.model_provider.trim()) {
        currentProvider = payload.model_provider.trim();
      }
      continue;
    }

    if (ev.type === 'turn_context') {
      if (typeof payload.cwd === 'string' && payload.cwd.trim() && !projectPath) {
        projectPath = payload.cwd.trim();
      }
      if (typeof payload.model === 'string' && payload.model.trim()) {
        currentModel = payload.model.trim();
      }
      continue;
    }

    if (ev.type === 'event_msg') {
      const pType = payload.type;
      if (pType === 'token_count') {
        const info = payload.info as Record<string, unknown> | undefined;
        const total = info?.total_token_usage as Record<string, unknown> | undefined;
        const last = info?.last_token_usage as Record<string, unknown> | undefined;

        if (total) {
          const tIn = Math.max(0, Math.round(Number(total.input_tokens ?? 0)));
          const tCached = Math.max(0, Math.round(Number(total.cached_input_tokens ?? 0)));
          const tOut = Math.max(0, Math.round(Number(total.output_tokens ?? 0)));
          const tReason = Math.max(0, Math.round(Number(total.reasoning_output_tokens ?? 0)));
          const dIn = Math.max(0, tIn - lastTotalInput);
          const dCached = Math.max(0, tCached - lastTotalCached);
          const dOut = Math.max(0, tOut - lastTotalOutput);
          const dReason = Math.max(0, tReason - lastTotalReasoning);
          lastTotalInput = Math.max(lastTotalInput, tIn);
          lastTotalCached = Math.max(lastTotalCached, tCached);
          lastTotalOutput = Math.max(lastTotalOutput, tOut);
          lastTotalReasoning = Math.max(lastTotalReasoning, tReason);
          if (dIn + dCached + dOut + dReason > 0) {
            tokensInput += dIn;
            tokensCacheRead += dCached;
            tokensOutput += dOut;
            tokensReasoning += dReason;
            bumpModelUsage(modelMap, currentProvider, currentModel || 'codex', {
              calls: 1,
              input: dIn,
              cacheRead: dCached,
              output: dOut,
              reasoning: dReason,
            });
          }
        } else if (last) {
          const dIn = Math.max(0, Math.round(Number(last.input_tokens ?? 0)));
          const dCached = Math.max(0, Math.round(Number(last.cached_input_tokens ?? 0)));
          const dOut = Math.max(0, Math.round(Number(last.output_tokens ?? 0)));
          const dReason = Math.max(0, Math.round(Number(last.reasoning_output_tokens ?? 0)));
          if (dIn + dCached + dOut + dReason > 0) {
            tokensInput += dIn;
            tokensCacheRead += dCached;
            tokensOutput += dOut;
            tokensReasoning += dReason;
            bumpModelUsage(modelMap, currentProvider, currentModel || 'codex', {
              calls: 1,
              input: dIn,
              cacheRead: dCached,
              output: dOut,
              reasoning: dReason,
            });
          }
        }
      } else if (pType === 'agent_reasoning' && typeof payload.text === 'string' && payload.text.trim()) {
        hasThinking = true;
        if (opts.includeSteps) {
          steps.push({
            index: steps.length,
            kind: 'thinking',
            timestamp: ts || null,
            thinking: truncateString(sanitizeSecretString(payload.text), 64 * 1024),
          });
        }
      }
      continue;
    }

    if (ev.type === 'response_item') {
      const pType = payload.type;
      if (pType === 'message') {
        const role = typeof payload.role === 'string' ? payload.role : '';
        const text = extractMessageText(payload.content);
        if (!text) continue;
        if (role === 'user') {
          messageCount += 1;
          stepCount += 1;
          if (!titleCandidate) titleCandidate = text.slice(0, 80);
          if (!previewCandidate) previewCandidate = text;
          appendFtsChunk(ftsChunks, ftsLen, text, opts.maxBodyFtsChars);
          if (opts.includeSteps) {
            steps.push({
              index: steps.length,
              kind: 'user',
              timestamp: ts || null,
              text: truncateString(sanitizeSecretString(text), 64 * 1024),
            });
          }
        } else if (role === 'assistant') {
          messageCount += 1;
          stepCount += 1;
          if (!previewCandidate) previewCandidate = text;
          appendFtsChunk(ftsChunks, ftsLen, text, opts.maxBodyFtsChars);
          if (opts.includeSteps) {
            steps.push({
              index: steps.length,
              kind: 'assistant',
              timestamp: ts || null,
              model: currentModel || undefined,
              provider: currentProvider || undefined,
              text: truncateString(sanitizeSecretString(text), 64 * 1024),
            });
          }
        }
      } else if (pType === 'reasoning') {
        hasThinking = true;
        stepCount += 1;
        const summary = Array.isArray(payload.summary)
          ? payload.summary
              .map((s) => (s && typeof s === 'object' ? String((s as Record<string, unknown>).text ?? '') : ''))
              .filter(Boolean)
              .join('\n')
          : '';
        if (opts.includeSteps && summary) {
          steps.push({
            index: steps.length,
            kind: 'thinking',
            timestamp: ts || null,
            thinking: truncateString(sanitizeSecretString(summary), 64 * 1024),
          });
        }
      } else if (pType === 'function_call' || pType === 'custom_tool_call') {
        const callId = typeof payload.call_id === 'string' ? payload.call_id : `cx_${toolCallCount}`;
        const name = typeof payload.name === 'string' ? payload.name : 'unknown';
        const rawArgs = payload.arguments ?? payload.input ?? {};
        const parsedArgs =
          typeof rawArgs === 'string' ? safeJsonParse(rawArgs) ?? rawArgs : rawArgs;
        toolCallCount += 1;
        stepCount += 1;
        bumpToolUsage(toolMap, name, { calls: 1, errors: 0 });
        const tc: TimelineToolCall | undefined = opts.includeSteps
          ? {
              callId,
              name,
              args: sanitizeToolValue(parsedArgs),
              status: 'completed',
            }
          : undefined;
        toolCallById.set(callId, { name, tc });
        if (opts.includeSteps && tc) {
          steps.push({
            index: steps.length,
            kind: 'tool',
            timestamp: ts || null,
            toolCalls: [tc],
          });
        }
      } else if (pType === 'function_call_output' || pType === 'custom_tool_call_output') {
        const callId = typeof payload.call_id === 'string' ? payload.call_id : '';
        const outText = stringifyOutput(payload.output);
        const linked = toolCallById.get(callId);
        let exitCode: number | null = null;
        const exitMatch = outText.match(/Exit code:\s*(-?\d+)/i);
        if (exitMatch) {
          exitCode = Number.parseInt(exitMatch[1], 10);
        }
        const isErr = (exitCode !== null && exitCode !== 0) || /^error:/im.test(outText);
        if (isErr) {
          toolErrorCount += 1;
          hasToolError = true;
          bumpToolUsage(toolMap, linked?.name ?? 'unknown', { calls: 0, errors: 1 });
        }
        if (linked?.tc) {
          const safeOut = sanitizeSecretString(outText);
          linked.tc.output = truncateString(safeOut);
          linked.tc.exitCode = exitCode;
          linked.tc.status = isErr ? 'failed' : 'completed';
          if (isErr) linked.tc.error = truncateString(safeOut, 4096);
        }
      }
    }
  }

  const fallbackTime = Math.round(st.mtimeMs);
  if (startedAt === 0) startedAt = fallbackTime;
  if (updatedAt === 0) updatedAt = fallbackTime;

  const primary = pickPrimaryModel(modelMap, currentProvider, currentModel);
  const record: ParsedSessionIndexRecord = {
    id: `codex:${rawId}`,
    source: 'codex',
    rawId,
    title: normalizeTitle(titleCandidate, `Codex ${rawId.slice(0, 8)}`),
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
