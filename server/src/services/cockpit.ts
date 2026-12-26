import type { DatabaseSync } from 'node:sqlite';
import {
  computeTokenTotals,
  SOURCE_TOOLS,
  type CockpitOverviewResponse,
  type HeatmapDay,
  type ModelRankItem,
  type ProjectRankItem,
  type SourceSummaryItem,
  type SourceTool,
  type ToolRankItem,
} from '../types/contracts.js';
import { projectNameFromPath, toLocalDayKey } from '../utils/security.js';

export interface CockpitQuery {
  days?: number;
  source?: SourceTool;
  project?: string;
}

export class CockpitService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly getAssetHealth: () =>
      | Promise<CockpitOverviewResponse['assetHealth']>
      | CockpitOverviewResponse['assetHealth'],
  ) {}

  async getOverview(query: CockpitQuery = {}): Promise<CockpitOverviewResponse> {
    const rangeDays = Math.min(365, Math.max(1, Math.round(query.days ?? 90)));
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const fromDayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (rangeDays - 1));
    const fromDayKey = toLocalDayKey(fromDayDate.getTime());
    const toDayKey = toLocalDayKey(todayStart);

    const whereClauses: string[] = ['s.day_key >= ?', 's.day_key <= ?'];
    const params: Array<string | number> = [fromDayKey, toDayKey];

    if (query.source) {
      whereClauses.push('s.source = ?');
      params.push(query.source);
    }
    if (query.project && query.project.trim()) {
      whereClauses.push('s.project_path = ?');
      params.push(query.project.trim());
    }

    const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

    // KPIs
    const kpiRow = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_sessions,
           COALESCE(SUM(s.message_count), 0) AS total_messages,
           COALESCE(SUM(s.step_count), 0) AS total_steps,
           COALESCE(SUM(s.tool_call_count), 0) AS total_tool_calls,
           COALESCE(SUM(s.tool_error_count), 0) AS total_tool_errors,
           COALESCE(SUM(s.tokens_input), 0) AS t_input,
           COALESCE(SUM(s.tokens_cache_read), 0) AS t_cache_read,
           COALESCE(SUM(s.tokens_cache_write), 0) AS t_cache_write,
           COALESCE(SUM(s.tokens_output), 0) AS t_output,
           COALESCE(SUM(s.tokens_reasoning), 0) AS t_reasoning,
           COUNT(DISTINCT CASE WHEN s.project_path != '' THEN s.project_path END) AS active_projects
         FROM sessions s
         ${whereSql}`,
      )
      .get(...params) as {
      total_sessions: number;
      total_messages: number;
      total_steps: number;
      total_tool_calls: number;
      total_tool_errors: number;
      t_input: number;
      t_cache_read: number;
      t_cache_write: number;
      t_output: number;
      t_reasoning: number;
      active_projects: number;
    };

    const starredCount = Number(
      (
        this.db.prepare('SELECT COUNT(*) AS cnt FROM starred_sessions').get() as
          | { cnt: number }
          | undefined
      )?.cnt ?? 0,
    );
    const vaultCount = Number(
      (
        this.db.prepare('SELECT COUNT(*) AS cnt FROM vault_cards').get() as
          | { cnt: number }
          | undefined
      )?.cnt ?? 0,
    );

    // By source (always include all 6 SourceTool entries)
    const sourceRows = this.db
      .prepare(
        `SELECT
           s.source,
           COUNT(*) AS sessions,
           COALESCE(SUM(s.message_count), 0) AS messages,
           COALESCE(SUM(s.tokens_input), 0) AS t_input,
           COALESCE(SUM(s.tokens_cache_read), 0) AS t_cache_read,
           COALESCE(SUM(s.tokens_cache_write), 0) AS t_cache_write,
           COALESCE(SUM(s.tokens_output), 0) AS t_output,
           COALESCE(SUM(s.tokens_reasoning), 0) AS t_reasoning,
           COALESCE(SUM(s.est_tokens_input), 0) AS est_input,
           COALESCE(SUM(s.est_tokens_output), 0) AS est_output,
           MAX(s.updated_at) AS last_active_at
         FROM sessions s
         ${whereSql}
         GROUP BY s.source`,
      )
      .all(...params) as Array<{
      source: SourceTool;
      sessions: number;
      messages: number;
      t_input: number;
      t_cache_read: number;
      t_cache_write: number;
      t_output: number;
      t_reasoning: number;
      est_input: number;
      est_output: number;
      last_active_at: number | null;
    }>;

    const sourceMap = new Map(sourceRows.map((r) => [r.source, r]));
    const bySource: SourceSummaryItem[] = SOURCE_TOOLS.map((src) => {
      const r = sourceMap.get(src);
      return {
        source: src,
        sessions: Number(r?.sessions ?? 0),
        messages: Number(r?.messages ?? 0),
        tokens: computeTokenTotals({
          input: r?.t_input ?? 0,
          cacheRead: r?.t_cache_read ?? 0,
          cacheWrite: r?.t_cache_write ?? 0,
          output: r?.t_output ?? 0,
          reasoning: r?.t_reasoning ?? 0,
        }),
        estimatedTokens: {
          input: Number(r?.est_input ?? 0),
          output: Number(r?.est_output ?? 0),
          total: Number(r?.est_input ?? 0) + Number(r?.est_output ?? 0),
        },
        lastActiveAt: r?.last_active_at ? Number(r.last_active_at) : null,
      };
    });

    // Heatmap (fill every day from today - (rangeDays - 1) to today)
    const heatRows = this.db
      .prepare(
        `SELECT
           s.day_key AS date,
           COUNT(*) AS sessions,
           COALESCE(SUM(s.tokens_input + s.tokens_cache_read + s.tokens_cache_write + s.tokens_output + s.tokens_reasoning), 0) AS tokens,
           COALESCE(SUM(s.tokens_cache_read), 0) AS cache_read,
           COALESCE(SUM(s.message_count), 0) AS messages
         FROM sessions s
         ${whereSql}
         GROUP BY s.day_key`,
      )
      .all(...params) as Array<{
      date: string;
      sessions: number;
      tokens: number;
      cache_read: number;
      messages: number;
    }>;

    const heatMap = new Map(heatRows.map((r) => [r.date, r]));
    const heatmap: HeatmapDay[] = [];
    for (let offset = rangeDays - 1; offset >= 0; offset--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const key = toLocalDayKey(d.getTime());
      const r = heatMap.get(key);
      heatmap.push({
        date: key,
        sessions: Number(r?.sessions ?? 0),
        tokens: Number(r?.tokens ?? 0),
        cacheRead: Number(r?.cache_read ?? 0),
        messages: Number(r?.messages ?? 0),
      });
    }

    // Models
    const modelRows = this.db
      .prepare(
        `SELECT
           mu.provider,
           mu.model,
           COUNT(DISTINCT mu.session_id) AS sessions,
           COALESCE(SUM(mu.calls), 0) AS calls,
           COALESCE(SUM(mu.tokens_input), 0) AS t_input,
           COALESCE(SUM(mu.tokens_cache_read), 0) AS t_cache_read,
           COALESCE(SUM(mu.tokens_cache_write), 0) AS t_cache_write,
           COALESCE(SUM(mu.tokens_output), 0) AS t_output,
           COALESCE(SUM(mu.tokens_reasoning), 0) AS t_reasoning
         FROM session_model_usage mu
         JOIN sessions s ON s.id = mu.session_id
         ${whereSql}
         GROUP BY mu.provider, mu.model`,
      )
      .all(...params) as Array<{
      provider: string;
      model: string;
      sessions: number;
      calls: number;
      t_input: number;
      t_cache_read: number;
      t_cache_write: number;
      t_output: number;
      t_reasoning: number;
    }>;

    const allModels: ModelRankItem[] = modelRows.map((r) => ({
      provider: r.provider,
      model: r.model,
      sessions: Number(r.sessions ?? 0),
      calls: Number(r.calls ?? 0),
      tokens: computeTokenTotals({
        input: r.t_input,
        cacheRead: r.t_cache_read,
        cacheWrite: r.t_cache_write,
        output: r.t_output,
        reasoning: r.t_reasoning,
      }),
    }));

    const topModels = [...allModels]
      .sort((a, b) => b.tokens.total - a.tokens.total || b.sessions - a.sessions)
      .slice(0, 12);

    const topCacheModels = allModels
      .filter((m) => m.tokens.total >= 10000)
      .sort((a, b) => b.tokens.cacheHitRate - a.tokens.cacheHitRate || b.tokens.total - a.tokens.total)
      .slice(0, 8);

    // Projects
    const projRows = this.db
      .prepare(
        `SELECT
           s.project_path,
           MAX(s.project_name) AS project_name,
           COUNT(*) AS sessions,
           COALESCE(SUM(s.message_count), 0) AS messages,
           COALESCE(SUM(s.tokens_input), 0) AS t_input,
           COALESCE(SUM(s.tokens_cache_read), 0) AS t_cache_read,
           COALESCE(SUM(s.tokens_cache_write), 0) AS t_cache_write,
           COALESCE(SUM(s.tokens_output), 0) AS t_output,
           COALESCE(SUM(s.tokens_reasoning), 0) AS t_reasoning,
           MAX(s.updated_at) AS last_active_at,
           GROUP_CONCAT(DISTINCT s.source) AS sources_csv
         FROM sessions s
         ${whereSql} AND s.project_path != ''
         GROUP BY s.project_path
         ORDER BY (COALESCE(SUM(s.tokens_input), 0) + COALESCE(SUM(s.tokens_cache_read), 0) + COALESCE(SUM(s.tokens_cache_write), 0) + COALESCE(SUM(s.tokens_output), 0) + COALESCE(SUM(s.tokens_reasoning), 0)) DESC,
                  COUNT(*) DESC
         LIMIT 12`,
      )
      .all(...params) as Array<{
      project_path: string;
      project_name: string;
      sessions: number;
      messages: number;
      t_input: number;
      t_cache_read: number;
      t_cache_write: number;
      t_output: number;
      t_reasoning: number;
      last_active_at: number;
      sources_csv: string | null;
    }>;

    const topProjects: ProjectRankItem[] = projRows.map((r) => {
      const rawSources = (r.sources_csv ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter((x): x is SourceTool => (SOURCE_TOOLS as readonly string[]).includes(x));
      return {
        projectPath: r.project_path,
        projectName: r.project_name || projectNameFromPath(r.project_path),
        sessions: Number(r.sessions ?? 0),
        messages: Number(r.messages ?? 0),
        tokens: computeTokenTotals({
          input: r.t_input,
          cacheRead: r.t_cache_read,
          cacheWrite: r.t_cache_write,
          output: r.t_output,
          reasoning: r.t_reasoning,
        }),
        lastActiveAt: Number(r.last_active_at ?? 0),
        sources: Array.from(new Set(rawSources)),
      };
    });

    // Tools
    const toolRows = this.db
      .prepare(
        `SELECT
           tu.tool_name,
           COALESCE(SUM(tu.calls), 0) AS calls,
           COALESCE(SUM(tu.errors), 0) AS errors,
           COUNT(DISTINCT tu.session_id) AS sessions
         FROM session_tool_usage tu
         JOIN sessions s ON s.id = tu.session_id
         ${whereSql}
         GROUP BY tu.tool_name
         ORDER BY calls DESC
         LIMIT 15`,
      )
      .all(...params) as Array<{
      tool_name: string;
      calls: number;
      errors: number;
      sessions: number;
    }>;

    const topTools: ToolRankItem[] = toolRows.map((r) => {
      const calls = Number(r.calls ?? 0);
      const errors = Number(r.errors ?? 0);
      return {
        toolName: r.tool_name,
        calls,
        errors,
        errorRate: errors / Math.max(1, calls),
        sessions: Number(r.sessions ?? 0),
      };
    });

    const assetHealth = await this.getAssetHealth();

    return {
      generatedAt: Date.now(),
      rangeDays,
      kpis: {
        totalSessions: Number(kpiRow.total_sessions ?? 0),
        totalMessages: Number(kpiRow.total_messages ?? 0),
        totalSteps: Number(kpiRow.total_steps ?? 0),
        totalToolCalls: Number(kpiRow.total_tool_calls ?? 0),
        totalToolErrors: Number(kpiRow.total_tool_errors ?? 0),
        tokens: computeTokenTotals({
          input: kpiRow.t_input,
          cacheRead: kpiRow.t_cache_read,
          cacheWrite: kpiRow.t_cache_write,
          output: kpiRow.t_output,
          reasoning: kpiRow.t_reasoning,
        }),
        activeProjects: Number(kpiRow.active_projects ?? 0),
        starredSessions: starredCount,
        vaultCards: vaultCount,
      },
      bySource,
      heatmap,
      topModels,
      topCacheModels,
      topProjects,
      topTools,
      assetHealth,
    };
  }
}
