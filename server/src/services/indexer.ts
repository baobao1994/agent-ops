import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ServerEnvConfig } from '../config/env.js';
import type { AgentOpsPaths } from '../config/paths.js';
import { normalizeForFts } from '../db/fts.js';
import {
  discoverAntigravityTranscripts,
  loadAntigravityMetadata,
  parseAntigravityTranscript,
} from '../parsers/antigravity.js';
import { discoverClaudeFiles, parseClaudeFile } from '../parsers/claude.js';
import { discoverCodexFiles, parseCodexFile } from '../parsers/codex.js';
import { discoverCursorFiles, parseCursorFile } from '../parsers/cursor.js';
import { discoverDoubaoFiles, parseDoubaoFile } from '../parsers/doubao.js';
import { discoverDshFiles, parseDshFile } from '../parsers/dsh.js';
import {
  indexOpencodeSessions,
  listOpencodeSessionWatermarks,
} from '../parsers/opencode.js';
import {
  indexPaseoAgentsBatch,
  listPaseoScopes,
  loadPaseoAgents,
} from '../parsers/paseo.js';
import type { ParsedSessionIndexRecord } from '../parsers/types.js';
import { loadTraeWorkspaceBatches } from '../parsers/trae.js';
import { discoverWorkBuddyFiles, parseWorkBuddyFile } from '../parsers/workbuddy.js';
import {
  SOURCE_TOOLS,
  type IndexStatus,
  type IndexSyncRequest,
  type SourceProgress,
  type SourceTool,
} from '../types/contracts.js';
import { toLocalDayKey } from '../utils/security.js';

const FAST_FIRST_ORDER: readonly SourceTool[] = [
  'opencode',
  'antigravity',
  'paseo',
  'claude',
  'codex',
  'dsh',
  'workbuddy',
  'trae',
  'doubao',
  'cursor',
];

export interface IndexEventPayload extends IndexStatus {
  source?: SourceTool;
  processed?: number;
  total?: number;
  errorMessage?: string;
}

export type IndexEvent =
  | { type: 'snapshot'; data: IndexEventPayload }
  | { type: 'progress'; data: IndexEventPayload }
  | { type: 'source_done'; data: IndexEventPayload }
  | { type: 'complete'; data: IndexEventPayload }
  | { type: 'error'; data: IndexEventPayload };

interface WatermarkRow {
  source_key: string;
  mtime_ms: number;
  size_bytes: number;
  watermark_seq: number;
  session_id: string | null;
}

interface PendingWriteItem {
  sourceKey: string;
  mtimeMs: number;
  sizeBytes: number;
  watermarkSeq: number;
  record: ParsedSessionIndexRecord;
}

function makeInitialSources(): Record<SourceTool, SourceProgress> {
  const out = {} as Record<SourceTool, SourceProgress>;
  for (const s of SOURCE_TOOLS) {
    out[s] = {
      source: s,
      state: 'pending',
      total: 0,
      processed: 0,
      indexed: 0,
      skipped: 0,
    };
  }
  return out;
}

function cloneStatus(status: IndexStatus): IndexStatus {
  const sources = {} as Record<SourceTool, SourceProgress>;
  for (const s of SOURCE_TOOLS) {
    sources[s] = { ...status.sources[s] };
  }
  return { ...status, sources };
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export class IndexerService {
  private readonly listeners = new Set<(ev: IndexEvent) => void>();
  private currentPromise: Promise<IndexStatus> | null = null;
  private aborted = false;
  private status: IndexStatus;

  constructor(
    private readonly db: DatabaseSync,
    private readonly paths: AgentOpsPaths,
    private readonly env: ServerEnvConfig,
  ) {
    this.status = {
      state: 'idle',
      jobId: null,
      trigger: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      totalSessions: this.countSessions(),
      sources: makeInitialSources(),
      lastError: null,
    };
  }

  private countSessions(): number {
    try {
      const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM sessions').get() as
        | { cnt: number }
        | undefined;
      return Number(row?.cnt ?? 0);
    } catch {
      return 0;
    }
  }

  getStatus(): IndexStatus {
    this.status.totalSessions = this.countSessions();
    return cloneStatus(this.status);
  }

  isRunning(): boolean {
    return this.currentPromise !== null;
  }

  async stop(): Promise<void> {
    this.aborted = true;
    const pending = this.currentPromise;
    if (pending) {
      try {
        await pending;
      } catch {
        // ignore errors during shutdown wait
      }
    }
  }

  private buildEventPayload(extra?: {
    source?: SourceTool;
    errorMessage?: string;
  }): IndexEventPayload {
    const base = this.getStatus();
    if (extra?.source) {
      const sp = base.sources[extra.source];
      return {
        ...base,
        source: extra.source,
        processed: sp.processed,
        total: sp.total,
        ...(extra.errorMessage !== undefined ? { errorMessage: extra.errorMessage } : {}),
      };
    }
    let processed = 0;
    let total = 0;
    for (const s of SOURCE_TOOLS) {
      processed += base.sources[s].processed;
      total += base.sources[s].total;
    }
    return {
      ...base,
      processed,
      total,
      ...(extra?.errorMessage !== undefined ? { errorMessage: extra.errorMessage } : {}),
    };
  }

  subscribe(listener: (ev: IndexEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(ev: IndexEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(ev);
      } catch {
        // ignore listener errors
      }
    }
  }

  triggerSync(
    req: IndexSyncRequest & { trigger?: 'startup' | 'manual' } = {},
  ): { jobId: string; status: IndexStatus; promise: Promise<IndexStatus> } {
    if (this.currentPromise && this.status.jobId) {
      return {
        jobId: this.status.jobId,
        status: this.getStatus(),
        promise: this.currentPromise,
      };
    }

    const jobId = crypto.randomUUID();
    const full = req.full === true;
    const requested = req.sources && req.sources.length > 0 ? new Set(req.sources) : null;
    const orderedSources = requested
      ? FAST_FIRST_ORDER.filter((s) => requested.has(s))
      : [...FAST_FIRST_ORDER];

    const startedAt = Date.now();
    const sources = makeInitialSources();
    for (const s of SOURCE_TOOLS) {
      if (!orderedSources.includes(s)) {
        sources[s].state = 'skipped';
      }
    }

    this.aborted = false;
    this.status = {
      state: 'running',
      jobId,
      trigger: req.trigger ?? 'manual',
      startedAt,
      finishedAt: null,
      durationMs: null,
      totalSessions: this.countSessions(),
      sources,
      lastError: null,
    };

    this.emit({ type: 'progress', data: this.buildEventPayload() });

    const promise = this.runSync(orderedSources, full, startedAt).finally(() => {
      this.currentPromise = null;
    });
    this.currentPromise = promise;

    return { jobId, status: this.getStatus(), promise };
  }

  private async runSync(
    sources: SourceTool[],
    full: boolean,
    startedAt: number,
  ): Promise<IndexStatus> {
    let anyError: string | null = null;

    for (const source of sources) {
      if (this.aborted) break;
      const prog = this.status.sources[source];
      prog.state = 'running';
      this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });

      try {
        await this.syncSource(source, full, prog);
        if (this.aborted) {
          prog.state = 'skipped';
          break;
        }
        prog.state = 'done';
        this.status.totalSessions = this.countSessions();
        this.emit({
          type: 'source_done',
          data: this.buildEventPayload({ source }),
        });
      } catch (err) {
        if (this.aborted) break;
        const msg = err instanceof Error ? err.message : String(err);
        prog.state = 'error';
        prog.error = msg;
        anyError = anyError ? `${anyError}; ${source}: ${msg}` : `${source}: ${msg}`;
        this.emit({
          type: 'error',
          data: this.buildEventPayload({ source, errorMessage: msg }),
        });
      }

      if (this.aborted) break;
      await yieldEventLoop();
    }

    const finishedAt = Date.now();
    this.status.finishedAt = finishedAt;
    this.status.durationMs = finishedAt - startedAt;
    this.status.totalSessions = this.countSessions();
    this.status.lastError = anyError;
    this.status.state = anyError ? 'error' : 'idle';

    const finalPayload = this.buildEventPayload();
    if (!this.aborted) {
      this.emit({ type: 'complete', data: finalPayload });
    }
    return this.getStatus();
  }

  private loadWatermarks(source: SourceTool): Map<string, WatermarkRow> {
    const rows = this.db
      .prepare(
        'SELECT source_key, mtime_ms, size_bytes, watermark_seq, session_id FROM source_watermarks WHERE source = ?',
      )
      .all(source) as unknown as WatermarkRow[];
    const map = new Map<string, WatermarkRow>();
    for (const r of rows) {
      map.set(r.source_key, r);
    }
    return map;
  }

  private writeBatch(source: SourceTool, items: PendingWriteItem[]): void {
    if (items.length === 0) return;
    const now = Date.now();

    const upsertSession = this.db.prepare(
      `INSERT INTO sessions (
         id, source, raw_id, title, preview, project_path, project_name,
         primary_model, primary_provider, started_at, updated_at, day_key,
         message_count, step_count, tool_call_count, tool_error_count,
         has_thinking, has_tool_error,
         tokens_input, tokens_cache_read, tokens_cache_write, tokens_output, tokens_reasoning,
         est_tokens_input, est_tokens_output,
         cost_usd, parent_session_id, native_session_id, agent_role, team_preset,
         source_file, is_internal, indexed_at
       ) VALUES (
         ?, ?, ?, ?, ?, ?, ?,
         ?, ?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?,
         ?, ?, ?, ?, ?,
         ?, ?,
         ?, ?, ?, ?, ?,
         ?, ?, ?
       )
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         preview = excluded.preview,
         project_path = excluded.project_path,
         project_name = excluded.project_name,
         primary_model = excluded.primary_model,
         primary_provider = excluded.primary_provider,
         started_at = excluded.started_at,
         updated_at = excluded.updated_at,
         day_key = excluded.day_key,
         message_count = excluded.message_count,
         step_count = excluded.step_count,
         tool_call_count = excluded.tool_call_count,
         tool_error_count = excluded.tool_error_count,
         has_thinking = excluded.has_thinking,
         has_tool_error = excluded.has_tool_error,
         tokens_input = excluded.tokens_input,
         tokens_cache_read = excluded.tokens_cache_read,
         tokens_cache_write = excluded.tokens_cache_write,
         tokens_output = excluded.tokens_output,
         tokens_reasoning = excluded.tokens_reasoning,
         est_tokens_input = excluded.est_tokens_input,
         est_tokens_output = excluded.est_tokens_output,
         cost_usd = excluded.cost_usd,
         parent_session_id = excluded.parent_session_id,
         native_session_id = excluded.native_session_id,
         agent_role = excluded.agent_role,
         team_preset = excluded.team_preset,
         source_file = excluded.source_file,
         is_internal = excluded.is_internal,
         indexed_at = excluded.indexed_at`,
    );

    const deleteModelUsage = this.db.prepare('DELETE FROM session_model_usage WHERE session_id = ?');
    const insertModelUsage = this.db.prepare(
      `INSERT INTO session_model_usage (
         session_id, provider, model, calls,
         tokens_input, tokens_cache_read, tokens_cache_write, tokens_output, tokens_reasoning
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const deleteToolUsage = this.db.prepare('DELETE FROM session_tool_usage WHERE session_id = ?');
    const insertToolUsage = this.db.prepare(
      'INSERT INTO session_tool_usage (session_id, tool_name, calls, errors) VALUES (?, ?, ?, ?)',
    );

    const deleteFts = this.db.prepare('DELETE FROM sessions_fts WHERE session_id = ?');
    const insertFts = this.db.prepare(
      'INSERT INTO sessions_fts (session_id, title_norm, project_norm, body_norm) VALUES (?, ?, ?, ?)',
    );

    const upsertWatermark = this.db.prepare(
      `INSERT INTO source_watermarks (source, source_key, mtime_ms, size_bytes, watermark_seq, session_id, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, source_key) DO UPDATE SET
         mtime_ms = excluded.mtime_ms,
         size_bytes = excluded.size_bytes,
         watermark_seq = excluded.watermark_seq,
         session_id = excluded.session_id,
         indexed_at = excluded.indexed_at`,
    );

    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        const r = item.record;
        const dayKey = toLocalDayKey(r.updatedAt);

        upsertSession.run(
          r.id,
          r.source,
          r.rawId,
          r.title,
          r.preview,
          r.projectPath,
          r.projectName,
          r.primaryModel,
          r.primaryProvider,
          r.startedAt,
          r.updatedAt,
          dayKey,
          r.messageCount,
          r.stepCount,
          r.toolCallCount,
          r.toolErrorCount,
          r.hasThinking ? 1 : 0,
          r.hasToolError ? 1 : 0,
          r.tokensInput,
          r.tokensCacheRead,
          r.tokensCacheWrite,
          r.tokensOutput,
          r.tokensReasoning,
          r.tokensEstimatedInput ?? 0,
          r.tokensEstimatedOutput ?? 0,
          r.costUsd,
          r.parentSessionId,
          r.nativeSessionId,
          r.agentRole,
          r.teamPreset,
          r.sourceFile,
          r.isInternal ? 1 : 0,
          now,
        );

        deleteModelUsage.run(r.id);
        for (const mu of r.modelUsages) {
          insertModelUsage.run(
            r.id,
            mu.provider,
            mu.model,
            mu.calls,
            mu.tokensInput,
            mu.tokensCacheRead,
            mu.tokensCacheWrite,
            mu.tokensOutput,
            mu.tokensReasoning,
          );
        }

        deleteToolUsage.run(r.id);
        for (const tu of r.toolUsages) {
          insertToolUsage.run(r.id, tu.toolName, tu.calls, tu.errors);
        }

        deleteFts.run(r.id);
        insertFts.run(
          r.id,
          normalizeForFts(r.title, 512),
          normalizeForFts(`${r.projectName} ${r.projectPath}`, 512),
          normalizeForFts(r.bodyText, this.env.maxBodyFtsChars),
        );

        upsertWatermark.run(
          source,
          item.sourceKey,
          item.mtimeMs,
          item.sizeBytes,
          item.watermarkSeq,
          r.id,
          now,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  private pruneOrphans(
    source: SourceTool,
    existingWatermarks: Map<string, WatermarkRow>,
    activeKeys: Set<string>,
  ): void {
    const stale: WatermarkRow[] = [];
    for (const [key, row] of existingWatermarks.entries()) {
      if (!activeKeys.has(key)) stale.push(row);
    }
    if (stale.length === 0) return;

    const delWm = this.db.prepare(
      'DELETE FROM source_watermarks WHERE source = ? AND source_key = ?',
    );
    const delFts = this.db.prepare('DELETE FROM sessions_fts WHERE session_id = ?');
    const delSes = this.db.prepare('DELETE FROM sessions WHERE id = ?');

    // Note: NEVER touch starred_sessions, vault_cards, or skill_backups!
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of stale) {
        delWm.run(source, row.source_key);
        if (row.session_id) {
          delFts.run(row.session_id);
          delSes.run(row.session_id);
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private async syncSource(
    source: SourceTool,
    full: boolean,
    prog: SourceProgress,
  ): Promise<void> {
    const batchSize = Math.max(1, this.env.batchSize);
    const watermarks = this.loadWatermarks(source);
    const activeKeys = new Set<string>();

    if (source === 'opencode') {
      const list = listOpencodeSessionWatermarks(this.paths.opencodeDbPath);
      prog.total = list.length;
      const toIndex = new Set<string>();

      for (const item of list) {
        activeKeys.add(item.id);
        const wm = watermarks.get(item.id);
        if (!full && wm && wm.watermark_seq === item.timeUpdated) {
          prog.processed += 1;
          prog.skipped += 1;
        } else {
          toIndex.add(item.id);
        }
      }

      if (toIndex.size > 0) {
        const indexed = indexOpencodeSessions(this.paths.opencodeDbPath, {
          maxBodyFtsChars: this.env.maxBodyFtsChars,
          targetIds: toIndex,
        });
        for (let i = 0; i < indexed.length; i += batchSize) {
          if (this.aborted) return;
          const slice = indexed.slice(i, i + batchSize).map<PendingWriteItem>((x) => ({
            sourceKey: x.sourceKey,
            mtimeMs: 0,
            sizeBytes: 0,
            watermarkSeq: x.watermarkSeq,
            record: x.record,
          }));
          this.writeBatch(source, slice);
          prog.processed += slice.length;
          prog.indexed += slice.length;
          this.status.totalSessions = this.countSessions();
          this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });
          await yieldEventLoop();
        }
      }

      if (!this.aborted) this.pruneOrphans(source, watermarks, activeKeys);
      return;
    }

    if (source === 'paseo') {
      const agentsMap = loadPaseoAgents(this.paths);
      const scopesMap = listPaseoScopes(this.paths.paseoDbPath);
      const agents = Array.from(agentsMap.values());
      prog.total = agents.length;

      const changedAgents = [];
      for (const agent of agents) {
        activeKeys.add(agent.id);
        const scope = scopesMap.get(agent.id);
        const seq = scope ? scope.activeMaxSeqEnd : 0;
        const wm = watermarks.get(agent.id);
        if (!full && wm && wm.mtime_ms === agent.fileMtimeMs && wm.watermark_seq === seq) {
          prog.processed += 1;
          prog.skipped += 1;
        } else {
          changedAgents.push(agent);
        }
      }

      for (let i = 0; i < changedAgents.length; i += batchSize) {
        if (this.aborted) return;
        const agentSlice = changedAgents.slice(i, i + batchSize);
        const items = indexPaseoAgentsBatch(this.paths.paseoDbPath, agentSlice, scopesMap, {
          maxBodyFtsChars: this.env.maxBodyFtsChars,
        }).map<PendingWriteItem>((x) => ({
          sourceKey: x.sourceKey,
          mtimeMs: x.mtimeMs,
          sizeBytes: 0,
          watermarkSeq: x.watermarkSeq,
          record: x.record,
        }));
        this.writeBatch(source, items);
        prog.processed += items.length;
        prog.indexed += items.length;
        this.status.totalSessions = this.countSessions();
        this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });
        await yieldEventLoop();
      }

      if (!this.aborted) this.pruneOrphans(source, watermarks, activeKeys);
      return;
    }

    if (source === 'antigravity') {
      const meta = loadAntigravityMetadata(this.paths.antigravityMetadataFiles);
      const discovered = discoverAntigravityTranscripts(this.paths);
      prog.total = discovered.length;

      let batch: PendingWriteItem[] = [];
      for (const item of discovered) {
        if (this.aborted) return;
        activeKeys.add(item.sourceKey);
        const wm = watermarks.get(item.sourceKey);
        if (!full && wm && wm.mtime_ms === item.mtimeMs && wm.size_bytes === item.sizeBytes) {
          prog.processed += 1;
          prog.skipped += 1;
          continue;
        }
        try {
          const parsed = parseAntigravityTranscript(
            item.filePath,
            item.convId,
            meta.get(item.convId),
            { maxBodyFtsChars: this.env.maxBodyFtsChars, includeSteps: false },
          );
          batch.push({
            sourceKey: item.sourceKey,
            mtimeMs: item.mtimeMs,
            sizeBytes: item.sizeBytes,
            watermarkSeq: 0,
            record: parsed.record,
          });
        } catch {
          prog.processed += 1;
          prog.skipped += 1;
          continue;
        }

        if (batch.length >= batchSize) {
          this.writeBatch(source, batch);
          prog.processed += batch.length;
          prog.indexed += batch.length;
          batch = [];
          this.status.totalSessions = this.countSessions();
          this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });
          await yieldEventLoop();
        }
      }

      if (batch.length > 0 && !this.aborted) {
        this.writeBatch(source, batch);
        prog.processed += batch.length;
        prog.indexed += batch.length;
        this.status.totalSessions = this.countSessions();
        this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });
      }

      if (!this.aborted) this.pruneOrphans(source, watermarks, activeKeys);
      return;
    }

    if (source === 'trae') {
      // Trae 会话按 workspace 的 state.vscdb 聚合，水位按 DB 的 mtime+size（含 -wal）
      const batches = loadTraeWorkspaceBatches(this.paths, {
        maxBodyFtsChars: this.env.maxBodyFtsChars,
      });
      let total = 0;
      for (const b of batches) total += b.entries.length;
      prog.total = total;

      let batch: PendingWriteItem[] = [];
      for (const b of batches) {
        if (this.aborted) return;
        for (const entry of b.entries) {
          if (this.aborted) return;
          activeKeys.add(entry.sourceKey);
          const wm = watermarks.get(entry.sourceKey);
          if (!full && wm && wm.mtime_ms === b.mtimeMs && wm.size_bytes === b.sizeBytes) {
            prog.processed += 1;
            prog.skipped += 1;
            continue;
          }
          batch.push({
            sourceKey: entry.sourceKey,
            mtimeMs: b.mtimeMs,
            sizeBytes: b.sizeBytes,
            watermarkSeq: 0,
            record: entry.record,
          });
          if (batch.length >= batchSize) {
            this.writeBatch(source, batch);
            prog.processed += batch.length;
            prog.indexed += batch.length;
            batch = [];
            this.status.totalSessions = this.countSessions();
            this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });
            await yieldEventLoop();
          }
        }
      }
      if (batch.length > 0 && !this.aborted) {
        this.writeBatch(source, batch);
        prog.processed += batch.length;
        prog.indexed += batch.length;
        this.status.totalSessions = this.countSessions();
        this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });
      }
      if (!this.aborted) this.pruneOrphans(source, watermarks, activeKeys);
      return;
    }

    // File-based JSONL / Zstd sources: claude, codex, dsh, workbuddy, doubao, cursor
    const discovered =
      source === 'claude'
        ? discoverClaudeFiles(this.paths)
        : source === 'codex'
          ? discoverCodexFiles(this.paths)
          : source === 'dsh'
            ? discoverDshFiles(this.paths)
            : source === 'workbuddy'
              ? discoverWorkBuddyFiles(this.paths)
              : source === 'doubao'
                ? discoverDoubaoFiles(this.paths)
                : discoverCursorFiles(this.paths);

    prog.total = discovered.length;
    let batch: PendingWriteItem[] = [];

    for (const item of discovered) {
      if (this.aborted) return;
      activeKeys.add(item.sourceKey);
      const wm = watermarks.get(item.sourceKey);
      if (!full && wm && wm.mtime_ms === item.mtimeMs && wm.size_bytes === item.sizeBytes) {
        prog.processed += 1;
        prog.skipped += 1;
        continue;
      }

      try {
        const parsed =
          source === 'claude'
            ? parseClaudeFile(item.filePath, {
                maxBodyFtsChars: this.env.maxBodyFtsChars,
                includeSteps: false,
              })
            : source === 'codex'
              ? parseCodexFile(item.filePath, {
                  maxBodyFtsChars: this.env.maxBodyFtsChars,
                  includeSteps: false,
                })
              : source === 'dsh'
                ? parseDshFile(item.filePath, {
                    maxZstdFileBytes: this.env.maxZstdFileBytes,
                    maxBodyFtsChars: this.env.maxBodyFtsChars,
                    includeSteps: false,
                  })
                : source === 'workbuddy'
                  ? parseWorkBuddyFile(item.filePath, {
                      maxBodyFtsChars: this.env.maxBodyFtsChars,
                      includeSteps: false,
                    })
                  : source === 'doubao'
                    ? parseDoubaoFile(item.filePath, {
                        maxBodyFtsChars: this.env.maxBodyFtsChars,
                        includeSteps: false,
                      })
                    : parseCursorFile(item.filePath, {
                        maxBodyFtsChars: this.env.maxBodyFtsChars,
                        includeSteps: false,
                      });

        batch.push({
          sourceKey: item.sourceKey,
          mtimeMs: item.mtimeMs,
          sizeBytes: item.sizeBytes,
          watermarkSeq: 0,
          record: parsed.record,
        });
      } catch {
        prog.processed += 1;
        prog.skipped += 1;
        continue;
      }

      if (batch.length >= batchSize) {
        this.writeBatch(source, batch);
        prog.processed += batch.length;
        prog.indexed += batch.length;
        batch = [];
        this.status.totalSessions = this.countSessions();
        this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });
        await yieldEventLoop();
      }
    }

    if (batch.length > 0 && !this.aborted) {
      this.writeBatch(source, batch);
      prog.processed += batch.length;
      prog.indexed += batch.length;
      this.status.totalSessions = this.countSessions();
      this.emit({ type: 'progress', data: this.buildEventPayload({ source }) });
    }

    if (!this.aborted) this.pruneOrphans(source, watermarks, activeKeys);
  }
}
