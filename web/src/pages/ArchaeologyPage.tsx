import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  History,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react';
import type {
  ArchaeologyFilterPreset,
  SessionFacetsResponse,
  SessionListItem,
  SessionListResponse,
  SourceTool,
} from '../types/contracts';
import { api, isAbortError } from '../lib/api';
import {
  cleanSessionTitle,
  formatDayHeading,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatTokens,
  shortenPath,
} from '../lib/format';
import { ALL_SOURCES, SOURCE_META } from '../lib/theme';
import { HighlightSnippet } from '../components/common/HighlightSnippet';
import {
  EmptyState,
  SkeletonBlock,
  SourceBadge,
  TelemetryEyebrow,
  useToast,
} from '../components/common/Primitives';
import { SessionReplayDrawer } from '../components/archaeology/SessionReplayDrawer';

interface ArchaeologyPageProps {
  preset: ArchaeologyFilterPreset | null;
  onConsumePreset: () => void;
  completedTick: number;
  onStarChanged?: () => void;
}

type SortMode = 'updated_desc' | 'tokens_desc' | 'relevance';

function normalizeFacetModels(facets: SessionFacetsResponse | null): Array<{ value: string; label: string }> {
  if (!facets?.models) return [];
  const seen = new Set<string>();
  const out: Array<{ value: string; label: string }> = [];
  for (const item of facets.models) {
    const val = typeof item === 'string' ? item : item.model;
    if (!val || seen.has(val)) continue;
    seen.add(val);
    const label = typeof item === 'string' ? item : item.count != null ? `${item.model} (${item.count})` : item.model;
    out.push({ value: val, label });
  }
  return out;
}

function normalizeFacetProjects(facets: SessionFacetsResponse | null): Array<{ value: string; label: string }> {
  if (!facets?.projects) return [];
  const seen = new Set<string>();
  const out: Array<{ value: string; label: string }> = [];
  for (const item of facets.projects) {
    const val = typeof item === 'string' ? item : item.projectPath;
    if (!val || seen.has(val)) continue;
    seen.add(val);
    const name = typeof item === 'string' ? shortenPath(item, 2) : item.projectName || shortenPath(item.projectPath, 2);
    const label = typeof item === 'string' ? name : item.count != null ? `${name} (${item.count})` : name;
    out.push({ value: val, label });
  }
  return out;
}

export const ArchaeologyPage: React.FC<ArchaeologyPageProps> = ({
  preset,
  onConsumePreset,
  completedTick,
  onStarChanged,
}) => {
  const toast = useToast();
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [selectedSources, setSelectedSources] = useState<SourceTool[]>([]);
  const [model, setModel] = useState('');
  const [project, setProject] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [hasThinking, setHasThinking] = useState(false);
  const [hasToolError, setHasToolError] = useState(false);
  const [starredOnly, setStarredOnly] = useState(false);
  const [sort, setSort] = useState<SortMode>('updated_desc');
  const [page, setPage] = useState(1);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const [facets, setFacets] = useState<SessionFacetsResponse | null>(null);
  const [data, setData] = useState<SessionListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);

  const pageSize = 25;

  // 应用跨视图跳转 preset
  useEffect(() => {
    if (!preset) return;
    if (preset.q !== undefined) {
      setSearchInput(preset.q);
      setQuery(preset.q);
    }
    if (preset.sources !== undefined) setSelectedSources(preset.sources);
    if (preset.model !== undefined) setModel(preset.model);
    if (preset.project !== undefined) setProject(preset.project);
    if (preset.from !== undefined) setFromDate(preset.from);
    if (preset.to !== undefined) setToDate(preset.to);
    if (preset.hasThinking !== undefined) setHasThinking(preset.hasThinking);
    if (preset.hasToolError !== undefined) setHasToolError(preset.hasToolError);
    if (preset.starredOnly !== undefined) setStarredOnly(preset.starredOnly);
    if (preset.openSessionId) setOpenSessionId(preset.openSessionId);
    setPage(1);
    onConsumePreset();
  }, [preset, onConsumePreset]);

  // 加载下拉筛选项
  useEffect(() => {
    api
      .getSessionFacets()
      .then(setFacets)
      .catch(() => {
        // 非关键
      });
  }, [completedTick]);

  // 输入防抖 220ms
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery((prev) => {
        if (prev !== searchInput.trim()) {
          setPage(1);
          return searchInput.trim();
        }
        return prev;
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadSessions = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = ++reqSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const res = await api.getSessions(
        {
          q: query || undefined,
          source: selectedSources.length > 0 ? selectedSources.join(',') : undefined,
          model: model || undefined,
          project: project || undefined,
          from: fromDate || undefined,
          to: toDate || undefined,
          hasThinking: hasThinking || undefined,
          hasToolError: hasToolError || undefined,
          starredOnly: starredOnly || undefined,
          sort,
          page,
          pageSize,
        },
        { signal: ac.signal }
      );
      if (seq !== reqSeqRef.current) return;
      setData(res);
    } catch (err) {
      if (isAbortError(err) || seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : '会话检索失败');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [query, selectedSources, model, project, fromDate, toDate, hasThinking, hasToolError, starredOnly, sort, page]);

  useEffect(() => {
    void loadSessions();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadSessions, completedTick]);

  const toggleSource = (src: SourceTool) => {
    setPage(1);
    setSelectedSources((prev) => (prev.includes(src) ? prev.filter((s) => s !== src) : [...prev, src]));
  };

  const resetFilters = () => {
    setSearchInput('');
    setQuery('');
    setSelectedSources([]);
    setModel('');
    setProject('');
    setFromDate('');
    setToDate('');
    setHasThinking(false);
    setHasToolError(false);
    setStarredOnly(false);
    setSort('updated_desc');
    setPage(1);
  };

  const handleToggleStar = async (e: React.MouseEvent, item: SessionListItem) => {
    e.stopPropagation();
    const next = !item.starred;
    setData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((it) => (it.id === item.id ? { ...it, starred: next } : it)),
          }
        : prev
    );
    try {
      await api.starSession(item.id, { starred: next });
      onStarChanged?.();
      toast.push(next ? '已收藏会话' : '已取消收藏', 'good');
    } catch (err) {
      setData((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) => (it.id === item.id ? { ...it, starred: !next } : it)),
            }
          : prev
      );
      toast.push(err instanceof Error ? err.message : '操作失败', 'bad');
    }
  };

  const handleDrawerStarChanged = (id: string, starred: boolean) => {
    setData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((it) => (it.id === id ? { ...it, starred } : it)),
          }
        : prev
    );
    onStarChanged?.();
  };

  // 按天编年史分组
  const dayGroups = useMemo(() => {
    const groups: Array<{ key: string; label: string; items: SessionListItem[] }> = [];
    const byKey = new Map<string, { key: string; label: string; items: SessionListItem[] }>();
    for (const item of data?.items ?? []) {
      const { key, label } = formatDayHeading(item.updatedAt || item.startedAt);
      let g = byKey.get(key);
      if (!g) {
        g = { key, label, items: [] };
        byKey.set(key, g);
        groups.push(g);
      }
      g.items.push(item);
    }
    return groups;
  }, [data]);

  const modelOptions = useMemo(() => normalizeFacetModels(facets), [facets]);
  const projectOptions = useMemo(() => normalizeFacetProjects(facets), [facets]);
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const secondaryFilterCount =
    (model ? 1 : 0) +
    (project ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0) +
    (hasThinking ? 1 : 0) +
    (hasToolError ? 1 : 0) +
    (starredOnly ? 1 : 0);

  const hasAnyFilter =
    Boolean(query) ||
    selectedSources.length > 0 ||
    secondaryFilterCount > 0;

  return (
    <div className="max-w-[1440px] mx-auto px-3 sm:px-4 lg:px-6 py-4 sm:py-5 space-y-4 pb-12">
      {/* ─── 顶部 Spotlight 检索与筛选台 ─── */}
      <section className="tower-card p-3 sm:p-4 space-y-3 animate-reveal min-w-0 overflow-hidden">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setQuery(searchInput.trim());
          }}
          className="w-full flex items-center gap-2.5 px-3 sm:px-3.5 h-11 rounded-lg border focus-within:border-[var(--signal)] transition-colors"
          style={{
            backgroundColor: 'var(--bg-inset)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--signal)' }} />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="全文检索全部工具历史会话、报错堆栈、Shell 命令或文件路径…"
            className="flex-1 min-w-0 bg-transparent border-0 outline-none text-sm"
            style={{ color: 'var(--text-primary)' }}
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                setQuery('');
                setPage(1);
              }}
              className="p-1 rounded hover:bg-[var(--bg-elevated)] shrink-0"
              style={{ color: 'var(--text-muted)' }}
              aria-label="清空搜索"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <span className="font-telemetry text-[10px] shrink-0 hidden sm:inline" style={{ color: 'var(--text-muted)' }}>
            {data ? `${formatNumber(data.total)} 条 · ${data.queryTimeMs}ms` : 'FTS5'}
          </span>
        </form>

        {/* 工具筛选胶囊（移动端单行横滑）+ 筛选开关/排序 */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 min-w-0">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar whitespace-nowrap pb-0.5 md:flex-wrap md:overflow-visible min-w-0">
            {ALL_SOURCES.map((src) => {
              const meta = SOURCE_META[src];
              const active = selectedSources.includes(src);
              return (
                <button
                  key={src}
                  type="button"
                  onClick={() => toggleSource(src)}
                  className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-telemetry text-[10.5px] transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-inset)',
                    borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: meta.cssVar }} />
                  {meta.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between md:justify-end gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMobileFiltersOpen((v) => !v)}
                aria-expanded={mobileFiltersOpen}
                className="md:hidden inline-flex items-center gap-1.5 h-7 px-2.5 rounded border font-telemetry text-[10.5px] transition-colors"
                style={{
                  backgroundColor:
                    mobileFiltersOpen || secondaryFilterCount > 0
                      ? 'var(--signal-soft)'
                      : 'var(--bg-elevated)',
                  borderColor:
                    mobileFiltersOpen || secondaryFilterCount > 0
                      ? 'var(--border-accent)'
                      : 'var(--border-hairline)',
                  color:
                    mobileFiltersOpen || secondaryFilterCount > 0
                      ? 'var(--signal)'
                      : 'var(--text-secondary)',
                }}
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>筛选</span>
                {secondaryFilterCount > 0 && (
                  <span
                    className="min-w-[16px] h-4 px-1 rounded-full text-[9.5px] font-bold inline-flex items-center justify-center leading-none"
                    style={{
                      backgroundColor: 'var(--signal)',
                      color: 'var(--bg-canvas)',
                    }}
                  >
                    {secondaryFilterCount}
                  </span>
                )}
              </button>

              {hasAnyFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex items-center gap-1 h-7 font-telemetry text-[10.5px] px-2 rounded border hover:border-[var(--border-accent)]"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-secondary)',
                    backgroundColor: 'var(--bg-elevated)',
                  }}
                >
                  <RotateCcw className="w-3 h-3" />
                  重置
                </button>
              )}
            </div>

            <select
              value={sort}
              onChange={(e) => {
                setPage(1);
                setSort(e.target.value as SortMode);
              }}
              aria-label="排序方式"
              className="h-7 px-2 rounded border font-telemetry text-[10.5px] outline-none"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="updated_desc">最近更新</option>
              <option value="tokens_desc">Token 消耗最高</option>
              <option value="relevance">相关度优先</option>
            </select>
          </div>
        </div>

        {/* 二级筛选：模型、项目、日期、特征拨片（移动端默认折叠，桌面端常驻） */}
        <div
          className={`${mobileFiltersOpen ? 'flex' : 'hidden'} md:flex flex-wrap items-center gap-2 pt-2 border-t min-w-0`}
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <select
            value={model}
            onChange={(e) => {
              setPage(1);
              setModel(e.target.value);
            }}
            aria-label="筛选模型"
            className="h-7 px-2 rounded border font-telemetry text-[10.5px] w-full sm:w-auto sm:max-w-[200px] outline-none"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="">全部模型</option>
            {modelOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={project}
            onChange={(e) => {
              setPage(1);
              setProject(e.target.value);
            }}
            aria-label="筛选项目"
            className="h-7 px-2 rounded border font-telemetry text-[10.5px] w-full sm:w-auto sm:max-w-[220px] outline-none"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="">全部项目</option>
            {projectOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <div
            className="flex items-center gap-1.5 font-telemetry text-[10.5px] w-full sm:w-auto min-w-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setPage(1);
                setFromDate(e.target.value);
              }}
              aria-label="开始日期"
              className="h-7 px-2 rounded border outline-none flex-1 min-w-0 sm:flex-none"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            />
            <span className="shrink-0">~</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setPage(1);
                setToDate(e.target.value);
              }}
              aria-label="结束日期"
              className="h-7 px-2 rounded border outline-none flex-1 min-w-0 sm:flex-none"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 w-full md:w-auto md:ml-auto">
            <button
              type="button"
              onClick={() => {
                setPage(1);
                setHasThinking((v) => !v);
              }}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded border font-telemetry text-[10.5px] transition-colors"
              style={{
                backgroundColor: hasThinking ? 'var(--signal-soft)' : 'var(--bg-inset)',
                borderColor: hasThinking ? 'var(--border-accent)' : 'var(--border-hairline)',
                color: hasThinking ? 'var(--signal)' : 'var(--text-secondary)',
              }}
            >
              <Brain className="w-3 h-3" />
              含 Thinking
            </button>

            <button
              type="button"
              onClick={() => {
                setPage(1);
                setHasToolError((v) => !v);
              }}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded border font-telemetry text-[10.5px] transition-colors"
              style={{
                backgroundColor: hasToolError ? 'var(--tone-bad-soft)' : 'var(--bg-inset)',
                borderColor: hasToolError ? 'var(--tone-bad)' : 'var(--border-hairline)',
                color: hasToolError ? 'var(--tone-bad)' : 'var(--text-secondary)',
              }}
            >
              <AlertTriangle className="w-3 h-3" />
              含 Tool Error
            </button>

            <button
              type="button"
              onClick={() => {
                setPage(1);
                setStarredOnly((v) => !v);
              }}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded border font-telemetry text-[10.5px] transition-colors"
              style={{
                backgroundColor: starredOnly ? 'var(--signal-soft)' : 'var(--bg-inset)',
                borderColor: starredOnly ? 'var(--border-accent)' : 'var(--border-hairline)',
                color: starredOnly ? 'var(--signal)' : 'var(--text-secondary)',
              }}
            >
              <Star className="w-3 h-3" fill={starredOnly ? 'currentColor' : 'none'} />
              仅收藏
            </button>
          </div>
        </div>
      </section>

      {/* ─── 编年史日期分组流 ─── */}
      {loading && !data && (
        <div className="space-y-3">
          <SkeletonBlock className="h-24 w-full" />
          <SkeletonBlock className="h-24 w-full" />
          <SkeletonBlock className="h-24 w-full" />
        </div>
      )}

      {error && (
        <div className="tower-card p-6">
          <EmptyState icon={<AlertTriangle className="w-5 h-5" />} title="会话检索异常" description={error} />
        </div>
      )}

      {!error && data && data.items.length === 0 && (
        <div className="tower-card p-6">
          <EmptyState
            icon={<History className="w-5 h-5" />}
            title="未命中任何历史会话"
            description={hasAnyFilter ? '尝试放宽工具、日期或全文关键词条件。' : '点击顶部「增量同步」索引本机全部工具会话档案。'}
            action={
              hasAnyFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-3.5 py-1.5 rounded-md text-xs font-medium"
                  style={{ backgroundColor: 'var(--signal)', color: 'var(--bg-canvas)' }}
                >
                  重置全部筛选
                </button>
              )
            }
          />
        </div>
      )}

      {!error && dayGroups.length > 0 && (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-65' : 'opacity-100'}`}>
          {dayGroups.map((group) => (
            <section key={group.key} className="space-y-2">
              <div className="flex items-center gap-3 px-1">
                <TelemetryEyebrow accent>{group.label}</TelemetryEyebrow>
                <div className="flex-1 h-px" style={{ backgroundColor: 'var(--border-hairline)' }} />
                <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {group.items.length} 条
                </span>
              </div>

              <div className="space-y-2">
                {group.items.map((item) => {
                  const meta = SOURCE_META[item.source];
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setOpenSessionId(item.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setOpenSessionId(item.id);
                        }
                      }}
                      className="tower-card px-3.5 sm:px-4 py-3 sm:py-3.5 cursor-pointer transition-colors hover:border-[var(--border-accent)] flex flex-col gap-2 min-w-0 overflow-hidden"
                      style={{
                        borderLeftWidth: '3px',
                        borderLeftColor: meta?.cssVar ?? 'var(--signal)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-2.5 sm:gap-3 min-w-0">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
                            <SourceBadge source={item.source} compact />
                            <h3
                              className="text-sm font-medium min-w-0 flex-1 basis-[180px] line-clamp-2 sm:truncate"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {cleanSessionTitle(item.title)}
                            </h3>
                            {item.childCount > 0 && (
                              <span
                                className="inline-flex items-center gap-1 font-telemetry text-[9.5px] px-1.5 py-0.5 rounded shrink-0"
                                style={{ backgroundColor: 'var(--tone-teal-soft)', color: 'var(--tone-teal)' }}
                              >
                                <GitBranch className="w-2.5 h-2.5" />
                                {item.childCount} 子代理
                              </span>
                            )}
                            {item.hasToolError && (
                              <span
                                className="font-telemetry text-[9.5px] px-1.5 py-0.5 rounded shrink-0"
                                style={{ backgroundColor: 'var(--tone-bad-soft)', color: 'var(--tone-bad)' }}
                              >
                                ERR {item.toolErrorCount}
                              </span>
                            )}
                          </div>

                          <div className="mt-1.5 text-xs leading-relaxed line-clamp-2 break-words" style={{ color: 'var(--text-secondary)' }}>
                            <HighlightSnippet
                              snippetHtml={item.snippetHtml}
                              fallback={cleanSessionTitle(item.preview, '（无预览摘要）')}
                            />
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => void handleToggleStar(e, item)}
                          aria-label={item.starred ? '取消收藏' : '收藏会话'}
                          className="p-1.5 rounded-md border shrink-0 transition-colors"
                          style={{
                            backgroundColor: item.starred ? 'var(--signal-soft)' : 'var(--bg-inset)',
                            borderColor: item.starred ? 'var(--border-accent)' : 'var(--border-hairline)',
                            color: item.starred ? 'var(--signal)' : 'var(--text-muted)',
                          }}
                        >
                          <Star className="w-3.5 h-3.5" fill={item.starred ? 'currentColor' : 'none'} />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 font-telemetry text-[10px] tabular-nums min-w-0" style={{ color: 'var(--text-muted)' }}>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 max-w-full">
                          <span className="truncate max-w-full sm:max-w-[240px]" style={{ color: 'var(--text-secondary)' }}>
                            {item.projectName || shortenPath(item.projectPath, 2)}
                          </span>
                          {item.primaryModel && <span className="truncate max-w-full">{item.primaryModel}</span>}
                          <span>
                            {item.messageCount} 消息 · {item.toolCallCount} 调用
                          </span>
                          <span>{formatRelativeTime(item.updatedAt)}</span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {(() => {
                            const hasExact = item.tokens.total > 0;
                            const estTotal = item.estimatedTokens?.total ?? 0;
                            const hasEstimate = !hasExact && estTotal > 0;
                            return (
                              <>
                                <span
                                  className="px-1.5 py-0.5 rounded border"
                                  title={
                                    hasEstimate
                                      ? `本地无官方用量，按文本字符估算（非账单）：输入≈${formatTokens(item.estimatedTokens?.input ?? 0)} · 输出≈${formatTokens(item.estimatedTokens?.output ?? 0)}`
                                      : undefined
                                  }
                                  style={{
                                    backgroundColor: 'var(--bg-inset)',
                                    borderColor: 'var(--border-hairline)',
                                    borderStyle: hasEstimate ? 'dashed' : 'solid',
                                    color: hasEstimate ? 'var(--text-secondary)' : 'var(--text-primary)',
                                  }}
                                >
                                  {hasExact
                                    ? `${formatTokens(item.tokens.total)} tok`
                                    : hasEstimate
                                      ? `≈ ${formatTokens(estTotal)} tok · 估算`
                                      : '0 tok'}
                                </span>
                                {hasExact && item.tokens.cacheRead > 0 && (
                                  <span
                                    className="px-1.5 py-0.5 rounded"
                                    style={{ backgroundColor: 'var(--tone-teal-soft)', color: 'var(--tone-teal)' }}
                                  >
                                    Cache {formatPercent(item.tokens.cacheHitRate, 0)}
                                  </span>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* 分页器 */}
      {data && totalPages > 1 && (
        <div className="flex items-center justify-between pt-2">
          <span className="font-telemetry text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            第 {page} / {totalPages} 页 · 共 {formatNumber(data.total)} 条
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs disabled:opacity-40"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              上一页
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs disabled:opacity-40"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              下一页
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* 右侧会话回放抽屉 */}
      <SessionReplayDrawer
        sessionId={openSessionId}
        onClose={() => setOpenSessionId(null)}
        onSwitchSession={(nextId) => setOpenSessionId(nextId)}
        onStarChanged={handleDrawerStarChanged}
      />
    </div>
  );
};
