import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  History,
  Grid2x2Check,
  BookmarkCheck,
  ShieldAlert,
  CornerDownLeft,
  Loader2,
  X,
} from 'lucide-react';
import type { GlobalSearchResponse, McpToolId, SkillMatrixRow } from '../../types/contracts';
import { api, isAbortError } from '../../lib/api';
import { cleanSessionTitle, formatRelativeTime } from '../../lib/format';
import { HighlightSnippet } from '../common/HighlightSnippet';
import { SourceBadge } from '../common/Primitives';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onOpenSession: (sessionId: string) => void;
  onOpenSkill: (skillName: string) => void;
  onOpenVaultCard: (cardId: string) => void;
  onOpenMcpServer: (serverName: string) => void;
}

type FlatItem =
  | { kind: 'session'; id: string; title: string; data: GlobalSearchResponse['sessions'][number] }
  | { kind: 'skill'; id: string; title: string; data: GlobalSearchResponse['skills'][number] }
  | { kind: 'vault'; id: string; title: string; data: GlobalSearchResponse['vaultCards'][number] }
  | { kind: 'mcp'; id: string; title: string; data: GlobalSearchResponse['mcpServers'][number] };

function skillStatusBadge(status: SkillMatrixRow['overallStatus']) {
  const map = {
    healthy: { label: 'SYNCED', color: 'var(--tone-good)', bg: 'var(--tone-good-soft)' },
    drifted: { label: 'DRIFTED', color: 'var(--tone-warn)', bg: 'var(--tone-warn-soft)' },
    orphan: { label: 'ORPHAN', color: 'var(--tone-info)', bg: 'var(--tone-info-soft)' },
    broken: { label: 'BROKEN', color: 'var(--tone-bad)', bg: 'var(--tone-bad-soft)' },
  };
  return map[status] ?? map.healthy;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  onOpenSession,
  onOpenSkill,
  onOpenVaultCard,
  onOpenMcpServer,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GlobalSearchResponse | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  // 打开时聚焦
  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    setError(null);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [open]);

  // debounce 180ms 调全局聚合搜索
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResult(null);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      api
        .globalSearch(trimmed, { signal: ac.signal })
        .then((res) => {
          if (cancelled) return;
          setResult(res);
          setActiveIndex(0);
        })
        .catch((err) => {
          if (cancelled || isAbortError(err)) return;
          setError(err instanceof Error ? err.message : '搜索失败');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      ac.abort();
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const flatItems = useMemo<FlatItem[]>(() => {
    if (!result) return [];
    const list: FlatItem[] = [];
    for (const s of result.sessions) {
      list.push({ kind: 'session', id: `s:${s.id}`, title: s.title, data: s });
    }
    for (const sk of result.skills) {
      list.push({ kind: 'skill', id: `k:${sk.name}`, title: sk.name, data: sk });
    }
    for (const vc of result.vaultCards) {
      list.push({ kind: 'vault', id: `v:${vc.id}`, title: vc.title, data: vc });
    }
    for (const m of result.mcpServers) {
      list.push({ kind: 'mcp', id: `m:${m.name}`, title: m.name, data: m });
    }
    return list;
  }, [result]);

  const selectItem = useCallback(
    (item: FlatItem) => {
      if (item.kind === 'session') onOpenSession(item.data.id);
      else if (item.kind === 'skill') onOpenSkill(item.data.name);
      else if (item.kind === 'vault') onOpenVaultCard(item.data.id);
      else if (item.kind === 'mcp') onOpenMcpServer(item.data.name);
      onClose();
    },
    [onOpenSession, onOpenSkill, onOpenVaultCard, onOpenMcpServer, onClose]
  );

  // 键盘导航
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (flatItems.length > 0) {
          setActiveIndex((prev) => (prev + 1) % flatItems.length);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (flatItems.length > 0) {
          setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
        }
      } else if (e.key === 'Enter' && flatItems[activeIndex]) {
        e.preventDefault();
        selectItem(flatItems[activeIndex]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, flatItems, activeIndex, selectItem, onClose]);

  if (!open) return null;

  let runningIdx = 0;

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-start justify-center px-3 pt-[8dvh] sm:pt-[11vh]">
      <div
        className="fixed inset-0 transition-opacity"
        style={{ backgroundColor: 'rgba(0, 0, 0, 0.56)', backdropFilter: 'blur(3px)' }}
        onClick={onClose}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局聚合秒搜"
        className="relative z-10 w-full max-w-2xl max-h-[85dvh] flex flex-col rounded-xl border overflow-hidden shadow-2xl animate-reveal"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-accent)',
          boxShadow: 'var(--drawer-shadow)',
        }}
      >
        {/* 搜索框 */}
        <div
          className="flex items-center gap-2.5 sm:gap-3 px-3 sm:px-4 py-3 border-b shrink-0"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-rail)' }}
        >
          {loading ? (
            <Loader2 className="w-4 h-4 shrink-0 animate-spin" style={{ color: 'var(--signal)' }} />
          ) : (
            <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--signal)' }} />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="跨全部工具搜索会话内容、报错堆栈、Skills、经验卡或 MCP 服务…"
            className="flex-1 min-w-0 bg-transparent border-0 outline-none text-sm"
            style={{ color: 'var(--text-primary)' }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="p-1 rounded hover:bg-[var(--bg-elevated)]"
              style={{ color: 'var(--text-muted)' }}
              aria-label="清空"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd
            className="font-telemetry text-[10px] px-1.5 py-0.5 rounded border"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-muted)',
            }}
          >
            ESC
          </kbd>
        </div>

        {/* 结果列表 */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-3">
          {!query.trim() && (
            <div className="py-10 px-6 text-center space-y-2">
              <div className="font-telemetry text-[10.5px] uppercase tracking-[0.16em]" style={{ color: 'var(--signal)' }}>
                SPOTLIGHT // GLOBAL SEARCH
              </div>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                输入关键词实时检索本地 FTS5 会话索引、5 根目录 Skills、Vault 经验卡与 MCP 服务。
              </p>
              <div className="flex flex-wrap justify-center gap-1.5 pt-2">
                {['error', 'mcp', 'skill', 'docker', 'nginx'].map((hint) => (
                  <button
                    key={hint}
                    type="button"
                    onClick={() => setQuery(hint)}
                    className="font-telemetry text-[10.5px] px-2 py-0.5 rounded border hover:border-[var(--border-accent)]"
                    style={{
                      backgroundColor: 'var(--bg-inset)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {hint}
                  </button>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div
              className="m-2 p-3 rounded-md border text-xs"
              style={{
                borderColor: 'var(--tone-bad)',
                backgroundColor: 'var(--tone-bad-soft)',
                color: 'var(--tone-bad)',
              }}
            >
              {error}
            </div>
          )}

          {query.trim() && !loading && result && flatItems.length === 0 && (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              未找到与 “<span style={{ color: 'var(--text-primary)' }}>{query.trim()}</span>” 相关的记录
            </div>
          )}

          {/* Sessions */}
          {result && result.sessions.length > 0 && (
            <section>
              <div className="px-2.5 py-1 flex items-center gap-1.5 font-telemetry text-[10px] uppercase tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
                <History className="w-3 h-3" style={{ color: 'var(--signal)' }} />
                会话 ({result.sessions.length})
              </div>
              <div className="space-y-0.5">
                {result.sessions.map((s) => {
                  const idx = runningIdx++;
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectItem({ kind: 'session', id: `s:${s.id}`, title: s.title, data: s })}
                      className="w-full text-left px-3 py-2 rounded-md border transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--signal-soft)' : 'transparent',
                        borderColor: selected ? 'var(--border-accent)' : 'transparent',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <SourceBadge source={s.source} compact />
                          <span className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                            {cleanSessionTitle(s.title)}
                          </span>
                        </div>
                        <span className="font-telemetry text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {s.projectName ? `${s.projectName} · ` : ''}
                          {formatRelativeTime(s.updatedAt)}
                        </span>
                      </div>
                      {s.snippetHtml && (
                        <div className="mt-1 pl-12 text-[11px] line-clamp-1" style={{ color: 'var(--text-secondary)' }}>
                          <HighlightSnippet snippetHtml={s.snippetHtml} />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Skills */}
          {result && result.skills.length > 0 && (
            <section>
              <div className="px-2.5 py-1 flex items-center gap-1.5 font-telemetry text-[10px] uppercase tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
                <Grid2x2Check className="w-3 h-3" style={{ color: 'var(--tone-teal)' }} />
                Skills ({result.skills.length})
              </div>
              <div className="space-y-0.5">
                {result.skills.map((sk) => {
                  const idx = runningIdx++;
                  const selected = idx === activeIndex;
                  const badge = skillStatusBadge(sk.overallStatus);
                  return (
                    <button
                      key={sk.name}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectItem({ kind: 'skill', id: `k:${sk.name}`, title: sk.name, data: sk })}
                      className="w-full text-left px-3 py-2 rounded-md border flex items-center justify-between gap-2 transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--signal-soft)' : 'transparent',
                        borderColor: selected ? 'var(--border-accent)' : 'transparent',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="font-telemetry text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                          {sk.name}
                        </div>
                        {sk.description && (
                          <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                            {sk.description}
                          </div>
                        )}
                      </div>
                      <span
                        className="font-telemetry text-[9.5px] px-1.5 py-0.5 rounded shrink-0"
                        style={{ backgroundColor: badge.bg, color: badge.color }}
                      >
                        {badge.label} · {sk.presentCount}/5
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Vault Cards */}
          {result && result.vaultCards.length > 0 && (
            <section>
              <div className="px-2.5 py-1 flex items-center gap-1.5 font-telemetry text-[10px] uppercase tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
                <BookmarkCheck className="w-3 h-3" style={{ color: 'var(--tone-good)' }} />
                经验卡 ({result.vaultCards.length})
              </div>
              <div className="space-y-0.5">
                {result.vaultCards.map((vc) => {
                  const idx = runningIdx++;
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={vc.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectItem({ kind: 'vault', id: `v:${vc.id}`, title: vc.title, data: vc })}
                      className="w-full text-left px-3 py-2 rounded-md border flex items-center justify-between gap-2 transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--signal-soft)' : 'transparent',
                        borderColor: selected ? 'var(--border-accent)' : 'transparent',
                      }}
                    >
                      <span className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {vc.title}
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {vc.tags.slice(0, 2).map((t) => (
                          <span
                            key={t}
                            className="font-telemetry text-[9.5px] px-1.5 py-0.5 rounded"
                            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                          >
                            #{t}
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* MCP Servers */}
          {result && result.mcpServers.length > 0 && (
            <section>
              <div className="px-2.5 py-1 flex items-center gap-1.5 font-telemetry text-[10px] uppercase tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
                <ShieldAlert className="w-3 h-3" style={{ color: 'var(--tone-warn)' }} />
                MCP 服务 ({result.mcpServers.length})
              </div>
              <div className="space-y-0.5">
                {result.mcpServers.map((m) => {
                  const idx = runningIdx++;
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={m.name}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectItem({ kind: 'mcp', id: `m:${m.name}`, title: m.name, data: m })}
                      className="w-full text-left px-3 py-2 rounded-md border flex items-center justify-between gap-2 transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--signal-soft)' : 'transparent',
                        borderColor: selected ? 'var(--border-accent)' : 'transparent',
                      }}
                    >
                      <span className="font-telemetry text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {m.name}
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        {m.hasAlert && (
                          <span
                            className="font-telemetry text-[9.5px] px-1.5 py-0.5 rounded"
                            style={{ backgroundColor: 'var(--tone-bad-soft)', color: 'var(--tone-bad)' }}
                          >
                            ALERT
                          </span>
                        )}
                        <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {(m.tools as McpToolId[]).join(', ')}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* 底部快捷键栏 */}
        <div
          className="px-3 sm:px-4 py-2 border-t shrink-0 flex items-center justify-between gap-2 text-[10px] font-telemetry"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-rail)',
            color: 'var(--text-muted)',
          }}
        >
          <div className="flex items-center gap-2.5 sm:gap-3">
            <span className="hidden sm:inline">↑↓ 选择</span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="w-3 h-3" /> 跳转打开
            </span>
            <span>ESC 关闭</span>
          </div>
          {result && (
            <span className="tabular-nums shrink-0">
              耗时 {result.queryTimeMs}ms · {flatItems.length} 项命中
            </span>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
