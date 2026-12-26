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
import { unwrapJsonEncodedString } from './extractors.js';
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

export interface AntigravityMetaEntry {
  convId: string;
  title: string;
  preview: string;
  projectPath: string;
  updatedAt: number;
  isInternal: boolean;
  lastModifiedMs: number;
}

function decodeWorkspaceUri(uri: string | undefined): string {
  if (!uri || typeof uri !== 'string') return '';
  let cleaned = uri.trim();
  if (cleaned.startsWith('file://')) {
    cleaned = cleaned.slice('file://'.length);
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // keep raw
    }
  }
  return cleaned;
}

export function cleanAntigravityUserText(raw: string): string {
  if (!raw) return '';
  let text = raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, ' ')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, ' ')
    .replace(/<chat-history-summary>[\s\S]*?<\/chat-history-summary>/gi, ' ')
    .replace(/<paseo-message\b[^>]*\/?>/gi, ' ')
    // Strip unclosed trailing metadata/system blocks if truncated mid-tag
    .replace(/<(?:ADDITIONAL_METADATA|SYSTEM_MESSAGE|USER_SETTINGS_CHANGE|chat-history-summary)>[\s\S]*$/gi, ' ')
    .replace(/<\/?(?:USER_REQUEST|ADDITIONAL_METADATA|SYSTEM_MESSAGE|USER_SETTINGS_CHANGE|chat-history-summary)>/gi, ' ');

  text = text.replace(/\r\n/g, '\n').trim();
  // Prefer the first meaningful non-empty line for clean titles/previews
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}

function unwrapAntigravityArgs(rawArgs: unknown): unknown {
  if (!rawArgs) return {};
  if (typeof rawArgs === 'string') {
    const parsed = safeJsonParse<unknown>(rawArgs);
    return parsed !== null ? unwrapAntigravityArgs(parsed) : unwrapJsonEncodedString(rawArgs);
  }
  if (Array.isArray(rawArgs)) {
    return rawArgs.map((item) =>
      typeof item === 'string' ? unwrapJsonEncodedString(item) : item,
    );
  }
  if (typeof rawArgs === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawArgs as Record<string, unknown>)) {
      out[k] = typeof v === 'string' ? unwrapJsonEncodedString(v) : v;
    }
    return out;
  }
  return rawArgs;
}

export function loadAntigravityMetadata(
  metadataFiles: string[],
): Map<string, AntigravityMetaEntry> {
  const merged = new Map<string, AntigravityMetaEntry>();

  for (const filePath of metadataFiles) {
    if (!fs.existsSync(filePath)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    const parsed = safeJsonParse<Record<string, unknown>>(raw);
    if (!parsed || typeof parsed !== 'object') continue;
    const conversations =
      parsed.conversations && typeof parsed.conversations === 'object'
        ? (parsed.conversations as Record<string, unknown>)
        : {};

    for (const [convId, rawEntry] of Object.entries(conversations)) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const entry = rawEntry as Record<string, unknown>;
      const summary =
        entry.summary && typeof entry.summary === 'object'
          ? (entry.summary as Record<string, unknown>)
          : {};
      const lastMod = toEpochMs(entry.last_modified_time ?? summary.UpdatedAt, 0);
      const prev = merged.get(convId);
      if (prev && prev.lastModifiedMs > lastMod) {
        continue;
      }

      const uris = Array.isArray(summary.WorkspaceURIs) ? summary.WorkspaceURIs : [];
      const firstUri = typeof uris[0] === 'string' ? uris[0] : '';

      merged.set(convId, {
        convId,
        title: typeof summary.Title === 'string' ? cleanAntigravityUserText(summary.Title) : '',
        preview: typeof summary.Preview === 'string' ? cleanAntigravityUserText(summary.Preview) : '',
        projectPath: decodeWorkspaceUri(firstUri),
        updatedAt: toEpochMs(summary.UpdatedAt, lastMod),
        isInternal: entry.is_internal === true || summary.Internal === true,
        lastModifiedMs: lastMod,
      });
    }
  }

  return merged;
}

export interface DiscoveredAntigravityItem extends DiscoveredFileItem {
  convId: string;
}

export function discoverAntigravityTranscripts(
  paths: AgentOpsPaths,
): DiscoveredAntigravityItem[] {
  const bestByConv = new Map<string, DiscoveredAntigravityItem>();

  for (const brainDir of paths.antigravityBrainDirs) {
    if (!fs.existsSync(brainDir)) continue;
    let convDirs: fs.Dirent[];
    try {
      convDirs = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of convDirs) {
      if (!entry.isDirectory()) continue;
      const convId = entry.name;
      const transcriptPath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(transcriptPath)) continue;
      try {
        const st = fs.statSync(transcriptPath);
        const mtimeMs = Math.round(st.mtimeMs);
        const prev = bestByConv.get(convId);
        if (!prev || mtimeMs > prev.mtimeMs) {
          bestByConv.set(convId, {
            convId,
            sourceKey: convId,
            filePath: transcriptPath,
            mtimeMs,
            sizeBytes: st.size,
          });
        }
      } catch {
        // ignore vanished file
      }
    }
  }

  return Array.from(bestByConv.values());
}

const MAX_FULL_FIELD_CHARS = 64 * 1024;

function loadFullTranscriptIndex(transcriptPath: string): Map<number, string> {
  const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
  const map = new Map<number, string>();
  if (!fs.existsSync(fullPath)) return map;
  let content: string;
  try {
    content = fs.readFileSync(fullPath, 'utf8');
  } catch {
    return map;
  }
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    const match = line.match(/"step_index"\s*:\s*(\d+)/);
    if (match) {
      map.set(Number.parseInt(match[1], 10), line);
    }
  }
  return map;
}

function inferProviderFromModel(model: string): string {
  const lower = (model || '').toLowerCase();
  if (lower.includes('claude')) return 'anthropic';
  if (lower.includes('gpt') || lower.includes('o1') || lower.includes('o3')) return 'openai';
  if (lower.includes('gemini')) return 'google';
  return 'antigravity';
}

export function parseAntigravityTranscript(
  filePath: string,
  convId: string,
  meta: AntigravityMetaEntry | undefined,
  opts: { maxBodyFtsChars: number; includeSteps: boolean },
): ParsedSessionReplayResult {
  const st = fs.statSync(filePath);
  const rawContent = fs.readFileSync(filePath, 'utf8');
  const lines = rawContent.split('\n');

  let fullIndex: Map<number, string> | null = null;
  let firstUserTitle = '';
  let previewCandidate = meta?.preview ?? '';
  let startedAt = 0;
  let updatedAt = meta?.updatedAt ?? 0;
  let messageCount = 0;
  let stepCount = 0;
  let toolCallCount = 0;
  let toolErrorCount = 0;
  let hasThinking = false;
  let hasToolError = false;
  let tokensInput = 0;
  let tokensCacheRead = 0;
  let tokensOutput = 0;
  let truncatedSteps = 0;

  const modelMap = new Map<string, ParsedModelUsage>();
  const toolMap = new Map<string, ParsedToolUsage>();
  const pendingToolCalls: TimelineToolCall[] = [];
  const steps: TimelineStep[] = [];
  const ftsChunks: string[] = [];
  const ftsLen = { len: 0 };

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    let ev = safeJsonParse<Record<string, unknown>>(rawLine);
    if (!ev || typeof ev !== 'object') continue;

    const hasTruncated =
      Array.isArray(ev.truncated_fields) && ev.truncated_fields.length > 0;
    if (hasTruncated && opts.includeSteps) {
      if (fullIndex === null) {
        fullIndex = loadFullTranscriptIndex(filePath);
      }
      const stepIdx = typeof ev.step_index === 'number' ? ev.step_index : -1;
      const fullLine = stepIdx >= 0 ? fullIndex.get(stepIdx) : undefined;
      if (fullLine) {
        const fullParsed = safeJsonParse<Record<string, unknown>>(fullLine);
        if (fullParsed) ev = fullParsed;
      }
    }

    const evType = typeof ev.type === 'string' ? ev.type : '';
    const ts = toEpochMs(ev.created_at ?? ev.timestamp, 0);
    if (ts > 0) {
      if (startedAt === 0 || ts < startedAt) startedAt = ts;
      if (ts > updatedAt) updatedAt = ts;
    }

    if (evType === 'USER_INPUT') {
      const text = typeof ev.content === 'string' ? ev.content : stringifyOutput(ev.content);
      const cleaned = cleanAntigravityUserText(text);
      const clipped = opts.includeSteps
        ? truncateString(sanitizeSecretString(text), MAX_FULL_FIELD_CHARS)
        : text;
      messageCount += 1;
      stepCount += 1;
      if (!firstUserTitle && cleaned) firstUserTitle = cleaned.slice(0, 80);
      if (!previewCandidate && cleaned) previewCandidate = cleaned;
      appendFtsChunk(ftsChunks, ftsLen, cleaned || text, opts.maxBodyFtsChars);
      if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'user',
          timestamp: ts || null,
          text: clipped,
          truncated: hasTruncated && fullIndex === null ? true : undefined,
        });
      }
      continue;
    }

    if (evType === 'PLANNER_RESPONSE') {
      const model = typeof ev.model === 'string' ? ev.model.trim() : '';
      const provider = inferProviderFromModel(model);
      const inp = Math.max(0, Math.round(Number(ev.input_tokens ?? 0)));
      const cr = Math.max(0, Math.round(Number(ev.cache_read_tokens ?? 0)));
      const out = Math.max(0, Math.round(Number(ev.output_tokens ?? 0)));
      if (inp + cr + out > 0 || model) {
        tokensInput += inp;
        tokensCacheRead += cr;
        tokensOutput += out;
        bumpModelUsage(modelMap, provider, model || 'antigravity', {
          calls: 1,
          input: inp,
          cacheRead: cr,
          output: out,
        });
      }

      const thinking = typeof ev.thinking === 'string' ? ev.thinking : '';
      const content = typeof ev.content === 'string' ? ev.content : '';
      if (thinking.trim()) hasThinking = true;

      const rawToolCalls = Array.isArray(ev.tool_calls) ? ev.tool_calls : [];
      const stepToolCalls: TimelineToolCall[] = [];
      for (const item of rawToolCalls) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === 'string' ? rec.name : 'unknown';
        const callId =
          typeof rec.id === 'string' && rec.id.trim()
            ? rec.id.trim()
            : `ag_${stepCount}_${stepToolCalls.length}`;
        toolCallCount += 1;
        bumpToolUsage(toolMap, name, { calls: 1, errors: 0 });
        if (opts.includeSteps) {
          const tc: TimelineToolCall = {
            callId,
            name,
            args: sanitizeToolValue(unwrapAntigravityArgs(rec.args ?? rec.arguments ?? {})),
            status: 'completed',
          };
          stepToolCalls.push(tc);
          pendingToolCalls.push(tc);
        }
      }

      if (content.trim() || thinking.trim() || stepToolCalls.length > 0) {
        messageCount += 1;
        stepCount += 1;
        if (!previewCandidate && content.trim()) previewCandidate = content.trim();
        appendFtsChunk(ftsChunks, ftsLen, content, opts.maxBodyFtsChars);
        if (opts.includeSteps) {
          if (hasTruncated && !fullIndex?.has(Number(ev.step_index ?? -1))) {
            truncatedSteps += 1;
          }
          steps.push({
            index: steps.length,
            kind: 'assistant',
            timestamp: ts || null,
            model: model || undefined,
            provider,
            text: content
              ? truncateString(sanitizeSecretString(content), MAX_FULL_FIELD_CHARS)
              : undefined,
            thinking: thinking
              ? truncateString(sanitizeSecretString(thinking), MAX_FULL_FIELD_CHARS)
              : undefined,
            toolCalls: stepToolCalls.length > 0 ? stepToolCalls : undefined,
            usage:
              inp + cr + out > 0
                ? { input: inp, cacheRead: cr, cacheWrite: 0, output: out, reasoning: 0 }
                : undefined,
          });
        }
      }
      continue;
    }

    if (evType === 'GENERIC') {
      const statusStr = typeof ev.status === 'string' ? ev.status.toUpperCase() : '';
      const exitCode = typeof ev.exit_code === 'number' ? ev.exit_code : null;
      const errText =
        typeof ev.error === 'string' && ev.error.trim() ? ev.error.trim() : null;
      const isErr =
        statusStr === 'ERROR' ||
        statusStr === 'INVALID' ||
        (exitCode !== null && exitCode !== 0) ||
        Boolean(errText);
      const outRaw = typeof ev.content === 'string' ? ev.content : stringifyOutput(ev.content);

      const linked = pendingToolCalls.shift();
      if (isErr) {
        toolErrorCount += 1;
        hasToolError = true;
        bumpToolUsage(toolMap, linked?.name ?? 'generic', { calls: 0, errors: 1 });
      }
      if (opts.includeSteps) {
        const safeOut = sanitizeToolValue(outRaw);
        const outStr = typeof safeOut === 'string' ? safeOut : stringifyOutput(safeOut);
        if (linked) {
          linked.output = outStr;
          linked.exitCode = exitCode;
          linked.status = isErr ? 'failed' : 'completed';
          if (isErr) linked.error = errText ?? truncateString(outStr, 4096);
        } else {
          steps.push({
            index: steps.length,
            kind: 'tool',
            timestamp: ts || null,
            text: outStr || undefined,
            toolCalls: [
              {
                callId: `ag_gen_${steps.length}`,
                name: 'result',
                args: {},
                output: outStr,
                exitCode,
                status: isErr ? 'failed' : 'completed',
                error: isErr ? errText ?? truncateString(outStr, 4096) : null,
              },
            ],
          });
        }
      }
      stepCount += 1;
      continue;
    }

    if (evType === 'CHECKPOINT') {
      const inp = Math.max(0, Math.round(Number(ev.input_tokens ?? 0)));
      const cr = Math.max(0, Math.round(Number(ev.cache_read_tokens ?? 0)));
      const out = Math.max(0, Math.round(Number(ev.output_tokens ?? 0)));
      if (inp + cr + out > 0) {
        const model = typeof ev.model === 'string' ? ev.model.trim() : '';
        const provider = inferProviderFromModel(model);
        tokensInput += inp;
        tokensCacheRead += cr;
        tokensOutput += out;
        bumpModelUsage(modelMap, provider, model || 'checkpoint', {
          calls: 1,
          input: inp,
          cacheRead: cr,
          output: out,
        });
      }
      continue;
    }

    if (evType === 'ERROR_MESSAGE') {
      const errMsg = typeof ev.content === 'string' ? ev.content : stringifyOutput(ev.error ?? ev);
      stepCount += 1;
      if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'error',
          timestamp: ts || null,
          text: truncateString(sanitizeSecretString(errMsg), 4096),
        });
      }
    }
  }

  const fallbackTime = Math.round(st.mtimeMs);
  if (startedAt === 0) startedAt = fallbackTime;
  if (updatedAt === 0) updatedAt = fallbackTime;

  const projectPath = meta?.projectPath ?? '';
  const primary = pickPrimaryModel(modelMap, 'google', '');
  const cleanMetaTitle = meta?.title ? cleanAntigravityUserText(meta.title) : '';
  const cleanPreview = cleanAntigravityUserText(previewCandidate || cleanMetaTitle || firstUserTitle);
  const record: ParsedSessionIndexRecord = {
    id: `antigravity:${convId}`,
    source: 'antigravity',
    rawId: convId,
    title: normalizeTitle(cleanMetaTitle || firstUserTitle, `Antigravity ${convId.slice(0, 8)}`),
    preview: buildPreview(cleanPreview),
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
    tokensReasoning: 0,
    costUsd: 0,
    parentSessionId: null,
    nativeSessionId: null,
    agentRole: null,
    teamPreset: null,
    sourceFile: filePath,
    isInternal: meta?.isInternal ?? false,
    modelUsages: Array.from(modelMap.values()),
    toolUsages: Array.from(toolMap.values()),
    bodyText: ftsChunks.join(' '),
  };

  return { record, steps, truncatedSteps };
}
