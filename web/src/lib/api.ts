import { useEffect, useState } from 'react';
import type {
  ApiErrorBody,
  BackupRecord,
  BackupRollbackResponse,
  CockpitOverviewResponse,
  DiffResponse,
  GlobalSearchResponse,
  HealthResponse,
  IndexStatus,
  McpOverviewResponse,
  RuleContentResponse,
  RulesOverviewResponse,
  SessionDetailResponse,
  SessionExportResponse,
  SessionFacetsResponse,
  SessionListItem,
  SessionListResponse,
  SessionResumeGuide,
  SkillDetailResponse,
  SkillMatrixResponse,
  SkillRootId,
  SkillSyncResponse,
  SourceTool,
  VaultCard,
} from '../types/contracts';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const errBody = parsed as Partial<ApiErrorBody> | null;
    const code = errBody?.error?.code ?? `HTTP_${res.status}`;
    const msg = errBody?.error?.message ?? (text || res.statusText || '请求失败');
    throw new ApiClientError(res.status, code, msg, errBody?.error?.details);
  }
  return parsed as T;
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

export const api = {
  // Health & Index
  getHealth: (opts?: RequestOptions) =>
    requestJson<HealthResponse>('/api/health', { signal: opts?.signal }),
  getIndexStatus: (opts?: RequestOptions) =>
    requestJson<IndexStatus>('/api/index/status', { signal: opts?.signal }),
  triggerIndexSync: (body?: { full?: boolean; sources?: SourceTool[] }) =>
    requestJson<{ jobId: string; status: IndexStatus }>('/api/index/sync', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),

  // Cockpit
  getCockpitOverview: (
    params?: { days?: number; source?: string; project?: string },
    opts?: RequestOptions
  ) =>
    requestJson<CockpitOverviewResponse>(
      `/api/cockpit/overview${buildQuery({
        days: params?.days ?? 90,
        source: params?.source,
        project: params?.project,
      })}`,
      { signal: opts?.signal }
    ),

  // Sessions Archaeology
  getSessions: (
    params: {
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
    },
    opts?: RequestOptions
  ) =>
    requestJson<SessionListResponse>(
      `/api/sessions${buildQuery({
        q: params.q,
        source: params.source,
        model: params.model,
        project: params.project,
        from: params.from,
        to: params.to,
        hasThinking: params.hasThinking ? 'true' : undefined,
        hasToolError: params.hasToolError ? 'true' : undefined,
        starredOnly: params.starredOnly ? 'true' : undefined,
        sort: params.sort,
        page: params.page ?? 1,
        pageSize: params.pageSize ?? 30,
      })}`,
      { signal: opts?.signal }
    ),

  getSessionFacets: (opts?: RequestOptions) =>
    requestJson<SessionFacetsResponse>('/api/sessions/facets', { signal: opts?.signal }),

  getSessionDetail: (id: string, opts?: RequestOptions) =>
    requestJson<SessionDetailResponse>(`/api/sessions/${encodeURIComponent(id)}`, {
      signal: opts?.signal,
    }),

  getSessionResume: (id: string, opts?: RequestOptions) =>
    requestJson<SessionResumeGuide>(`/api/sessions/${encodeURIComponent(id)}/resume`, {
      signal: opts?.signal,
    }),

  exportSession: (
    id: string,
    body: { format: 'markdown' | 'skill_draft'; includeThinking?: boolean; includeToolOutput?: boolean }
  ) =>
    requestJson<SessionExportResponse>(`/api/sessions/${encodeURIComponent(id)}/export`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  starSession: (id: string, body: { starred: boolean; pinned?: boolean; note?: string }) =>
    requestJson<{ ok?: boolean; starred?: boolean }>(`/api/sessions/${encodeURIComponent(id)}/star`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Skills Matrix
  getSkillsMatrix: (opts?: RequestOptions) =>
    requestJson<SkillMatrixResponse>('/api/skills/matrix', { signal: opts?.signal }),

  getSkillDetail: (name: string, opts?: RequestOptions) =>
    requestJson<SkillDetailResponse>(`/api/skills/${encodeURIComponent(name)}`, {
      signal: opts?.signal,
    }),

  getSkillDiff: (
    name: string,
    left: SkillRootId,
    right: SkillRootId,
    file = 'SKILL.md',
    opts?: RequestOptions
  ) =>
    requestJson<DiffResponse>(
      `/api/skills/${encodeURIComponent(name)}/diff${buildQuery({ left, right, file })}`,
      { signal: opts?.signal }
    ),

  syncSkill: (
    name: string,
    body: { sourceRoot: SkillRootId; targetRoots: SkillRootId[]; mode: 'copy' | 'symlink' }
  ) =>
    requestJson<SkillSyncResponse>(`/api/skills/${encodeURIComponent(name)}/sync`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  saveSkillFile: (
    name: string,
    body: { root: SkillRootId; filePath: string; content: string }
  ) =>
    requestJson<{ ok?: boolean; backupId?: string | null }>(
      `/api/skills/${encodeURIComponent(name)}/file`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      }
    ),

  createSkill: (body: {
    name: string;
    description: string;
    body: string;
    targetRoots: SkillRootId[];
    mode: 'copy' | 'symlink';
    canonicalRoot?: SkillRootId;
  }) =>
    requestJson<{ ok?: boolean; name?: string }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteSkillRoot: (name: string, root: SkillRootId) =>
    requestJson<{ ok?: boolean; backupId?: string | null }>(
      `/api/skills/${encodeURIComponent(name)}${buildQuery({ root })}`,
      { method: 'DELETE' }
    ),

  getBackups: (params?: { skill?: string; limit?: number }, opts?: RequestOptions) =>
    requestJson<{ items?: BackupRecord[]; backups?: BackupRecord[] } | BackupRecord[]>(
      `/api/backups${buildQuery({ skill: params?.skill, limit: params?.limit ?? 50 })}`,
      { signal: opts?.signal }
    ),

  rollbackBackup: (backupId: string) =>
    requestJson<BackupRollbackResponse>(
      `/api/backups/${encodeURIComponent(backupId)}/rollback`,
      { method: 'POST' }
    ),

  // MCP & Rules
  getMcpOverview: (opts?: RequestOptions) =>
    requestJson<McpOverviewResponse>('/api/mcp/overview', { signal: opts?.signal }),
  getRulesOverview: (opts?: RequestOptions) =>
    requestJson<RulesOverviewResponse>('/api/rules', { signal: opts?.signal }),
  getRuleContent: (id: string, opts?: RequestOptions) =>
    requestJson<RuleContentResponse>(`/api/rules/content${buildQuery({ id })}`, {
      signal: opts?.signal,
    }),
  getRulesDiff: (leftId: string, rightId: string, opts?: RequestOptions) =>
    requestJson<DiffResponse>(`/api/rules/diff${buildQuery({ leftId, rightId })}`, {
      signal: opts?.signal,
    }),

  // Vault & Global Search
  getVaultCards: (params?: { q?: string; tag?: string }, opts?: RequestOptions) =>
    requestJson<{ items?: VaultCard[]; cards?: VaultCard[] } | VaultCard[]>(
      `/api/vault/cards${buildQuery({ q: params?.q, tag: params?.tag })}`,
      { signal: opts?.signal }
    ),

  createVaultCard: (body: {
    title: string;
    tags: string[];
    sourceSessionId?: string | null;
    markdown: string;
    commands?: string[];
    files?: string[];
  }) =>
    requestJson<VaultCard | { card: VaultCard }>('/api/vault/cards', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateVaultCard: (
    id: string,
    body: {
      title: string;
      tags: string[];
      sourceSessionId?: string | null;
      markdown: string;
      commands?: string[];
      files?: string[];
    }
  ) =>
    requestJson<VaultCard | { card: VaultCard }>(`/api/vault/cards/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteVaultCard: (id: string) =>
    requestJson<{ ok?: boolean }>(`/api/vault/cards/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  exportVaultCard: (id: string) =>
    requestJson<{ filename: string; content: string }>(
      `/api/vault/cards/${encodeURIComponent(id)}/export`
    ),

  getStarredSessions: (opts?: RequestOptions) =>
    requestJson<{ items?: SessionListItem[]; sessions?: SessionListItem[] } | SessionListItem[]>(
      '/api/vault/starred',
      { signal: opts?.signal }
    ),

  globalSearch: (q: string, opts?: RequestOptions) =>
    requestJson<GlobalSearchResponse>(`/api/search/global${buildQuery({ q })}`, {
      signal: opts?.signal,
    }),
};

export interface IndexStreamState {
  status: IndexStatus | null;
  connected: boolean;
  activeSource: SourceTool | null;
  activeProcessed: number;
  activeTotal: number;
  completedTick: number;
}

/**
 * 订阅 /api/index/stream SSE 实时进度流
 */
export function useIndexStream(): IndexStreamState {
  const [state, setState] = useState<IndexStreamState>({
    status: null,
    connected: false,
    activeSource: null,
    activeProcessed: 0,
    activeTotal: 0,
    completedTick: 0,
  });

  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;

    // 首次快照兜底
    api
      .getIndexStatus()
      .then((s) => {
        if (!closed) {
          setState((prev) => ({ ...prev, status: s }));
        }
      })
      .catch(() => {
        // 交由 SSE 重连
      });

    const connect = () => {
      if (closed) return;
      es = new EventSource('/api/index/stream');

      es.onopen = () => {
        if (!closed) setState((prev) => ({ ...prev, connected: true }));
      };

      const applyPayload = (raw: string, isComplete = false, isErrorEvent = false) => {
        try {
          const data = JSON.parse(raw) as Partial<IndexStatus> & {
            source?: SourceTool;
            processed?: number;
            total?: number;
            error?: string;
            message?: string;
          };
          setState((prev) => {
            const mergedSources =
              data.sources ?? prev.status?.sources ?? ({} as Record<SourceTool, never>);
            const nextState = isErrorEvent
              ? 'error'
              : (data.state ?? prev.status?.state ?? 'idle');
            const errMsg =
              data.lastError ??
              data.error ??
              data.message ??
              (isErrorEvent ? '索引同步异常' : prev.status?.lastError ?? null);

            const nextStatus: IndexStatus = {
              state: nextState,
              jobId: data.jobId !== undefined ? data.jobId : (prev.status?.jobId ?? null),
              trigger: data.trigger !== undefined ? data.trigger : (prev.status?.trigger ?? null),
              startedAt:
                data.startedAt !== undefined ? data.startedAt : (prev.status?.startedAt ?? null),
              finishedAt:
                data.finishedAt !== undefined ? data.finishedAt : (prev.status?.finishedAt ?? null),
              durationMs:
                data.durationMs !== undefined ? data.durationMs : (prev.status?.durationMs ?? null),
              totalSessions: data.totalSessions ?? prev.status?.totalSessions ?? 0,
              sources: mergedSources,
              lastError: isComplete ? null : errMsg,
            };

            // 优先取顶层展开的 source/processed/total，兜底从 sources 中找 running 项
            const runningEntry = Object.values(mergedSources).find(
              (s) => s && s.state === 'running'
            );
            const resolvedSource =
              data.source ??
              runningEntry?.source ??
              (nextStatus.state === 'running' ? prev.activeSource : null);
            const resolvedProcessed =
              typeof data.processed === 'number'
                ? data.processed
                : runningEntry
                  ? runningEntry.processed
                  : nextStatus.state === 'running'
                    ? prev.activeProcessed
                    : 0;
            const resolvedTotal =
              typeof data.total === 'number'
                ? data.total
                : runningEntry
                  ? runningEntry.total
                  : nextStatus.state === 'running'
                    ? prev.activeTotal
                    : 0;

            return {
              status: nextStatus,
              connected: true,
              activeSource: resolvedSource,
              activeProcessed: resolvedProcessed,
              activeTotal: resolvedTotal,
              completedTick: isComplete ? prev.completedTick + 1 : prev.completedTick,
            };
          });
        } catch {
          // ignore malformed SSE chunk
        }
      };

      es.addEventListener('snapshot', (e) => applyPayload((e as MessageEvent).data));
      es.addEventListener('progress', (e) => applyPayload((e as MessageEvent).data));
      es.addEventListener('source_done', (e) => applyPayload((e as MessageEvent).data));
      es.addEventListener('complete', (e) => applyPayload((e as MessageEvent).data, true));
      es.addEventListener('error', (e) => {
        const me = e as MessageEvent;
        if (typeof me.data === 'string' && me.data) {
          applyPayload(me.data, false, true);
        }
      });

      es.onerror = () => {
        if (closed) return;
        setState((prev) => ({ ...prev, connected: false }));
        es?.close();
        reconnectTimer = window.setTimeout(connect, 3500);
      };
    };

    connect();

    return () => {
      closed = true;
      es?.close();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    };
  }, []);

  return state;
}
