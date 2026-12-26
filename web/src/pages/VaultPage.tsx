import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FileCode2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Star,
  Tag,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  formatDateTime,
  formatPercent,
  formatRelativeTime,
  formatTokens,
  triggerTextDownload,
} from '../lib/format';
import type { SessionListItem, VaultCard, VaultPreset } from '../types/contracts';
import {
  ConfirmDialog,
  EmptyState,
  SkeletonBlock,
  SourceBadge,
  TelemetryEyebrow,
  useToast,
} from '../components/common/Primitives';
import { SafeMarkdown } from '../components/common/SafeMarkdown';

export interface VaultPageProps {
  preset?: VaultPreset | null;
  onConsumePreset?: () => void;
  onOpenSession?: (sessionId: string) => void;
}

type VaultTab = 'cards' | 'starred';

interface CardDraft {
  title: string;
  tags: string[];
  sourceSessionId: string;
  markdown: string;
  commands: string[];
  files: string[];
}

const EMPTY_DRAFT: CardDraft = {
  title: '',
  tags: [],
  sourceSessionId: '',
  markdown: `## 现象与根因\n- \n\n## 解决步骤\n1. \n\n## 验证结论\n- \n`,
  commands: [],
  files: [],
};

function unwrapCard(res: VaultCard | { card: VaultCard }): VaultCard {
  return 'card' in res && res.card ? res.card : (res as VaultCard);
}

export const VaultPage: React.FC<VaultPageProps> = ({
  preset,
  onConsumePreset,
  onOpenSession,
}) => {
  const toast = useToast();
  const [tab, setTab] = useState<VaultTab>('cards');

  // Cards state
  const [cards, setCards] = useState<VaultCard[]>([]);
  const [cardsLoading, setCardsLoading] = useState(true);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);

  // Selected card / editor state
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list');
  const [editorMode, setEditorMode] = useState<'view' | 'edit' | 'create'>('view');
  const [draft, setDraft] = useState<CardDraft>(EMPTY_DRAFT);
  const [editPreview, setEditPreview] = useState<'split' | 'code' | 'preview'>('split');
  const [tagInput, setTagInput] = useState('');
  const [cmdInput, setCmdInput] = useState('');
  const [fileInput, setFileInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<VaultCard | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Starred sessions state
  const [starred, setStarred] = useState<SessionListItem[]>([]);
  const [starredLoading, setStarredLoading] = useState(false);
  const [starredError, setStarredError] = useState<string | null>(null);

  const loadCards = useCallback(async () => {
    setCardsLoading(true);
    setCardsError(null);
    try {
      const res = await api.getVaultCards();
      const list = Array.isArray(res) ? res : (res?.items ?? res?.cards ?? []);
      setCards(list);
      setSelectedCardId((prev) => {
        if (prev && list.some((c) => c.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setCardsError(err instanceof Error ? err.message : '读取经验卡失败');
    } finally {
      setCardsLoading(false);
    }
  }, []);

  const loadStarred = useCallback(async () => {
    setStarredLoading(true);
    setStarredError(null);
    try {
      const res = await api.getStarredSessions();
      const list = Array.isArray(res) ? res : (res?.items ?? res?.sessions ?? []);
      setStarred(list);
    } catch (err) {
      setStarredError(err instanceof Error ? err.message : '读取收藏会话失败');
    } finally {
      setStarredLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCards();
    loadStarred();
  }, [loadCards, loadStarred]);

  // 响应深链接 preset
  useEffect(() => {
    if (!preset) return;
    if (preset.tab) setTab(preset.tab);
    if (preset.openCardId) {
      setTab('cards');
      setSelectedCardId(preset.openCardId);
      setEditorMode('view');
      setMobileView('detail');
    }
    onConsumePreset?.();
  }, [preset, onConsumePreset]);

  // 标签云聚合
  const tagCloud = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of cards) {
      for (const t of c.tags ?? []) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [cards]);

  const filteredCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cards.filter((c) => {
      if (selectedTag && !(c.tags ?? []).includes(selectedTag)) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.markdown.toLowerCase().includes(q) ||
        (c.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
        (c.commands ?? []).some((cmd) => cmd.toLowerCase().includes(q)) ||
        (c.files ?? []).some((f) => f.toLowerCase().includes(q))
      );
    });
  }, [cards, selectedTag, search]);

  const filteredStarred = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return starred;
    return starred.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.projectName ?? '').toLowerCase().includes(q) ||
        (s.primaryModel ?? '').toLowerCase().includes(q)
    );
  }, [starred, search]);

  const selectedCard = useMemo(
    () => cards.find((c) => c.id === selectedCardId) ?? null,
    [cards, selectedCardId]
  );

  const startCreate = () => {
    setTab('cards');
    setDraft({ ...EMPTY_DRAFT, tags: selectedTag ? [selectedTag] : [] });
    setTagInput('');
    setCmdInput('');
    setFileInput('');
    setEditPreview(
      typeof window !== 'undefined' && window.innerWidth < 1280 ? 'code' : 'split'
    );
    setEditorMode('create');
    setMobileView('detail');
  };

  const startEdit = (card: VaultCard) => {
    setDraft({
      title: card.title,
      tags: [...(card.tags ?? [])],
      sourceSessionId: card.sourceSessionId ?? '',
      markdown: card.markdown,
      commands: [...(card.commands ?? [])],
      files: [...(card.files ?? [])],
    });
    setTagInput('');
    setCmdInput('');
    setFileInput('');
    setEditPreview(
      typeof window !== 'undefined' && window.innerWidth < 1280 ? 'code' : 'split'
    );
    setEditorMode('edit');
    setMobileView('detail');
  };

  const handleSave = async () => {
    if (!draft.title.trim()) {
      toast.push('请输入经验卡标题', 'bad');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: draft.title.trim(),
        tags: draft.tags,
        sourceSessionId: draft.sourceSessionId.trim() || null,
        markdown: draft.markdown,
        commands: draft.commands,
        files: draft.files,
      };
      if (editorMode === 'create') {
        const res = await api.createVaultCard(payload);
        const created = unwrapCard(res);
        toast.push(`已新建经验卡：${created.title}`, 'good');
        await loadCards();
        if (created?.id) setSelectedCardId(created.id);
        setEditorMode('view');
      } else if (editorMode === 'edit' && selectedCard) {
        const res = await api.updateVaultCard(selectedCard.id, payload);
        const updated = unwrapCard(res);
        toast.push(`已更新经验卡：${updated.title}`, 'good');
        await loadCards();
        setEditorMode('view');
      }
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '保存经验卡失败', 'bad');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteVaultCard(deleteTarget.id);
      toast.push(`已删除经验卡：${deleteTarget.title}`, 'good');
      setDeleteTarget(null);
      setEditorMode('view');
      setMobileView('list');
      await loadCards();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '删除失败', 'bad');
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = async (card: VaultCard) => {
    try {
      const res = await api.exportVaultCard(card.id);
      triggerTextDownload(res.filename || `${card.title}.md`, res.content ?? card.markdown);
      toast.push(`已导出 ${res.filename || `${card.title}.md`}`, 'good');
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '导出失败', 'bad');
    }
  };

  const handleUnstar = async (session: SessionListItem) => {
    try {
      await api.starSession(session.id, { starred: false });
      setStarred((prev) => prev.filter((s) => s.id !== session.id));
      toast.push(`已取消收藏：${session.title}`, 'info');
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '取消收藏失败', 'bad');
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.push(`已复制${label}`, 'info');
    } catch {
      toast.push('复制失败', 'bad');
    }
  };

  const appendChip = (field: 'tags' | 'commands' | 'files', raw: string, reset: () => void) => {
    const val = raw.trim();
    if (!val) return;
    setDraft((prev) => ({
      ...prev,
      [field]: prev[field].includes(val) ? prev[field] : [...prev[field], val],
    }));
    reset();
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-5 pb-12 space-y-5 min-w-0 animate-reveal">
      {/* 页头 */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <TelemetryEyebrow accent>05 // Knowledge Vault</TelemetryEyebrow>
          <h1 className="font-display-serif text-2xl font-semibold tracking-tight">
            个人踩坑经验金库
          </h1>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            沉淀可复用的排障经验卡、命令片段与关键文件路径，或回溯已收藏的高价值会话。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => (tab === 'cards' ? loadCards() : loadStarred())}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs transition-opacity hover:opacity-85"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
            }}
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${(tab === 'cards' ? cardsLoading : starredLoading) ? 'animate-spin' : ''}`}
            />
            刷新
          </button>
          <button
            type="button"
            onClick={startCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium transition-opacity hover:opacity-90"
            style={{
              backgroundColor: 'var(--signal)',
              color: 'var(--bg-canvas)',
            }}
          >
            <Plus className="w-3.5 h-3.5" />
            新建经验卡
          </button>
        </div>
      </div>

      {/* 切页与搜索 */}
      <div className="tower-card p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div
          className="w-fit max-w-full inline-flex rounded-md p-0.5 border overflow-x-auto no-scrollbar whitespace-nowrap shrink-0"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-inset)',
          }}
        >
          {(
            [
              { id: 'cards', label: '经验卡', count: cards.length },
              { id: 'starred', label: '收藏会话', count: starred.length },
            ] as const
          ).map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className="px-3.5 py-1.5 rounded text-xs font-medium inline-flex items-center gap-2 transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                }}
              >
                <span>{t.label}</span>
                <span className="font-telemetry text-[10px]" style={{ color: active ? 'var(--signal)' : 'var(--text-muted)' }}>
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-auto min-w-0 sm:min-w-[220px] sm:flex-1 sm:max-w-sm">
          <Search
            className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--text-muted)' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tab === 'cards' ? '搜索经验卡标题、正文、标签或命令…' : '搜索收藏会话标题、项目或模型…'}
            className="w-full pl-8 pr-3 py-1.5 rounded-md border text-xs focus:outline-none"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-inset)',
              color: 'var(--text-primary)',
            }}
          />
        </div>
      </div>

      {/* ═══════════════ 经验卡 Tab ═══════════════ */}
      {tab === 'cards' && (
        <div className="space-y-4">
          {/* 标签云 */}
          {tagCloud.length > 0 && (
            <div className="tower-inset px-3.5 py-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar whitespace-nowrap lg:flex-wrap lg:whitespace-normal">
              <Tag className="w-3.5 h-3.5 mr-1 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <button
                type="button"
                onClick={() => setSelectedTag(null)}
                className="shrink-0 px-2.5 py-0.5 rounded font-telemetry text-[11px] border"
                style={{
                  borderColor: selectedTag === null ? 'var(--border-accent)' : 'var(--border-hairline)',
                  backgroundColor: selectedTag === null ? 'var(--signal-soft)' : 'var(--bg-surface)',
                  color: selectedTag === null ? 'var(--signal)' : 'var(--text-secondary)',
                }}
              >
                全部 ({cards.length})
              </button>
              {tagCloud.map(([tag, count]) => {
                const active = selectedTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSelectedTag(active ? null : tag)}
                    className="shrink-0 px-2.5 py-0.5 rounded font-telemetry text-[11px] border"
                    style={{
                      borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                      backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-surface)',
                      color: active ? 'var(--signal)' : 'var(--text-secondary)',
                    }}
                  >
                    #{tag} <span className="opacity-65">{count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {cardsError && (
            <div
              className="p-3.5 rounded-md border text-xs"
              style={{
                borderColor: 'var(--tone-bad)',
                backgroundColor: 'var(--tone-bad-soft)',
                color: 'var(--tone-bad)',
              }}
            >
              {cardsError}
            </div>
          )}

          {cardsLoading && cards.length === 0 ? (
            <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4">
              <div className="space-y-2.5">
                <SkeletonBlock className="h-24 w-full" />
                <SkeletonBlock className="h-24 w-full" />
                <SkeletonBlock className="h-24 w-full" />
              </div>
              <SkeletonBlock className="h-96 w-full" />
            </div>
          ) : (
            <div
              className={`grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4 ${
                filteredCards.length === 0 && editorMode === 'view' ? 'items-stretch' : 'items-start'
              }`}
            >
              {/* 左侧卡片列表 */}
              <div
                className={`${
                  mobileView === 'list' ? 'flex' : 'hidden lg:flex'
                } space-y-2 lg:max-h-[680px] lg:overflow-y-auto pr-0.5 flex-col min-w-0`}
              >
                {filteredCards.length === 0 ? (
                  <div className="tower-card flex-1 min-h-[280px] flex items-center justify-center">
                    <EmptyState
                      icon={<BookOpen className="w-5 h-5" />}
                      title="暂无匹配的经验卡"
                      description="点击右上角「新建经验卡」记录一条踩坑经验。"
                    />
                  </div>
                ) : (
                  filteredCards.map((card) => {
                    const active = editorMode !== 'create' && selectedCardId === card.id;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => {
                          setSelectedCardId(card.id);
                          setEditorMode('view');
                          setMobileView('detail');
                        }}
                        className="w-full text-left tower-card p-3.5 space-y-2 transition-all hover:bg-[var(--bg-elevated)]"
                        style={{
                          borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                          backgroundColor: active ? 'var(--bg-elevated)' : 'var(--bg-surface)',
                          boxShadow: active ? 'inset 3px 0 0 var(--signal)' : undefined,
                        }}
                      >
                        <div className="font-display-serif text-sm font-semibold line-clamp-1" style={{ color: 'var(--text-primary)' }}>
                          {card.title}
                        </div>
                        <div className="text-[11px] line-clamp-2 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                          {card.markdown.replace(/[#>*`]/g, '').slice(0, 110) || '暂无正文'}
                        </div>
                        {(card.tags?.length ?? 0) > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {card.tags.slice(0, 4).map((t) => (
                              <span
                                key={t}
                                className="font-telemetry text-[9px] px-1.5 py-0.5 rounded"
                                style={{
                                  backgroundColor: 'var(--bg-inset)',
                                  color: 'var(--signal)',
                                }}
                              >
                                #{t}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="flex items-center justify-between font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          <span className="flex items-center gap-2.5">
                            {(card.commands?.length ?? 0) > 0 && (
                              <span className="inline-flex items-center gap-1">
                                <Terminal className="w-3 h-3" />
                                {card.commands.length}
                              </span>
                            )}
                            {(card.files?.length ?? 0) > 0 && (
                              <span className="inline-flex items-center gap-1">
                                <FileCode2 className="w-3 h-3" />
                                {card.files.length}
                              </span>
                            )}
                          </span>
                          <span>{formatRelativeTime(card.updatedAt)}</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* 右侧阅读 / 编辑工作台 */}
              <div
                className={`${
                  mobileView === 'detail' ? 'flex' : 'hidden lg:flex'
                } tower-card p-4 sm:p-5 min-w-0 min-h-[280px] flex-col justify-start lg:justify-center`}
              >
                <div className="lg:hidden mb-3 pb-2.5 border-b flex items-center" style={{ borderColor: 'var(--border-hairline)' }}>
                  <button
                    type="button"
                    onClick={() => setMobileView('list')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium"
                    style={{
                      borderColor: 'var(--border-strong)',
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    返回列表
                  </button>
                </div>

                {editorMode === 'create' || editorMode === 'edit' ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--border-hairline)' }}>
                      <div>
                        <TelemetryEyebrow accent>
                          {editorMode === 'create' ? 'NEW // VAULT CARD' : 'EDIT // VAULT CARD'}
                        </TelemetryEyebrow>
                        <h2 className="font-display-serif text-base font-semibold mt-0.5">
                          {editorMode === 'create' ? '新建经验卡' : '编辑经验卡'}
                        </h2>
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditorMode('view')}
                        className="px-2.5 py-1 rounded border text-xs"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        取消
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                          标题 *
                        </label>
                        <input
                          type="text"
                          value={draft.title}
                          onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                          placeholder="如：Hermes 动态解析 class 导致闪退排查"
                          className="w-full px-3 py-2 rounded-md border text-xs focus:outline-none"
                          style={{
                            borderColor: 'var(--border-strong)',
                            backgroundColor: 'var(--bg-inset)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </div>
                      <div>
                        <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                          来源会话 ID（可选）
                        </label>
                        <input
                          type="text"
                          value={draft.sourceSessionId}
                          onChange={(e) => setDraft((p) => ({ ...p, sourceSessionId: e.target.value }))}
                          placeholder="留空或粘贴 sessionId"
                          className="w-full px-3 py-2 rounded-md border text-xs font-telemetry focus:outline-none"
                          style={{
                            borderColor: 'var(--border-strong)',
                            backgroundColor: 'var(--bg-inset)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </div>
                    </div>

                    {/* 标签管理 */}
                    <div className="space-y-1.5">
                      <label className="block font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                        标签（回车添加）
                      </label>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {draft.tags.map((t) => (
                          <span
                            key={t}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-telemetry text-[11px]"
                            style={{
                              backgroundColor: 'var(--signal-soft)',
                              color: 'var(--signal)',
                            }}
                          >
                            #{t}
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((p) => ({ ...p, tags: p.tags.filter((x) => x !== t) }))
                              }
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}
                        <input
                          type="text"
                          value={tagInput}
                          onChange={(e) => setTagInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ',') {
                              e.preventDefault();
                              appendChip('tags', tagInput.replace(/,/g, ''), () => setTagInput(''));
                            }
                          }}
                          placeholder="输入标签回车…"
                          className="px-2 py-1 rounded border text-xs font-telemetry bg-transparent focus:outline-none min-w-[140px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </div>
                    </div>

                    {/* Markdown 编辑器 */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                          Markdown 正文
                        </label>
                        <div
                          className="inline-flex rounded p-0.5 border"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-inset)',
                          }}
                        >
                          {(
                            [
                              { id: 'code', label: '源码' },
                              { id: 'split', label: '分栏' },
                              { id: 'preview', label: '预览' },
                            ] as const
                          ).map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              onClick={() => setEditPreview(v.id)}
                              className={`px-2 py-0.5 rounded text-[11px] whitespace-nowrap ${
                                v.id === 'split' ? 'hidden xl:inline-block' : ''
                              }`}
                              style={{
                                backgroundColor:
                                  editPreview === v.id ? 'var(--bg-elevated)' : 'transparent',
                                color:
                                  editPreview === v.id
                                    ? 'var(--text-primary)'
                                    : 'var(--text-muted)',
                              }}
                            >
                              {v.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div
                        className={`grid gap-3 ${
                          editPreview === 'split' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
                        }`}
                      >
                        {editPreview !== 'preview' && (
                          <textarea
                            value={draft.markdown}
                            onChange={(e) => setDraft((p) => ({ ...p, markdown: e.target.value }))}
                            rows={12}
                            spellCheck={false}
                            className="w-full p-3 rounded-md border font-telemetry text-xs leading-relaxed resize-y focus:outline-none"
                            style={{
                              borderColor: 'var(--border-strong)',
                              backgroundColor: 'var(--bg-inset)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        )}
                        {editPreview !== 'code' && (
                          <div
                            className="min-h-[240px] max-h-[380px] overflow-y-auto p-3.5 rounded-md border"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              backgroundColor: 'var(--bg-inset)',
                            }}
                          >
                            <SafeMarkdown content={draft.markdown || '*暂无内容*'} />
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 关联命令 & 文件 */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="tower-inset p-3 space-y-2">
                        <label className="block font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                          关联命令（回车添加）
                        </label>
                        <input
                          type="text"
                          value={cmdInput}
                          onChange={(e) => setCmdInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              appendChip('commands', cmdInput, () => setCmdInput(''));
                            }
                          }}
                          placeholder="如 pnpm --filter web typecheck"
                          className="w-full px-2.5 py-1.5 rounded border font-telemetry text-[11px] focus:outline-none"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <div className="flex flex-wrap gap-1.5">
                          {draft.commands.map((c) => (
                            <span
                              key={c}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-telemetry text-[10px] border max-w-full"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                backgroundColor: 'var(--bg-elevated)',
                              }}
                            >
                              <span className="truncate max-w-[180px]">{c}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft((p) => ({
                                    ...p,
                                    commands: p.commands.filter((x) => x !== c),
                                  }))
                                }
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="tower-inset p-3 space-y-2">
                        <label className="block font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                          关联文件路径（回车添加）
                        </label>
                        <input
                          type="text"
                          value={fileInput}
                          onChange={(e) => setFileInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              appendChip('files', fileInput, () => setFileInput(''));
                            }
                          }}
                          placeholder="如 src/lib/api.ts"
                          className="w-full px-2.5 py-1.5 rounded border font-telemetry text-[11px] focus:outline-none"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <div className="flex flex-wrap gap-1.5">
                          {draft.files.map((f) => (
                            <span
                              key={f}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-telemetry text-[10px] border max-w-full"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                backgroundColor: 'var(--bg-elevated)',
                              }}
                            >
                              <span className="truncate max-w-[180px]">{f}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft((p) => ({
                                    ...p,
                                    files: p.files.filter((x) => x !== f),
                                  }))
                                }
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleSave}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium disabled:opacity-45"
                        style={{
                          backgroundColor: 'var(--signal)',
                          color: 'var(--bg-canvas)',
                        }}
                      >
                        <Save className="w-3.5 h-3.5" />
                        {saving ? '保存中…' : '保存经验卡'}
                      </button>
                    </div>
                  </div>
                ) : !selectedCard ? (
                  <EmptyState
                    icon={<BookOpen className="w-5 h-5" />}
                    title="选择一张经验卡开始阅读"
                    description="或点击右上角「新建经验卡」沉淀你的第一条踩坑笔记。"
                  />
                ) : (
                  <div className="space-y-4">
                    {/* 卡片头部操作 */}
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3.5" style={{ borderColor: 'var(--border-hairline)' }}>
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <h2 className="font-display-serif text-xl font-semibold leading-snug">
                          {selectedCard.title}
                        </h2>
                        <div className="flex flex-wrap items-center gap-2 font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          <span>更新于 {formatDateTime(selectedCard.updatedAt)}</span>
                          {(selectedCard.tags ?? []).map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 rounded"
                              style={{
                                backgroundColor: 'var(--signal-soft)',
                                color: 'var(--signal)',
                              }}
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {selectedCard.sourceSessionId && onOpenSession && (
                          <button
                            type="button"
                            onClick={() => onOpenSession(selectedCard.sourceSessionId!)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs"
                            style={{
                              borderColor: 'var(--border-accent)',
                              backgroundColor: 'var(--signal-soft)',
                              color: 'var(--signal)',
                            }}
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            源会话
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => startEdit(selectedCard)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs"
                          style={{
                            borderColor: 'var(--border-strong)',
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExport(selectedCard)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs"
                          style={{
                            borderColor: 'var(--border-strong)',
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <Download className="w-3.5 h-3.5" />
                          导出 .md
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(selectedCard)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border text-xs"
                          style={{
                            borderColor: 'var(--tone-bad)',
                            backgroundColor: 'var(--tone-bad-soft)',
                            color: 'var(--tone-bad)',
                          }}
                          title="删除经验卡"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* 正文渲染 */}
                    <div className="min-h-[160px]">
                      <SafeMarkdown content={selectedCard.markdown} />
                    </div>

                    {/* 关联命令 */}
                    {(selectedCard.commands?.length ?? 0) > 0 && (
                      <div className="tower-inset p-3.5 space-y-2">
                        <div className="font-telemetry text-[10px] uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                          <Terminal className="w-3 h-3" />
                          关联命令（点击复制）
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {selectedCard.commands.map((cmd) => (
                            <button
                              key={cmd}
                              type="button"
                              onClick={() => copyText(cmd, '命令')}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border font-telemetry text-[11px] max-w-full min-w-0 transition-colors hover:border-[var(--border-accent)]"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                backgroundColor: 'var(--bg-elevated)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              <span className="truncate max-w-full">{cmd}</span>
                              <Copy className="w-3 h-3 shrink-0 opacity-70" />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 关联文件 */}
                    {(selectedCard.files?.length ?? 0) > 0 && (
                      <div className="tower-inset p-3.5 space-y-2">
                        <div className="font-telemetry text-[10px] uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                          <FileCode2 className="w-3 h-3" />
                          关联文件路径（点击复制）
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {selectedCard.files.map((file) => (
                            <button
                              key={file}
                              type="button"
                              onClick={() => copyText(file, '文件路径')}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border font-telemetry text-[11px] max-w-full min-w-0 transition-colors hover:border-[var(--border-accent)]"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                backgroundColor: 'var(--bg-elevated)',
                                color: 'var(--signal)',
                              }}
                            >
                              <span className="truncate max-w-full">{file}</span>
                              <Copy className="w-3 h-3 shrink-0 opacity-70" />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ═══════════════ 收藏会话 Tab ═══════════════ */}
      {tab === 'starred' && (
        <div className="space-y-3">
          {starredError && (
            <div
              className="p-3.5 rounded-md border text-xs"
              style={{
                borderColor: 'var(--tone-bad)',
                backgroundColor: 'var(--tone-bad-soft)',
                color: 'var(--tone-bad)',
              }}
            >
              {starredError}
            </div>
          )}

          {starredLoading && starred.length === 0 ? (
            <div className="space-y-2.5">
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
            </div>
          ) : filteredStarred.length === 0 ? (
            <div className="tower-card">
              <EmptyState
                icon={<Star className="w-5 h-5" />}
                title="暂无收藏会话"
                description="在「会话考古」回放抽屉中点击星标，高价值排查过程会自动汇集于此。"
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5">
              {filteredStarred.map((s) => (
                <div
                  key={s.id}
                  onClick={() => onOpenSession?.(s.id)}
                  className="tower-card p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 cursor-pointer transition-all hover:bg-[var(--bg-elevated)] min-w-0"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <SourceBadge source={s.source} />
                      {s.pinned && (
                        <span
                          className="font-telemetry text-[9px] px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            backgroundColor: 'var(--signal-soft)',
                            color: 'var(--signal)',
                          }}
                        >
                          PINNED
                        </span>
                      )}
                      <span className="font-display-serif text-sm font-semibold break-words min-w-0">
                        {s.title || s.rawId}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-telemetry text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      <span>{s.projectName || '未知项目'}</span>
                      <span>{s.primaryModel || '—'}</span>
                      <span>{s.messageCount} 消息 · {s.toolCallCount} 工具</span>
                      <span>
                        {formatTokens(s.tokens?.total)} tokens ({formatPercent(s.tokens?.cacheHitRate)} 缓存命中)
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>
                        {formatRelativeTime(s.updatedAt)}
                      </span>
                    </div>
                  </div>

                  <div
                    className="flex flex-wrap items-center gap-2 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {onOpenSession && (
                      <button
                        type="button"
                        onClick={() => onOpenSession(s.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border text-xs"
                        style={{
                          borderColor: 'var(--border-accent)',
                          backgroundColor: 'var(--signal-soft)',
                          color: 'var(--signal)',
                        }}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        打开回放
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleUnstar(s)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-inset)',
                        color: 'var(--text-secondary)',
                      }}
                      title="取消收藏"
                    >
                      <Star className="w-3.5 h-3.5 fill-current" style={{ color: 'var(--signal)' }} />
                      取消收藏
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        danger
        busy={deleting}
        title={deleteTarget ? `删除经验卡「${deleteTarget.title}」？` : ''}
        description="删除后无法恢复，如需保留副本请先点击「导出 .md」。"
        confirmLabel="确认删除"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
      />
    </div>
  );
};
