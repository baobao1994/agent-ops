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
import { unwrapJsonEncodedString } from './extractors.js';
import {
  appendFtsChunk,
  buildPreview,
  bumpToolUsage,
  normalizeTitle,
  safeJsonParse,
  stringifyOutput,
  type ParsedSessionIndexRecord,
  type ParsedToolUsage,
} from './types.js';

// Strict whitelist of tables queried in paseo.db:
// timeline_scopes, timeline_rows, agent_subscriptions.
// NEVER query timeline_text, mcp_server_credentials, or mcp_server_oauth_keys.

export interface PaseoAgentMeta {
  id: string;
  provider: string;
  cwd: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string;
  parentSessionId: string | null;
  agentRole: string | null;
  teamPreset: string | null;
  nativeSessionId: string | null;
  isInternal: boolean;
  filePath: string;
  fileMtimeMs: number;
}

function parseNativeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('plugin:')) {
    const parsed = safeJsonParse<Record<string, unknown>>(trimmed.slice(7));
    const data =
      parsed?.data && typeof parsed.data === 'object'
        ? (parsed.data as Record<string, unknown>)
        : parsed;
    const sid = data?.sessionId ?? data?.conversationId;
    return typeof sid === 'string' && sid.trim() ? sid.trim() : null;
  }
  return trimmed;
}

export function loadPaseoAgents(paths: AgentOpsPaths): Map<string, PaseoAgentMeta> {
  const map = new Map<string, PaseoAgentMeta>();
  const root = paths.paseoAgentsDir;
  if (!fs.existsSync(root)) return map;

  let subDirs: fs.Dirent[];
  try {
    subDirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return map;
  }

  for (const sub of subDirs) {
    if (!sub.isDirectory()) continue;
    const subPath = path.join(root, sub.name);
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(subPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue;
      const fullPath = path.join(subPath, file.name);
      let raw: string;
      let st: fs.Stats;
      try {
        st = fs.statSync(fullPath);
        raw = fs.readFileSync(fullPath, 'utf8');
      } catch {
        continue;
      }
      const obj = safeJsonParse<Record<string, unknown>>(raw);
      if (!obj || typeof obj !== 'object') continue;
      const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
      if (!id) continue;

      const labels =
        obj.labels && typeof obj.labels === 'object'
          ? (obj.labels as Record<string, unknown>)
          : {};
      const persistence =
        obj.persistence && typeof obj.persistence === 'object'
          ? (obj.persistence as Record<string, unknown>)
          : {};
      const runtimeInfo =
        obj.runtimeInfo && typeof obj.runtimeInfo === 'object'
          ? (obj.runtimeInfo as Record<string, unknown>)
          : {};

      const parentId =
        typeof labels['paseo.parent-agent-id'] === 'string' && labels['paseo.parent-agent-id'].trim()
          ? labels['paseo.parent-agent-id'].trim()
          : null;
      const roleVal =
        labels['paseo-team-manager.role'] ??
        labels['paseo_role'] ??
        labels['paseo_team_manager_role'] ??
        null;
      const presetVal =
        labels['paseo-team-manager.preset'] ??
        labels['paseo_team_preset'] ??
        null;

      const createdAt = toEpochMs(obj.createdAt, Math.round(st.mtimeMs));
      const updatedAt = Math.max(
        toEpochMs(obj.updatedAt, 0),
        toEpochMs(obj.lastActivityAt, 0),
        createdAt,
      );

      map.set(id, {
        id,
        provider: typeof obj.provider === 'string' ? obj.provider : 'paseo',
        cwd: typeof obj.cwd === 'string' ? obj.cwd : '',
        title: typeof obj.title === 'string' ? obj.title : '',
        createdAt,
        updatedAt,
        model: typeof runtimeInfo.model === 'string' ? runtimeInfo.model : '',
        parentSessionId: parentId ? `paseo:${parentId}` : null,
        agentRole: typeof roleVal === 'string' && roleVal.trim() ? roleVal.trim() : null,
        teamPreset: typeof presetVal === 'string' && presetVal.trim() ? presetVal.trim() : null,
        nativeSessionId: parseNativeSessionId(persistence.sessionId ?? runtimeInfo.sessionId),
        isInternal: obj.internal === true,
        filePath: fullPath,
        fileMtimeMs: Math.round(st.mtimeMs),
      });
    }
  }

  return map;
}

interface TimelineScopeRow {
  id: string;
  agent_id: string;
  active_count: number;
  active_max_seq_end: number;
}

export interface PaseoScopeSummary {
  scopeId: string;
  agentId: string;
  activeCount: number;
  activeMaxSeqEnd: number;
}

export function listPaseoScopes(dbPath: string): Map<string, PaseoScopeSummary> {
  const byAgent = new Map<string, PaseoScopeSummary>();
  if (!fs.existsSync(dbPath)) return byAgent;
  const db = openReadOnlyExternalDb(dbPath);
  try {
    const rows = db
      .prepare(
        'SELECT id, agent_id, active_count, active_max_seq_end FROM timeline_scopes WHERE subagent_id IS NULL',
      )
      .all() as unknown as TimelineScopeRow[];
    for (const r of rows) {
      if (!r.agent_id) continue;
      const prev = byAgent.get(r.agent_id);
      if (!prev || (r.active_max_seq_end ?? 0) >= prev.activeMaxSeqEnd) {
        byAgent.set(r.agent_id, {
          scopeId: r.id,
          agentId: r.agent_id,
          activeCount: Math.max(0, Number(r.active_count ?? 0)),
          activeMaxSeqEnd: Math.max(0, Number(r.active_max_seq_end ?? 0)),
        });
      }
    }
    return byAgent;
  } finally {
    db.close();
  }
}

export interface PaseoIndexItem {
  sourceKey: string;
  mtimeMs: number;
  watermarkSeq: number;
  record: ParsedSessionIndexRecord;
}

export function indexPaseoAgentsBatch(
  dbPath: string,
  agents: PaseoAgentMeta[],
  scopesByAgent: Map<string, PaseoScopeSummary>,
  opts: { maxBodyFtsChars: number },
): PaseoIndexItem[] {
  const scopeIds = agents
    .map((a) => scopesByAgent.get(a.id)?.scopeId)
    .filter((id): id is string => Boolean(id));

  const countsByScope = new Map<string, Map<string, number>>();
  const textByScope = new Map<string, { chunks: string[]; lenRef: { len: number }; preview: string; firstUserTitle: string }>();

  if (scopeIds.length > 0 && fs.existsSync(dbPath)) {
    const db = openReadOnlyExternalDb(dbPath);
    try {
      const chunkSize = 100;
      for (let i = 0; i < scopeIds.length; i += chunkSize) {
        const slice = scopeIds.slice(i, i + chunkSize);
        const placeholders = slice.map(() => '?').join(', ');

        const countRows = db
          .prepare(
            `SELECT scope_id, item_type, COUNT(*) AS cnt
             FROM timeline_rows
             WHERE scope_id IN (${placeholders}) AND retired_by IS NULL
             GROUP BY scope_id, item_type`,
          )
          .all(...slice) as Array<{ scope_id: string; item_type: string; cnt: number }>;

        for (const r of countRows) {
          let m = countsByScope.get(r.scope_id);
          if (!m) {
            m = new Map<string, number>();
            countsByScope.set(r.scope_id, m);
          }
          m.set(r.item_type, Number(r.cnt ?? 0));
        }

        const textRows = db
          .prepare(
            `SELECT scope_id, item_type, row
             FROM timeline_rows
             WHERE scope_id IN (${placeholders})
               AND item_type IN ('user_message', 'assistant_message', 'error')
               AND retired_by IS NULL
             ORDER BY seq_start ASC`,
          )
          .all(...slice) as Array<{ scope_id: string; item_type: string; row: string }>;

        for (const r of textRows) {
          let bucket = textByScope.get(r.scope_id);
          if (!bucket) {
            bucket = { chunks: [], lenRef: { len: 0 }, preview: '', firstUserTitle: '' };
            textByScope.set(r.scope_id, bucket);
          }
          const parsed = safeJsonParse<Record<string, unknown>>(r.row);
          if (!parsed) continue;
          const item =
            parsed.item && typeof parsed.item === 'object'
              ? (parsed.item as Record<string, unknown>)
              : parsed;
          const txt =
            typeof item.text === 'string'
              ? item.text
              : typeof item.message === 'string'
                ? item.message
                : '';
          if (!txt) continue;
          if (r.item_type === 'user_message' && !bucket.firstUserTitle) {
            bucket.firstUserTitle = txt.trim().slice(0, 80);
          }
          if (!bucket.preview) {
            bucket.preview = txt.trim();
          }
          appendFtsChunk(bucket.chunks, bucket.lenRef, txt, opts.maxBodyFtsChars);
        }
      }
    } finally {
      db.close();
    }
  }

  const results: PaseoIndexItem[] = [];
  for (const agent of agents) {
    const scope = scopesByAgent.get(agent.id);
    const counts = scope ? countsByScope.get(scope.scopeId) : undefined;
    const textBucket = scope ? textByScope.get(scope.scopeId) : undefined;

    const userCount = counts?.get('user_message') ?? 0;
    const asstCount = counts?.get('assistant_message') ?? 0;
    const toolCount = counts?.get('tool_call') ?? 0;
    const reasoningCount = counts?.get('reasoning') ?? 0;
    const errorCount = counts?.get('error') ?? 0;
    const stepCount = scope ? scope.activeCount : 0;

    // Paseo tokens stay 0 to avoid double-counting with native agent sessions
    results.push({
      sourceKey: agent.id,
      mtimeMs: agent.fileMtimeMs,
      watermarkSeq: scope ? scope.activeMaxSeqEnd : 0,
      record: {
        id: `paseo:${agent.id}`,
        source: 'paseo',
        rawId: agent.id,
        title: normalizeTitle(
          agent.title || textBucket?.firstUserTitle,
          `Paseo ${agent.id.slice(0, 8)}`,
        ),
        preview: buildPreview(textBucket?.preview || agent.title),
        projectPath: agent.cwd,
        projectName: projectNameFromPath(agent.cwd),
        primaryModel: agent.model,
        primaryProvider: agent.provider,
        startedAt: agent.createdAt,
        updatedAt: agent.updatedAt,
        messageCount: userCount + asstCount,
        stepCount,
        toolCallCount: toolCount,
        toolErrorCount: errorCount,
        hasThinking: reasoningCount > 0,
        hasToolError: errorCount > 0,
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
        tokensOutput: 0,
        tokensReasoning: 0,
        costUsd: 0,
        parentSessionId: agent.parentSessionId,
        nativeSessionId: agent.nativeSessionId,
        agentRole: agent.agentRole,
        teamPreset: agent.teamPreset,
        sourceFile: scope ? `sqlite:paseo:${scope.scopeId}` : agent.filePath,
        isInternal: agent.isInternal,
        modelUsages: [],
        toolUsages: [],
        bodyText: textBucket ? textBucket.chunks.join(' ') : '',
      },
    });
  }

  return results;
}

export function replayPaseoSession(dbPath: string, rawAgentId: string): {
  steps: TimelineStep[];
  toolUsages: ParsedToolUsage[];
} {
  if (!fs.existsSync(dbPath)) return { steps: [], toolUsages: [] };
  const db = openReadOnlyExternalDb(dbPath);
  try {
    const scope = db
      .prepare(
        `SELECT id FROM timeline_scopes
         WHERE agent_id = ? AND subagent_id IS NULL
         ORDER BY active_max_seq_end DESC
         LIMIT 1`,
      )
      .get(rawAgentId) as { id: string } | undefined;

    if (!scope?.id) return { steps: [], toolUsages: [] };

    const rows = db
      .prepare(
        `SELECT seq_start, seq_end, item_type, row
         FROM timeline_rows
         WHERE scope_id = ? AND retired_by IS NULL
         ORDER BY seq_start ASC`,
      )
      .all(scope.id) as Array<{
      seq_start: number;
      seq_end: number;
      item_type: string;
      row: string;
    }>;

    const steps: TimelineStep[] = [];
    const toolMap = new Map<string, ParsedToolUsage>();

    for (const r of rows) {
      const parsed = safeJsonParse<Record<string, unknown>>(r.row);
      if (!parsed) continue;
      const item =
        parsed.item && typeof parsed.item === 'object'
          ? (parsed.item as Record<string, unknown>)
          : parsed;
      const ts = toEpochMs(parsed.timestamp ?? item.timestamp, 0) || null;
      const provider = typeof parsed.provider === 'string' ? parsed.provider : undefined;

      if (r.item_type === 'user_message') {
        const text = typeof item.text === 'string' ? item.text : '';
        if (!text) continue;
        steps.push({
          index: steps.length,
          kind: 'user',
          timestamp: ts,
          provider,
          text: truncateString(sanitizeSecretString(text), 64 * 1024),
        });
      } else if (r.item_type === 'assistant_message') {
        const text = typeof item.text === 'string' ? item.text : '';
        if (!text) continue;
        steps.push({
          index: steps.length,
          kind: 'assistant',
          timestamp: ts,
          provider,
          text: truncateString(sanitizeSecretString(text), 64 * 1024),
        });
      } else if (r.item_type === 'reasoning') {
        const text = typeof item.text === 'string' ? item.text : '';
        if (!text) continue;
        steps.push({
          index: steps.length,
          kind: 'thinking',
          timestamp: ts,
          provider,
          thinking: truncateString(sanitizeSecretString(text), 64 * 1024),
        });
      } else if (r.item_type === 'error') {
        const msg =
          typeof item.message === 'string'
            ? item.message
            : typeof item.text === 'string'
              ? item.text
              : stringifyOutput(item);
        steps.push({
          index: steps.length,
          kind: 'error',
          timestamp: ts,
          provider,
          text: truncateString(sanitizeSecretString(msg), 8192),
        });
      } else if (r.item_type === 'tool_call') {
        const detail =
          item.detail && typeof item.detail === 'object'
            ? (item.detail as Record<string, unknown>)
            : {};
        const detailType = typeof detail.type === 'string' ? detail.type : 'unknown';
        const callId =
          typeof item.callId === 'string' && item.callId.trim()
            ? item.callId.trim()
            : `paseo_tc_${r.seq_start}`;
        const name =
          typeof item.name === 'string' && item.name.trim()
            ? item.name.trim()
            : detailType;
        const rawStatus = typeof item.status === 'string' ? item.status.toLowerCase() : 'completed';
        const errVal = item.error ? stringifyOutput(item.error) : null;
        const isErr = rawStatus === 'failed' || rawStatus === 'error' || Boolean(errVal);

        let args: unknown = {};
        let output = '';
        let exitCode: number | null = null;

        if (detailType === 'shell') {
          const rawCmd = typeof detail.command === 'string' ? unwrapJsonEncodedString(detail.command) : '';
          args = { command: rawCmd };
          output = stringifyOutput(detail.output ?? '');
          exitCode = typeof detail.exitCode === 'number' ? detail.exitCode : null;
        } else if (detailType === 'read') {
          args = { filePath: detail.filePath ?? '' };
        } else if (detailType === 'write') {
          args = { filePath: detail.filePath ?? '', content: detail.content ?? '' };
        } else if (detailType === 'edit') {
          args = {
            filePath: detail.filePath ?? '',
            oldString: detail.oldString ?? '',
            newString: detail.newString ?? '',
          };
        } else if (detailType === 'search') {
          args = { query: detail.query ?? '', toolName: detail.toolName ?? name };
        } else if (detailType === 'sub_agent') {
          args = {
            subAgentType: detail.subAgentType ?? null,
            childSessionId: detail.childSessionId ?? null,
          };
        } else {
          args = detail.input ?? {};
          output = stringifyOutput(detail.output ?? '');
        }

        const safeArgs = sanitizeToolValue(args);
        const safeOut = sanitizeToolValue(output);
        const tc: TimelineToolCall = {
          callId,
          name,
          args: safeArgs,
          output: typeof safeOut === 'string' ? safeOut : stringifyOutput(safeOut),
          exitCode,
          status:
            isErr || (exitCode !== null && exitCode !== 0)
              ? 'failed'
              : rawStatus === 'running'
                ? 'running'
                : 'completed',
          error: errVal ? truncateString(sanitizeSecretString(errVal), 4096) : null,
        };

        bumpToolUsage(toolMap, name, { calls: 1, errors: tc.status === 'failed' ? 1 : 0 });
        steps.push({
          index: steps.length,
          kind: 'tool',
          timestamp: ts,
          provider,
          toolCalls: [tc],
        });
      }
    }

    return { steps, toolUsages: Array.from(toolMap.values()) };
  } finally {
    db.close();
  }
}
