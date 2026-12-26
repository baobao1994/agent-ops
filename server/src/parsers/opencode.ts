import fs from 'node:fs';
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
  appendFtsChunk,
  buildPreview,
  bumpModelUsage,
  bumpToolUsage,
  normalizeTitle,
  pickPrimaryModel,
  safeJsonParse,
  stringifyOutput,
  type ParsedModelUsage,
  type ParsedSessionIndexRecord,
  type ParsedToolUsage,
} from './types.js';

// Strict whitelist of tables queried in opencode.db: session, message, part, project.
// NEVER query account, account_state, control_account, credential, or session_share.

interface OpenCodeSessionRow {
  id: string;
  project_id: string | null;
  parent_id: string | null;
  title: string | null;
  directory: string | null;
  cost: number | null;
  tokens_input: number | null;
  tokens_output: number | null;
  tokens_reasoning: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  model: string | null;
  time_created: number | null;
  time_updated: number | null;
}

interface OpenCodeMessageRow {
  id: string;
  session_id: string;
  time_created: number | null;
  data: string;
}

interface OpenCodePartRow {
  id: string;
  message_id: string;
  session_id: string;
  time_created: number | null;
  data: string;
}

export interface OpenCodeIndexItem {
  sourceKey: string;
  watermarkSeq: number;
  record: ParsedSessionIndexRecord;
}

export function listOpencodeSessionWatermarks(
  dbPath: string,
): Array<{ id: string; timeUpdated: number }> {
  if (!fs.existsSync(dbPath)) return [];
  const db = openReadOnlyExternalDb(dbPath);
  try {
    const rows = db
      .prepare('SELECT id, time_updated FROM session')
      .all() as Array<{ id: string; time_updated: number | null }>;
    return rows.map((r) => ({ id: r.id, timeUpdated: Math.round(Number(r.time_updated ?? 0)) }));
  } finally {
    db.close();
  }
}

export function indexOpencodeSessions(
  dbPath: string,
  opts: { maxBodyFtsChars: number; targetIds?: Set<string> },
): OpenCodeIndexItem[] {
  if (!fs.existsSync(dbPath)) return [];
  const db = openReadOnlyExternalDb(dbPath);
  try {
    const projectMap = new Map<string, string>();
    try {
      const projRows = db
        .prepare('SELECT id, worktree FROM project')
        .all() as Array<{ id: string; worktree: string | null }>;
      for (const p of projRows) {
        if (p.id && p.worktree) projectMap.set(p.id, p.worktree);
      }
    } catch {
      // project table optional fallback
    }

    const sessionCols = new Set(
      (db.prepare('PRAGMA table_info(session)').all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    const modelSelect = sessionCols.has('model') ? 'model' : 'NULL AS model';

    const sessionRows = db
      .prepare(
        `SELECT id, project_id, parent_id, title, directory, cost,
                tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
                ${modelSelect}, time_created, time_updated
         FROM session`,
      )
      .all() as unknown as OpenCodeSessionRow[];

    const msgStmt = db.prepare(
      'SELECT id, session_id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created ASC',
    );
    const partStmt = db.prepare(
      'SELECT id, message_id, session_id, time_created, data FROM part WHERE session_id = ? ORDER BY time_created ASC',
    );

    const results: OpenCodeIndexItem[] = [];

    for (const s of sessionRows) {
      if (opts.targetIds && !opts.targetIds.has(s.id)) continue;

      const msgs = msgStmt.all(s.id) as unknown as OpenCodeMessageRow[];
      const parts = partStmt.all(s.id) as unknown as OpenCodePartRow[];

      const modelMap = new Map<string, ParsedModelUsage>();
      const toolMap = new Map<string, ParsedToolUsage>();
      const ftsChunks: string[] = [];
      const ftsLen = { len: 0 };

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
      let costUsd = Number(s.cost ?? 0) || 0;
      let msgCostSum = 0;
      let previewCandidate = '';
      let firstUserTitle = '';
      let fallbackProvider = '';
      let fallbackModel = s.model ?? '';

      const msgRoleById = new Map<string, string>();

      for (const m of msgs) {
        const d = safeJsonParse<Record<string, unknown>>(m.data);
        if (!d) continue;
        const role = typeof d.role === 'string' ? d.role : '';
        msgRoleById.set(m.id, role);
        if (role === 'user' || role === 'assistant') {
          messageCount += 1;
          stepCount += 1;
        }

        const nestedModel =
          d.model && typeof d.model === 'object'
            ? (d.model as Record<string, unknown>)
            : undefined;
        const providerID =
          (typeof d.providerID === 'string' && d.providerID) ||
          (typeof nestedModel?.providerID === 'string' && nestedModel.providerID) ||
          '';
        const modelID =
          (typeof d.modelID === 'string' && d.modelID) ||
          (typeof nestedModel?.modelID === 'string' && nestedModel.modelID) ||
          '';

        if (!fallbackProvider && providerID) fallbackProvider = providerID;
        if (!fallbackModel && modelID) fallbackModel = modelID;

        if (typeof d.cost === 'number' && Number.isFinite(d.cost)) {
          msgCostSum += d.cost;
        }

        if (role === 'assistant') {
          const tok =
            d.tokens && typeof d.tokens === 'object'
              ? (d.tokens as Record<string, unknown>)
              : undefined;
          const cache =
            tok?.cache && typeof tok.cache === 'object'
              ? (tok.cache as Record<string, unknown>)
              : undefined;
          const inp = Math.max(0, Math.round(Number(tok?.input ?? 0)));
          const out = Math.max(0, Math.round(Number(tok?.output ?? 0)));
          const reason = Math.max(0, Math.round(Number(tok?.reasoning ?? 0)));
          const cr = Math.max(0, Math.round(Number(cache?.read ?? 0)));
          const cw = Math.max(0, Math.round(Number(cache?.write ?? 0)));
          tokensInput += inp;
          tokensOutput += out;
          tokensReasoning += reason;
          tokensCacheRead += cr;
          tokensCacheWrite += cw;
          if (inp + out + reason + cr + cw > 0 || modelID) {
            bumpModelUsage(modelMap, providerID || fallbackProvider, modelID || fallbackModel, {
              calls: 1,
              input: inp,
              cacheRead: cr,
              cacheWrite: cw,
              output: out,
              reasoning: reason,
            });
          }
        }
      }

      for (const p of parts) {
        const d = safeJsonParse<Record<string, unknown>>(p.data);
        if (!d) continue;
        const pType = typeof d.type === 'string' ? d.type : '';
        if (pType === 'text' && typeof d.text === 'string') {
          const role = msgRoleById.get(p.message_id);
          if (role === 'user' && !firstUserTitle && d.text.trim()) {
            firstUserTitle = d.text.trim().slice(0, 80);
          }
          if (!previewCandidate && d.text.trim()) {
            previewCandidate = d.text.trim();
          }
          appendFtsChunk(ftsChunks, ftsLen, d.text, opts.maxBodyFtsChars);
        } else if (pType === 'reasoning') {
          hasThinking = true;
        } else if (pType === 'tool') {
          const toolName = typeof d.tool === 'string' ? d.tool : 'unknown';
          const state =
            d.state && typeof d.state === 'object'
              ? (d.state as Record<string, unknown>)
              : {};
          const status = typeof state.status === 'string' ? state.status.toLowerCase() : '';
          const metaObj =
            state.metadata && typeof state.metadata === 'object'
              ? (state.metadata as Record<string, unknown>)
              : undefined;
          const metaExit =
            typeof metaObj?.exit === 'number'
              ? metaObj.exit
              : typeof metaObj?.exitCode === 'number'
                ? metaObj.exitCode
                : null;
          const isErr =
            status === 'error' ||
            status === 'failed' ||
            Boolean(state.error) ||
            (metaExit !== null && metaExit !== 0);
          toolCallCount += 1;
          stepCount += 1;
          if (isErr) {
            toolErrorCount += 1;
            hasToolError = true;
          }
          bumpToolUsage(toolMap, toolName, { calls: 1, errors: isErr ? 1 : 0 });
        } else if (pType === 'patch') {
          const files = Array.isArray(d.files) ? d.files : [];
          if (files.length > 0) {
            toolCallCount += 1;
            bumpToolUsage(toolMap, 'patch', { calls: 1, errors: 0 });
          }
        }
      }

      // If message rows didn't have tokens, fall back to session-level columns
      if (tokensInput + tokensOutput + tokensReasoning + tokensCacheRead + tokensCacheWrite === 0) {
        tokensInput = Math.max(0, Math.round(Number(s.tokens_input ?? 0)));
        tokensOutput = Math.max(0, Math.round(Number(s.tokens_output ?? 0)));
        tokensReasoning = Math.max(0, Math.round(Number(s.tokens_reasoning ?? 0)));
        tokensCacheRead = Math.max(0, Math.round(Number(s.tokens_cache_read ?? 0)));
        tokensCacheWrite = Math.max(0, Math.round(Number(s.tokens_cache_write ?? 0)));
      }
      if (msgCostSum > costUsd) costUsd = msgCostSum;

      const projectPath =
        (s.directory && s.directory.trim()) ||
        (s.project_id ? projectMap.get(s.project_id) ?? '' : '');
      const createdAt = toEpochMs(s.time_created, Date.now());
      const updatedAt = toEpochMs(s.time_updated, createdAt);
      const primary = pickPrimaryModel(modelMap, fallbackProvider, fallbackModel);

      results.push({
        sourceKey: s.id,
        watermarkSeq: Math.round(Number(s.time_updated ?? updatedAt)),
        record: {
          id: `opencode:${s.id}`,
          source: 'opencode',
          rawId: s.id,
          title: normalizeTitle(s.title || firstUserTitle, `OpenCode ${s.id.slice(0, 8)}`),
          preview: buildPreview(previewCandidate || s.title || firstUserTitle),
          projectPath,
          projectName: projectNameFromPath(projectPath),
          primaryModel: primary.model,
          primaryProvider: primary.provider,
          startedAt: createdAt,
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
          costUsd,
          parentSessionId: s.parent_id ? `opencode:${s.parent_id}` : null,
          nativeSessionId: null,
          agentRole: null,
          teamPreset: null,
          sourceFile: `sqlite:opencode:${s.id}`,
          isInternal: false,
          modelUsages: Array.from(modelMap.values()),
          toolUsages: Array.from(toolMap.values()),
          bodyText: ftsChunks.join(' '),
        },
      });
    }

    return results;
  } finally {
    db.close();
  }
}

export function replayOpencodeSession(dbPath: string, rawSessionId: string): TimelineStep[] {
  if (!fs.existsSync(dbPath)) return [];
  const db = openReadOnlyExternalDb(dbPath);
  try {
    const msgs = db
      .prepare(
        'SELECT id, session_id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created ASC',
      )
      .all(rawSessionId) as unknown as OpenCodeMessageRow[];

    const parts = db
      .prepare(
        'SELECT id, message_id, session_id, time_created, data FROM part WHERE session_id = ? ORDER BY time_created ASC',
      )
      .all(rawSessionId) as unknown as OpenCodePartRow[];

    const partsByMsg = new Map<string, OpenCodePartRow[]>();
    for (const p of parts) {
      let arr = partsByMsg.get(p.message_id);
      if (!arr) {
        arr = [];
        partsByMsg.set(p.message_id, arr);
      }
      arr.push(p);
    }

    const steps: TimelineStep[] = [];
    for (const m of msgs) {
      const md = safeJsonParse<Record<string, unknown>>(m.data) ?? {};
      const role = typeof md.role === 'string' ? md.role : 'assistant';
      const nestedModel =
        md.model && typeof md.model === 'object'
          ? (md.model as Record<string, unknown>)
          : undefined;
      const model =
        (typeof md.modelID === 'string' && md.modelID) ||
        (typeof nestedModel?.modelID === 'string' && nestedModel.modelID) ||
        undefined;
      const provider =
        (typeof md.providerID === 'string' && md.providerID) ||
        (typeof nestedModel?.providerID === 'string' && nestedModel.providerID) ||
        undefined;
      const tok =
        md.tokens && typeof md.tokens === 'object'
          ? (md.tokens as Record<string, unknown>)
          : undefined;
      const cache =
        tok?.cache && typeof tok.cache === 'object'
          ? (tok.cache as Record<string, unknown>)
          : undefined;

      const msgParts = partsByMsg.get(m.id) ?? [];
      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      const toolCalls: TimelineToolCall[] = [];

      for (const p of msgParts) {
        const pd = safeJsonParse<Record<string, unknown>>(p.data);
        if (!pd) continue;
        const pType = typeof pd.type === 'string' ? pd.type : '';
        if (pType === 'text' && typeof pd.text === 'string') {
          textParts.push(pd.text);
        } else if (pType === 'reasoning' && typeof pd.text === 'string') {
          thinkingParts.push(pd.text);
        } else if (pType === 'tool') {
          const state =
            pd.state && typeof pd.state === 'object'
              ? (pd.state as Record<string, unknown>)
              : {};
          const rawStatus = typeof state.status === 'string' ? state.status.toLowerCase() : '';
          const metaObj =
            state.metadata && typeof state.metadata === 'object'
              ? (state.metadata as Record<string, unknown>)
              : undefined;
          const exitCode =
            typeof metaObj?.exit === 'number'
              ? metaObj.exit
              : typeof metaObj?.exitCode === 'number'
                ? metaObj.exitCode
                : null;
          const isErr =
            rawStatus === 'error' ||
            rawStatus === 'failed' ||
            Boolean(state.error) ||
            (exitCode !== null && exitCode !== 0);
          const outVal = state.output ?? state.error ?? '';
          const safeOut = sanitizeToolValue(outVal);
          toolCalls.push({
            callId:
              typeof pd.callID === 'string' && pd.callID.trim()
                ? pd.callID.trim()
                : p.id,
            name: typeof pd.tool === 'string' ? pd.tool : 'unknown',
            args: sanitizeToolValue(state.input ?? {}),
            output: typeof safeOut === 'string' ? safeOut : stringifyOutput(safeOut),
            status: isErr ? 'failed' : rawStatus === 'running' ? 'running' : 'completed',
            exitCode,
            error: isErr ? truncateString(sanitizeSecretString(stringifyOutput(state.error ?? outVal)), 4096) : null,
          });
        } else if (pType === 'patch') {
          const files = Array.isArray(pd.files)
            ? pd.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
            : [];
          if (files.length > 0) {
            toolCalls.push({
              callId: `patch_${p.id}`,
              name: 'patch',
              args: { files },
              status: 'completed',
            });
          }
        }
      }

      const text = textParts.join('\n').trim();
      const thinking = thinkingParts.join('\n').trim();
      if (!text && !thinking && toolCalls.length === 0) continue;

      steps.push({
        index: steps.length,
        kind: role === 'user' ? 'user' : role === 'system' ? 'system' : 'assistant',
        timestamp: toEpochMs(m.time_created, 0) || null,
        model,
        provider,
        text: text ? truncateString(sanitizeSecretString(text), 64 * 1024) : undefined,
        thinking: thinking ? truncateString(sanitizeSecretString(thinking), 64 * 1024) : undefined,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        usage: tok
          ? {
              input: Math.max(0, Math.round(Number(tok.input ?? 0))),
              cacheRead: Math.max(0, Math.round(Number(cache?.read ?? 0))),
              cacheWrite: Math.max(0, Math.round(Number(cache?.write ?? 0))),
              output: Math.max(0, Math.round(Number(tok.output ?? 0))),
              reasoning: Math.max(0, Math.round(Number(tok.reasoning ?? 0))),
            }
          : undefined,
      });
    }

    return steps;
  } finally {
    db.close();
  }
}
