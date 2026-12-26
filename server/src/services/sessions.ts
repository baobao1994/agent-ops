import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { ServerEnvConfig } from '../config/env.js';
import type { AgentOpsPaths } from '../config/paths.js';
import {
  buildFtsMatchQuery,
  FTS_MARK_CLOSE,
  FTS_MARK_OPEN,
  renderSafeSnippetHtml,
} from '../db/fts.js';
import {
  loadAntigravityMetadata,
  parseAntigravityTranscript,
} from '../parsers/antigravity.js';
import { parseClaudeFile } from '../parsers/claude.js';
import { parseCodexFile } from '../parsers/codex.js';
import { parseCursorFile } from '../parsers/cursor.js';
import { parseDoubaoFile } from '../parsers/doubao.js';
import { parseDshFile } from '../parsers/dsh.js';
import { extractShellCommands, extractTouchedFiles } from '../parsers/extractors.js';
import { replayOpencodeSession } from '../parsers/opencode.js';
import { replayPaseoSession } from '../parsers/paseo.js';
import { parseTraeSessionFile } from '../parsers/trae.js';
import { parseWorkBuddyFile } from '../parsers/workbuddy.js';
import {
  computeTokenTotals,
  type GlobalSearchResponse,
  type SessionDetailResponse,
  type SessionExportResponse,
  type SessionFacetsResponse,
  type SessionListItem,
  type SessionListResponse,
  type SessionResumeGuide,
  type SourceTool,
  type StarredSessionItem,
  type SubagentNode,
  type TimelineStep,
} from '../types/contracts.js';
import { AppError, SKILL_NAME_RE } from '../utils/security.js';
import { buildSessionResumeGuide } from './resume.js';

interface SessionDbRow {
  id: string;
  source: SourceTool;
  raw_id: string;
  title: string;
  preview: string;
  project_path: string;
  project_name: string;
  primary_model: string;
  primary_provider: string;
  started_at: number;
  updated_at: number;
  day_key: string;
  message_count: number;
  step_count: number;
  tool_call_count: number;
  tool_error_count: number;
  has_thinking: number;
  has_tool_error: number;
  tokens_input: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
  tokens_output: number;
  tokens_reasoning: number;
  est_tokens_input?: number;
  est_tokens_output?: number;
  cost_usd: number;
  parent_session_id: string | null;
  native_session_id: string | null;
  agent_role: string | null;
  team_preset: string | null;
  source_file: string;
  is_internal: number;
  child_count?: number;
  linked_native_session_id?: string | null;
  starred?: number;
  pinned?: number;
  raw_snippet?: string | null;
  note?: string;
  starred_at?: number;
}

export interface ListSessionsQuery {
  q?: string;
  source?: string;
  model?: string;
  project?: string;
  from?: string;
  to?: string;
  hasThinking?: boolean;
  hasToolError?: boolean;
  starredOnly?: boolean;
  sort?: 'updated_desc' | 'tokens_desc' | 'relevance';
  page?: number;
  pageSize?: number;
}

function mapRowToListItem(row: SessionDbRow): SessionListItem {
  return {
    id: row.id,
    source: row.source,
    rawId: row.raw_id,
    title: row.title,
    preview: row.preview,
    snippetHtml: renderSafeSnippetHtml(row.raw_snippet),
    projectPath: row.project_path,
    projectName: row.project_name,
    primaryModel: row.primary_model,
    primaryProvider: row.primary_provider,
    startedAt: Number(row.started_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    messageCount: Number(row.message_count ?? 0),
    stepCount: Number(row.step_count ?? 0),
    toolCallCount: Number(row.tool_call_count ?? 0),
    toolErrorCount: Number(row.tool_error_count ?? 0),
    hasThinking: row.has_thinking === 1,
    hasToolError: row.has_tool_error === 1,
    tokens: computeTokenTotals({
      input: row.tokens_input,
      cacheRead: row.tokens_cache_read,
      cacheWrite: row.tokens_cache_write,
      output: row.tokens_output,
      reasoning: row.tokens_reasoning,
    }),
    estimatedTokens: {
      input: Number(row.est_tokens_input ?? 0),
      output: Number(row.est_tokens_output ?? 0),
      total: Number(row.est_tokens_input ?? 0) + Number(row.est_tokens_output ?? 0),
    },
    parentSessionId: row.parent_session_id,
    childCount: Number(row.child_count ?? 0),
    nativeSessionId: row.native_session_id,
    linkedNativeSessionId: row.linked_native_session_id ?? null,
    agentRole: row.agent_role,
    starred: Boolean(row.starred),
    pinned: Boolean(row.pinned),
  };
}

function toSafeSkillSlug(raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (ascii && SKILL_NAME_RE.test(ascii)) return ascii;
  return 'session-workflow';
}

export class SessionsService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly paths: AgentOpsPaths,
    private readonly env: ServerEnvConfig,
  ) {}

  listSessions(query: ListSessionsQuery = {}): SessionListResponse {
    const startMs = Date.now();
    const page = Math.max(1, Math.round(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.round(query.pageSize ?? 30)));
    const offset = (page - 1) * pageSize;

    const rawQ = (query.q ?? '').trim();
    const ftsQuery = rawQ ? buildFtsMatchQuery(rawQ) : '';
    const useFts = ftsQuery.length > 0;

    const joins: string[] = [
      'LEFT JOIN starred_sessions st ON st.session_id = s.id',
    ];
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (useFts) {
      joins.unshift('JOIN sessions_fts ON sessions_fts.session_id = s.id');
      where.push('sessions_fts MATCH ?');
      params.push(ftsQuery);
    }

    if (query.source && query.source.trim()) {
      const list = query.source
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      if (list.length > 0) {
        where.push(`s.source IN (${list.map(() => '?').join(', ')})`);
        params.push(...list);
      }
    }

    if (query.model && query.model.trim()) {
      const m = query.model.trim();
      where.push('(s.primary_model = ? OR s.primary_model LIKE ?)');
      params.push(m, `${m}%`);
    }

    if (query.project && query.project.trim()) {
      where.push('s.project_path = ?');
      params.push(query.project.trim());
    }

    if (query.from && query.from.trim()) {
      where.push('s.day_key >= ?');
      params.push(query.from.trim());
    }
    if (query.to && query.to.trim()) {
      where.push('s.day_key <= ?');
      params.push(query.to.trim());
    }

    if (query.hasThinking === true) {
      where.push('s.has_thinking = 1');
    }
    if (query.hasToolError === true) {
      where.push('s.has_tool_error = 1');
    }
    if (query.starredOnly === true) {
      where.push('st.session_id IS NOT NULL');
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const joinSql = joins.join(' ');

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM sessions s ${joinSql} ${whereSql}`)
      .get(...params) as { cnt: number };
    const total = Number(countRow?.cnt ?? 0);

    const sortMode = query.sort ?? (useFts ? 'relevance' : 'updated_desc');
    let orderBySql = 'ORDER BY s.updated_at DESC';
    if (sortMode === 'tokens_desc') {
      orderBySql =
        'ORDER BY (s.tokens_input + s.tokens_cache_read + s.tokens_cache_write + s.tokens_output + s.tokens_reasoning) DESC, s.updated_at DESC';
    } else if (sortMode === 'relevance' && useFts) {
      orderBySql = 'ORDER BY bm25(sessions_fts) ASC, s.updated_at DESC';
    }

    const snippetSelect = useFts
      ? `snippet(sessions_fts, 3, '${FTS_MARK_OPEN}', '${FTS_MARK_CLOSE}', '…', 24) AS raw_snippet`
      : 'NULL AS raw_snippet';

    const rows = this.db
      .prepare(
        `SELECT
           s.*,
           (SELECT COUNT(*) FROM sessions c WHERE c.parent_session_id = s.id) AS child_count,
           CASE
             WHEN s.native_session_id IS NOT NULL AND s.native_session_id != '' THEN
               (SELECT n.id FROM sessions n WHERE n.raw_id = s.native_session_id AND n.source != 'paseo' LIMIT 1)
             ELSE NULL
           END AS linked_native_session_id,
           CASE WHEN st.session_id IS NOT NULL THEN 1 ELSE 0 END AS starred,
           COALESCE(st.pinned, 0) AS pinned,
           ${snippetSelect}
         FROM sessions s
         ${joinSql}
         ${whereSql}
         ${orderBySql}
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset) as unknown as SessionDbRow[];

    return {
      items: rows.map(mapRowToListItem),
      total,
      page,
      pageSize,
      queryTimeMs: Date.now() - startMs,
    };
  }

  getFacets(): SessionFacetsResponse {
    const sources = this.db
      .prepare('SELECT source, COUNT(*) AS count FROM sessions GROUP BY source ORDER BY count DESC')
      .all() as Array<{ source: SourceTool; count: number }>;

    const models = this.db
      .prepare(
        `SELECT primary_model AS model, primary_provider AS provider, COUNT(*) AS count
         FROM sessions
         WHERE primary_model != ''
         GROUP BY primary_model, primary_provider
         ORDER BY count DESC
         LIMIT 50`,
      )
      .all() as Array<{ model: string; provider: string; count: number }>;

    const projects = this.db
      .prepare(
        `SELECT project_path AS projectPath, MAX(project_name) AS projectName, COUNT(*) AS count
         FROM sessions
         WHERE project_path != ''
         GROUP BY project_path
         ORDER BY count DESC
         LIMIT 60`,
      )
      .all() as Array<{ projectPath: string; projectName: string; count: number }>;

    return {
      sources: sources.map((r) => ({ source: r.source, count: Number(r.count) })),
      models: models.map((r) => ({
        model: r.model,
        provider: r.provider,
        count: Number(r.count),
      })),
      projects: projects.map((r) => ({
        projectPath: r.projectPath,
        projectName: r.projectName,
        count: Number(r.count),
      })),
    };
  }

  private getSessionRow(id: string): SessionDbRow | null {
    const row = this.db
      .prepare(
        `SELECT
           s.*,
           (SELECT COUNT(*) FROM sessions c WHERE c.parent_session_id = s.id) AS child_count,
           CASE
             WHEN s.native_session_id IS NOT NULL AND s.native_session_id != '' THEN
               (SELECT n.id FROM sessions n WHERE n.raw_id = s.native_session_id AND n.source != 'paseo' LIMIT 1)
             ELSE NULL
           END AS linked_native_session_id,
           CASE WHEN st.session_id IS NOT NULL THEN 1 ELSE 0 END AS starred,
           COALESCE(st.pinned, 0) AS pinned
         FROM sessions s
         LEFT JOIN starred_sessions st ON st.session_id = s.id
         WHERE s.id = ?`,
      )
      .get(id) as unknown as SessionDbRow | undefined;
    return row ?? null;
  }

  private buildSubagentTree(targetId: string, row: SessionDbRow): SubagentNode | null {
    const hasChildren = Number(row.child_count ?? 0) > 0;
    if (!row.parent_session_id && !hasChildren) return null;

    // Walk up to root with cycle guard
    let rootId = targetId;
    const seenUp = new Set<string>([targetId]);
    let currentParent = row.parent_session_id;
    while (currentParent && !seenUp.has(currentParent)) {
      seenUp.add(currentParent);
      const pRow = this.db
        .prepare('SELECT id, parent_session_id FROM sessions WHERE id = ?')
        .get(currentParent) as { id: string; parent_session_id: string | null } | undefined;
      if (!pRow) break;
      rootId = pRow.id;
      currentParent = pRow.parent_session_id;
    }

    const selectNodeStmt = this.db.prepare(
      `SELECT id, raw_id, title, source, primary_provider, primary_model, agent_role, updated_at
       FROM sessions WHERE id = ?`,
    );
    const selectChildrenStmt = this.db.prepare(
      `SELECT id, raw_id, title, source, primary_provider, primary_model, agent_role, updated_at
       FROM sessions WHERE parent_session_id = ? ORDER BY updated_at ASC`,
    );

    const visited = new Set<string>();
    const buildNode = (nodeId: string, depth: number): SubagentNode | null => {
      if (visited.has(nodeId) || depth > 8) return null;
      visited.add(nodeId);
      const nRow = selectNodeStmt.get(nodeId) as
        | {
            id: string;
            raw_id: string;
            title: string;
            source: SourceTool;
            primary_provider: string;
            primary_model: string;
            agent_role: string | null;
            updated_at: number;
          }
        | undefined;
      if (!nRow) return null;

      const childRows = selectChildrenStmt.all(nodeId) as Array<{ id: string }>;
      const children: SubagentNode[] = [];
      for (const ch of childRows) {
        const childNode = buildNode(ch.id, depth + 1);
        if (childNode) children.push(childNode);
      }

      return {
        sessionId: nRow.id,
        rawId: nRow.raw_id,
        title: nRow.title,
        source: nRow.source,
        provider: nRow.primary_provider,
        model: nRow.primary_model,
        role: nRow.agent_role,
        status: null,
        updatedAt: Number(nRow.updated_at ?? 0),
        isCurrent: nRow.id === targetId,
        children,
      };
    };

    return buildNode(rootId, 0);
  }

  getSessionDetail(id: string): SessionDetailResponse {
    const startMs = Date.now();
    const row = this.getSessionRow(id);
    if (!row) {
      throw new AppError(404, 'NOT_FOUND', `Session "${id}" not found.`);
    }

    let steps: TimelineStep[] = [];
    let truncatedSteps = 0;
    let loadedFrom: SessionDetailResponse['replayMeta']['loadedFrom'] = 'file';

    if (row.source === 'paseo') {
      loadedFrom = 'paseo_db';
      steps = replayPaseoSession(this.paths.paseoDbPath, row.raw_id).steps;
    } else if (row.source === 'opencode') {
      loadedFrom = 'opencode_db';
      steps = replayOpencodeSession(this.paths.opencodeDbPath, row.raw_id);
    } else if (row.source_file && fs.existsSync(row.source_file)) {
      loadedFrom = 'file';
      if (row.source === 'dsh') {
        const res = parseDshFile(row.source_file, {
          maxZstdFileBytes: this.env.maxZstdFileBytes,
          maxBodyFtsChars: this.env.maxBodyFtsChars,
          includeSteps: true,
        });
        steps = res.steps;
        truncatedSteps = res.truncatedSteps;
      } else if (row.source === 'antigravity') {
        const meta = loadAntigravityMetadata(this.paths.antigravityMetadataFiles);
        const res = parseAntigravityTranscript(row.source_file, row.raw_id, meta.get(row.raw_id), {
          maxBodyFtsChars: this.env.maxBodyFtsChars,
          includeSteps: true,
        });
        steps = res.steps;
        truncatedSteps = res.truncatedSteps;
      } else if (row.source === 'claude') {
        steps = parseClaudeFile(row.source_file, {
          maxBodyFtsChars: this.env.maxBodyFtsChars,
          includeSteps: true,
        }).steps;
      } else if (row.source === 'codex') {
        steps = parseCodexFile(row.source_file, {
          maxBodyFtsChars: this.env.maxBodyFtsChars,
          includeSteps: true,
        }).steps;
      } else if (row.source === 'workbuddy') {
        steps = parseWorkBuddyFile(row.source_file, {
          maxBodyFtsChars: this.env.maxBodyFtsChars,
          includeSteps: true,
        }).steps;
      } else if (row.source === 'trae') {
        try {
          steps = parseTraeSessionFile(row.source_file, row.raw_id, {
            maxBodyFtsChars: this.env.maxBodyFtsChars,
            includeSteps: true,
          }).steps;
        } catch {
          steps = [];
        }
      } else if (row.source === 'doubao') {
        steps = parseDoubaoFile(row.source_file, {
          maxBodyFtsChars: this.env.maxBodyFtsChars,
          includeSteps: true,
        }).steps;
      } else if (row.source === 'cursor') {
        steps = parseCursorFile(row.source_file, {
          maxBodyFtsChars: this.env.maxBodyFtsChars,
          includeSteps: true,
        }).steps;
      }
    }

    const touchedFiles = extractTouchedFiles(steps);
    const shellCommands = extractShellCommands(steps);
    const subagentTree = this.buildSubagentTree(id, row);

    let linkedNativeSummary: SessionDetailResponse['linkedNativeSummary'] = null;
    if (row.linked_native_session_id) {
      const nativeRow = this.db
        .prepare(
          `SELECT id, source, tokens_input, tokens_cache_read, tokens_cache_write, tokens_output, tokens_reasoning
           FROM sessions WHERE id = ?`,
        )
        .get(row.linked_native_session_id) as
        | {
            id: string;
            source: SourceTool;
            tokens_input: number;
            tokens_cache_read: number;
            tokens_cache_write: number;
            tokens_output: number;
            tokens_reasoning: number;
          }
        | undefined;
      if (nativeRow) {
        linkedNativeSummary = {
          sessionId: nativeRow.id,
          source: nativeRow.source,
          tokens: computeTokenTotals({
            input: nativeRow.tokens_input,
            cacheRead: nativeRow.tokens_cache_read,
            cacheWrite: nativeRow.tokens_cache_write,
            output: nativeRow.tokens_output,
            reasoning: nativeRow.tokens_reasoning,
          }),
        };
      }
    }

    const sessionItem = mapRowToListItem(row);
    const resume = buildSessionResumeGuide({
      db: this.db,
      paths: this.paths,
      session: sessionItem,
      sourceFile: row.source_file,
      steps,
      touchedFiles,
      shellCommands,
      linkedNativeSummary,
    });

    return {
      session: sessionItem,
      steps,
      touchedFiles,
      shellCommands,
      subagentTree,
      linkedNativeSummary,
      resume,
      replayMeta: {
        loadedFrom,
        loadTimeMs: Date.now() - startMs,
        totalSteps: steps.length,
        truncatedSteps,
      },
    };
  }

  getSessionResume(id: string): { resume: SessionResumeGuide } {
    const detail = this.getSessionDetail(id);
    return { resume: detail.resume };
  }

  exportSession(
    id: string,
    body: { format: 'markdown' | 'skill_draft'; includeThinking?: boolean; includeToolOutput?: boolean },
  ): SessionExportResponse {
    const detail = this.getSessionDetail(id);
    const s = detail.session;
    const format = body.format;
    const includeThinking = body.includeThinking ?? false;
    const includeToolOutput = body.includeToolOutput ?? false;

    if (format === 'skill_draft') {
      const suggestedSkillName = toSafeSkillSlug(s.title || s.rawId);
      const userGoals = detail.steps
        .filter((st) => st.kind === 'user' && st.text)
        .slice(0, 5)
        .map((st, idx) => `${idx + 1}. ${st.text!.replace(/\s+/g, ' ').trim().slice(0, 240)}`);
      const topCmds = detail.shellCommands
        .filter((c) => !c.isError)
        .slice(0, 12)
        .map((c) => `\`\`\`bash\n${c.command}\n\`\`\``);
      const topFiles = detail.touchedFiles
        .slice(0, 15)
        .map((f) => `- \`${f.path}\` (${f.operations.join(', ')})`);

      const desc = (s.preview || s.title || 'Extracted workflow').replace(/"/g, "'").slice(0, 140);
      const content = [
        '---',
        `name: ${suggestedSkillName}`,
        `description: "${desc}"`,
        '---',
        '',
        `# ${s.title}`,
        '',
        `> Extracted from \`${s.source}\` session \`${s.rawId}\` (${s.projectName || s.projectPath || 'unknown project'}).`,
        '',
        '## Trigger & Goal',
        ...(userGoals.length > 0 ? userGoals : ['- Describe when to invoke this skill.']),
        '',
        '## Workflow Steps',
        ...(topFiles.length > 0 ? ['### Key Files', ...topFiles, ''] : []),
        ...(topCmds.length > 0 ? ['### Verified Commands', ...topCmds, ''] : []),
        '## Notes',
        '- Review generated commands and paths for project-specific values before syncing to skill roots.',
        '',
      ].join('\n');

      return {
        filename: `${suggestedSkillName}-SKILL.md`,
        format: 'skill_draft',
        content,
        suggestedSkillName,
      };
    }

    const lines: string[] = [
      `# ${s.title}`,
      '',
      `- **Source**: \`${s.source}\``,
      `- **Session ID**: \`${s.rawId}\``,
      `- **Project**: \`${s.projectPath || s.projectName || '-'}\``,
      `- **Model**: \`${s.primaryProvider}/${s.primaryModel}\``,
      `- **Tokens**: ${s.tokens.total} (input ${s.tokens.input}, cacheRead ${s.tokens.cacheRead}, output ${s.tokens.output})`,
      `- **Updated**: ${new Date(s.updatedAt).toISOString()}`,
      '',
    ];

    if (detail.touchedFiles.length > 0) {
      lines.push('## Touched Files', '');
      for (const f of detail.touchedFiles.slice(0, 50)) {
        lines.push(`- \`${f.path}\` (${f.operations.join(', ')}, x${f.count})`);
      }
      lines.push('');
    }

    lines.push('## Timeline', '');
    for (const step of detail.steps) {
      if (step.kind === 'thinking' && !includeThinking) continue;
      const label = step.kind.toUpperCase();
      lines.push(`### #${step.index} ${label}${step.model ? ` (${step.model})` : ''}`);
      if (includeThinking && step.thinking) {
        lines.push('', '<details><summary>Thinking</summary>', '', step.thinking, '', '</details>');
      }
      if (step.text) {
        lines.push('', step.text);
      }
      if (step.toolCalls && step.toolCalls.length > 0) {
        for (const tc of step.toolCalls) {
          lines.push('', `- Tool: \`${tc.name}\` [${tc.status}]`);
          if (tc.exitCode !== undefined && tc.exitCode !== null) {
            lines.push(`  - Exit Code: ${tc.exitCode}`);
          }
          if (includeToolOutput && tc.output) {
            lines.push('', '```text', tc.output.slice(0, 4000), '```');
          }
        }
      }
      lines.push('');
    }

    return {
      filename: `${toSafeSkillSlug(s.rawId || s.title)}.md`,
      format: 'markdown',
      content: lines.join('\n'),
    };
  }

  setStarred(
    id: string,
    body: { starred: boolean; pinned?: boolean; note?: string },
  ): { starred: boolean; pinned: boolean; note: string } {
    const exists = this.db.prepare('SELECT id FROM sessions WHERE id = ?').get(id) as
      | { id: string }
      | undefined;
    if (!exists) {
      throw new AppError(404, 'NOT_FOUND', `Session "${id}" not found.`);
    }

    if (!body.starred) {
      this.db.prepare('DELETE FROM starred_sessions WHERE session_id = ?').run(id);
      return { starred: false, pinned: false, note: '' };
    }

    const prev = this.db
      .prepare('SELECT pinned, note FROM starred_sessions WHERE session_id = ?')
      .get(id) as { pinned: number; note: string } | undefined;

    const pinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : (prev?.pinned ?? 0);
    const note = body.note !== undefined ? body.note : (prev?.note ?? '');
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO starred_sessions (session_id, pinned, note, starred_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           pinned = excluded.pinned,
           note = excluded.note`,
      )
      .run(id, pinned, note, now);

    return { starred: true, pinned: pinned === 1, note };
  }

  listStarredSessions(): StarredSessionItem[] {
    const rows = this.db
      .prepare(
        `SELECT
           s.*,
           (SELECT COUNT(*) FROM sessions c WHERE c.parent_session_id = s.id) AS child_count,
           CASE
             WHEN s.native_session_id IS NOT NULL AND s.native_session_id != '' THEN
               (SELECT n.id FROM sessions n WHERE n.raw_id = s.native_session_id AND n.source != 'paseo' LIMIT 1)
             ELSE NULL
           END AS linked_native_session_id,
           1 AS starred,
           st.pinned AS pinned,
           st.note AS note,
           st.starred_at AS starred_at
         FROM starred_sessions st
         JOIN sessions s ON s.id = st.session_id
         ORDER BY st.pinned DESC, st.starred_at DESC`,
      )
      .all() as unknown as SessionDbRow[];

    return rows.map((r) => ({
      ...mapRowToListItem(r),
      note: r.note ?? '',
      starredAt: Number(r.starred_at ?? 0),
    }));
  }

  searchTopForGlobal(query: string, limit = 8): GlobalSearchResponse['sessions'] {
    const ftsQuery = buildFtsMatchQuery(query);
    if (!ftsQuery) return [];
    const rows = this.db
      .prepare(
        `SELECT
           s.id,
           s.source,
           s.title,
           s.project_name,
           s.updated_at,
           snippet(sessions_fts, 3, '${FTS_MARK_OPEN}', '${FTS_MARK_CLOSE}', '…', 20) AS raw_snippet
         FROM sessions_fts
         JOIN sessions s ON s.id = sessions_fts.session_id
         WHERE sessions_fts MATCH ?
         ORDER BY bm25(sessions_fts) ASC, s.updated_at DESC
         LIMIT ?`,
      )
      .all(ftsQuery, limit) as Array<{
      id: string;
      source: SourceTool;
      title: string;
      project_name: string;
      updated_at: number;
      raw_snippet: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      source: r.source,
      title: r.title,
      projectName: r.project_name,
      snippetHtml: renderSafeSnippetHtml(r.raw_snippet),
      updatedAt: Number(r.updated_at ?? 0),
    }));
  }
}
