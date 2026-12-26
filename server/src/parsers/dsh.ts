import fs from 'node:fs';
import path from 'node:path';
import type { AgentOpsPaths } from '../config/paths.js';
import type { TimelineStep, TimelineToolCall } from '../types/contracts.js';
import {
  projectNameFromPath,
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
import { decompressZstdMultiFrame } from './zstd.js';

export function discoverDshFiles(paths: AgentOpsPaths): DiscoveredFileItem[] {
  const root = paths.dshSessionsDir;
  if (!fs.existsSync(root)) return [];
  const results: DiscoveredFileItem[] = [];

  let cwdDirs: fs.Dirent[];
  try {
    cwdDirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const cwdEntry of cwdDirs) {
    if (!cwdEntry.isDirectory()) continue;
    const cwdPath = path.join(root, cwdEntry.name);
    let sessionDirs: fs.Dirent[];
    try {
      sessionDirs = fs.readdirSync(cwdPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sesEntry of sessionDirs) {
      if (!sesEntry.isDirectory()) continue;
      const sesPath = path.join(cwdPath, sesEntry.name);
      const v4 = path.join(sesPath, 'session.v4.jsonl.zstd');
      const v1 = path.join(sesPath, 'session.jsonl.zstd');
      const chosen = fs.existsSync(v4) ? v4 : fs.existsSync(v1) ? v1 : null;
      if (!chosen) continue;
      try {
        const st = fs.statSync(chosen);
        results.push({
          sourceKey: chosen,
          filePath: chosen,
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

/**
 * Restores an encoded DSH cwd directory name like "--Users-liuxi-ai-agent-ops--"
 * into an actual filesystem path by greedily matching existing directory segments.
 */
export function decodeDshCwd(encoded: string): string {
  const stripped = encoded.replace(/^-+/, '').replace(/-+$/, '');
  if (!stripped) return '';
  const tokens = stripped.split('-').filter(Boolean);
  if (tokens.length === 0) return '';

  let current = '/';
  let i = 0;

  while (i < tokens.length) {
    let matchedLen = 0;
    let matchedCandidate = '';

    // Try longest hyphen-joined segment first (e.g. "agent-ops")
    for (let end = tokens.length; end > i; end--) {
      const seg = tokens.slice(i, end).join('-');
      const candidate = current === '/' ? `/${seg}` : path.posix.join(current, seg);
      if (fs.existsSync(candidate)) {
        matchedLen = end - i;
        matchedCandidate = candidate;
        break;
      }
    }

    if (matchedLen > 0) {
      current = matchedCandidate;
      i += matchedLen;
    } else {
      const seg = tokens[i];
      current = current === '/' ? `/${seg}` : path.posix.join(current, seg);
      i += 1;
    }
  }

  return current;
}

function extractTextBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (rec.type === 'text' && typeof rec.text === 'string') {
        parts.push(rec.text);
      }
    }
  }
  return parts.join('\n').trim();
}

function readFileBounded(filePath: string, fileSize: number, maxBytes: number): {
  buf: Buffer;
  capped: boolean;
} {
  if (fileSize <= maxBytes) {
    return { buf: fs.readFileSync(filePath), capped: false };
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return { buf: buf.subarray(0, bytesRead), capped: true };
  } finally {
    fs.closeSync(fd);
  }
}

export function parseDshFile(
  filePath: string,
  opts: { maxZstdFileBytes: number; maxBodyFtsChars: number; includeSteps: boolean },
): ParsedSessionReplayResult {
  const st = fs.statSync(filePath);
  const { buf: rawBuf, capped } = readFileBounded(filePath, st.size, opts.maxZstdFileBytes);
  const decompressed = decompressZstdMultiFrame(rawBuf, opts.maxZstdFileBytes);
  const text = decompressed.text;
  const truncated = capped || decompressed.truncated;

  const sessionDirName = path.basename(path.dirname(filePath));
  const encodedCwdDir = path.basename(path.dirname(path.dirname(filePath)));

  let rawId = sessionDirName;
  let projectPath = '';
  let defaultProvider = '';
  let defaultModel = '';
  let titleCandidate = '';
  let firstUserTitle = '';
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
  let agentRole: string | null = null;
  let teamPreset: string | null = null;
  let truncatedSteps = truncated ? 1 : 0;

  const modelMap = new Map<string, ParsedModelUsage>();
  const toolMap = new Map<string, ParsedToolUsage>();
  const seenCallIds = new Map<string, { name: string; tc?: TimelineToolCall }>();
  const steps: TimelineStep[] = [];
  const ftsChunks: string[] = [];
  const ftsLen = { len: 0 };

  const lines = text.split('\n');
  for (const line of lines) {
    if (!line.trim()) continue;
    const ev = safeJsonParse<Record<string, unknown>>(line);
    if (!ev || typeof ev !== 'object') continue;

    const evType = typeof ev.type === 'string' ? ev.type : '';
    const data =
      ev.data && typeof ev.data === 'object' ? (ev.data as Record<string, unknown>) : undefined;

    // Immediately drop heavy replay/stream payloads to keep peak RSS low
    if (evType === 'assistant/message' && data) {
      delete data.stream;
      const msg = data.message as Record<string, unknown> | undefined;
      if (msg && msg.source && typeof msg.source === 'object') {
        delete (msg.source as Record<string, unknown>).replayState;
      }
    }

    const evTime = toEpochMs(ev.time ?? ev.createdAt ?? data?.createdAt, 0);
    if (evTime > 0) {
      if (startedAt === 0 || evTime < startedAt) startedAt = evTime;
      if (evTime > updatedAt) updatedAt = evTime;
    }

    if (evType === 'session') {
      const idVal = ev.id ?? data?.id;
      if (typeof idVal === 'string' && idVal.trim()) rawId = idVal.trim();
      const cwdVal = ev.cwd ?? data?.cwd;
      if (typeof cwdVal === 'string' && cwdVal.trim()) projectPath = cwdVal.trim();
      const presetVal = ev.agentPreset ?? data?.agentPreset;
      if (typeof presetVal === 'string' && presetVal.trim()) teamPreset = presetVal.trim();
      continue;
    }

    if (evType === 'session/title') {
      const t = data?.title ?? ev.title;
      if (typeof t === 'string' && t.trim()) titleCandidate = t.trim();
      continue;
    }

    if (evType === 'request/context' || evType === 'request/header') {
      const prov = data?.provider ?? (data?.source as Record<string, unknown> | undefined)?.provider;
      const mod = data?.model ?? (data?.source as Record<string, unknown> | undefined)?.model;
      if (typeof prov === 'string' && prov.trim()) defaultProvider = prov.trim();
      if (typeof mod === 'string' && mod.trim()) defaultModel = mod.trim();
      continue;
    }

    if (evType === 'user/message') {
      const msgText = extractTextBlocks(data?.content ?? ev.content);
      if (!msgText) continue;
      messageCount += 1;
      stepCount += 1;
      if (!firstUserTitle) firstUserTitle = msgText.slice(0, 80);
      if (!previewCandidate) previewCandidate = msgText;
      appendFtsChunk(ftsChunks, ftsLen, msgText, opts.maxBodyFtsChars);
      if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'user',
          timestamp: evTime || null,
          text: msgText,
        });
      }
      continue;
    }

    if (evType === 'assistant/message') {
      const msg =
        data?.message && typeof data.message === 'object'
          ? (data.message as Record<string, unknown>)
          : {};
      const source =
        msg.source && typeof msg.source === 'object'
          ? (msg.source as Record<string, unknown>)
          : {};
      const prov =
        (typeof source.provider === 'string' && source.provider.trim()) ||
        defaultProvider ||
        'unknown';
      const mod =
        (typeof source.model === 'string' && source.model.trim()) ||
        defaultModel ||
        'unknown';

      const usageObj =
        data?.usage && typeof data.usage === 'object'
          ? (data.usage as Record<string, unknown>)
          : undefined;
      const inp = Math.max(0, Math.round(Number(usageObj?.inputTokens ?? 0)));
      const out = Math.max(0, Math.round(Number(usageObj?.outputTokens ?? 0)));
      const cr = Math.max(0, Math.round(Number(usageObj?.cacheReadTokens ?? 0)));
      const cw = Math.max(0, Math.round(Number(usageObj?.cacheWriteTokens ?? 0)));
      const reason = Math.max(0, Math.round(Number(usageObj?.reasoningTokens ?? 0)));
      if (inp + out + cr + cw + reason > 0 || (mod && mod !== 'unknown')) {
        tokensInput += inp;
        tokensOutput += out;
        tokensCacheRead += cr;
        tokensCacheWrite += cw;
        tokensReasoning += reason;
        bumpModelUsage(modelMap, prov, mod, {
          calls: 1,
          input: inp,
          cacheRead: cr,
          cacheWrite: cw,
          output: out,
          reasoning: reason,
        });
      }

      const contentArr = Array.isArray(msg.content) ? msg.content : [];
      const textParts: string[] = [];
      const reasoningParts: string[] = [];
      const stepToolCalls: TimelineToolCall[] = [];

      for (const block of contentArr) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        const bType = b.type;
        if (bType === 'text' && typeof b.text === 'string') {
          textParts.push(b.text);
        } else if (bType === 'reasoning' && typeof b.text === 'string') {
          reasoningParts.push(b.text);
          hasThinking = true;
        } else if (bType === 'reasoning' && typeof b.reasoning === 'string') {
          reasoningParts.push(b.reasoning);
          hasThinking = true;
        } else if (bType === 'tool-call') {
          const callId =
            typeof b.id === 'string' && b.id.trim()
              ? b.id.trim()
              : typeof b.callId === 'string' && b.callId.trim()
                ? b.callId.trim()
                : `dsh_${toolCallCount}`;
          const name = typeof b.name === 'string' ? b.name : 'unknown';
          const rawArgs = b.arguments ?? b.args ?? {};
          const parsedArgs =
            typeof rawArgs === 'string' ? safeJsonParse(rawArgs) ?? rawArgs : rawArgs;

          if (!seenCallIds.has(callId)) {
            toolCallCount += 1;
            bumpToolUsage(toolMap, name, { calls: 1, errors: 0 });
            const tc: TimelineToolCall | undefined = opts.includeSteps
              ? {
                  callId,
                  name,
                  args: sanitizeToolValue(parsedArgs),
                  status: 'completed',
                }
              : undefined;
            seenCallIds.set(callId, { name, tc });
            if (tc) stepToolCalls.push(tc);
          }
        }
      }

      const joinedText = textParts.join('\n').trim();
      const joinedReasoning = reasoningParts.join('\n').trim();
      if (joinedText || joinedReasoning || stepToolCalls.length > 0) {
        messageCount += 1;
        stepCount += 1;
        if (!previewCandidate && joinedText) previewCandidate = joinedText;
        appendFtsChunk(ftsChunks, ftsLen, joinedText, opts.maxBodyFtsChars);
        if (opts.includeSteps) {
          steps.push({
            index: steps.length,
            kind: 'assistant',
            timestamp: evTime || null,
            model: mod !== 'unknown' ? mod : undefined,
            provider: prov !== 'unknown' ? prov : undefined,
            text: joinedText || undefined,
            thinking: joinedReasoning || undefined,
            toolCalls: stepToolCalls.length > 0 ? stepToolCalls : undefined,
            usage: usageObj
              ? {
                  input: inp,
                  cacheRead: cr,
                  cacheWrite: cw,
                  output: out,
                  reasoning: reason,
                }
              : undefined,
          });
        }
      }
      continue;
    }

    if (evType === 'tool/call') {
      const callId =
        typeof data?.callId === 'string' && data.callId.trim()
          ? data.callId.trim()
          : `dsh_tc_${toolCallCount}`;
      const name = typeof data?.name === 'string' ? data.name : 'unknown';
      if (seenCallIds.has(callId)) {
        // Already captured inside assistant/message; do not double count
        continue;
      }
      const rawArgs = data?.arguments ?? data?.args ?? {};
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
      seenCallIds.set(callId, { name, tc });
      if (opts.includeSteps && tc) {
        steps.push({
          index: steps.length,
          kind: 'tool',
          timestamp: evTime || null,
          toolCalls: [tc],
        });
      }
      continue;
    }

    if (evType === 'tool/result') {
      const msg =
        data?.message && typeof data.message === 'object'
          ? (data.message as Record<string, unknown>)
          : {};
      const callId =
        typeof msg.toolCallId === 'string'
          ? msg.toolCallId
          : typeof data?.callId === 'string'
            ? data.callId
            : '';
      const isErr = msg.isError === true || data?.isError === true;
      const outText =
        extractTextBlocks(msg.content ?? data?.content) || stringifyOutput(msg.content ?? data?.result);
      const linked = seenCallIds.get(callId);
      if (isErr) {
        toolErrorCount += 1;
        hasToolError = true;
        bumpToolUsage(toolMap, linked?.name ?? 'unknown', { calls: 0, errors: 1 });
      }
      if (linked?.tc) {
        const cleanOut = sanitizeToolValue(outText);
        linked.tc.output = typeof cleanOut === 'string' ? cleanOut : stringifyOutput(cleanOut);
        linked.tc.status = isErr ? 'failed' : 'completed';
        if (isErr) {
          linked.tc.error = truncateString(linked.tc.output, 4096);
        }
      }
      continue;
    }

    if (evType === 'error' || evType === 'session/error') {
      const errMsg =
        typeof data?.message === 'string'
          ? data.message
          : typeof ev.message === 'string'
            ? ev.message
            : stringifyOutput(data ?? ev);
      stepCount += 1;
      if (opts.includeSteps) {
        steps.push({
          index: steps.length,
          kind: 'error',
          timestamp: evTime || null,
          text: truncateString(errMsg, 4096),
        });
      }
    }
  }

  if (!projectPath && encodedCwdDir) {
    projectPath = decodeDshCwd(encodedCwdDir);
  }

  const fallbackTime = Math.round(st.mtimeMs);
  if (startedAt === 0) startedAt = fallbackTime;
  if (updatedAt === 0) updatedAt = fallbackTime;

  const primary = pickPrimaryModel(modelMap, defaultProvider, defaultModel);
  const record: ParsedSessionIndexRecord = {
    id: `dsh:${rawId}`,
    source: 'dsh',
    rawId,
    title: normalizeTitle(titleCandidate || firstUserTitle, `DSH ${rawId.slice(0, 8)}`),
    preview: buildPreview(previewCandidate || titleCandidate || firstUserTitle),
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
    agentRole,
    teamPreset,
    sourceFile: filePath,
    isInternal: false,
    modelUsages: Array.from(modelMap.values()),
    toolUsages: Array.from(toolMap.values()),
    bodyText: ftsChunks.join(' '),
  };

  return { record, steps, truncatedSteps };
}
