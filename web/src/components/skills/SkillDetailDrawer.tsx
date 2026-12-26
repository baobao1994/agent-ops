import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  FileCode2,
  FileText,
  FolderOpen,
  Link2,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { api, isAbortError } from '../../lib/api';
import { formatBytes, formatDateTime, shortenPath } from '../../lib/format';
import { ALL_SKILL_ROOTS, SKILL_ROOT_META } from '../../lib/theme';
import type {
  DiffResponse,
  SkillCell,
  SkillCellStatus,
  SkillDetailResponse,
  SkillFileEntry,
  SkillMatrixRow,
  SkillRootDetail,
  SkillRootId,
  SkillSyncResponse,
} from '../../types/contracts';
import {
  ConfirmDialog,
  SkeletonBlock,
  SlideDrawer,
  useToast,
} from '../common/Primitives';
import { SafeMarkdown } from '../common/SafeMarkdown';
import { SideBySideDiffView } from '../diff/SideBySideDiffView';

export interface SkillDetailDrawerProps {
  open: boolean;
  skillName: string | null;
  row: SkillMatrixRow | null;
  onClose: () => void;
  onChanged: () => void;
}

type DrawerTab = 'overview' | 'diff' | 'sync' | 'edit';

interface NormalizedFile {
  path: string;
  size: number;
  isBinary: boolean;
  content?: string;
}

interface NormalizedRoot {
  root: SkillRootId;
  cell: SkillCell | null;
  status: SkillCellStatus;
  skillMd: string | null;
  frontmatter: Record<string, unknown> | null;
  files: NormalizedFile[];
}

function normalizeFile(entry: string | SkillFileEntry): NormalizedFile {
  if (typeof entry === 'string') {
    return { path: entry, size: 0, isBinary: false };
  }
  const isBinary =
    typeof entry.isText === 'boolean' ? !entry.isText : Boolean(entry.isBinary);
  return {
    path: entry.path,
    size: entry.bytes ?? entry.size ?? 0,
    isBinary,
    content: entry.content,
  };
}

function normalizeRoots(
  detail: SkillDetailResponse | null,
  row: SkillMatrixRow | null
): Record<SkillRootId, NormalizedRoot> {
  const result = {} as Record<SkillRootId, NormalizedRoot>;
  const effectiveRow = detail?.row ?? row;

  const rawMap: Partial<Record<SkillRootId, SkillRootDetail>> = {};
  // 优先读取后端真实返回字段 detail.details
  if (detail?.details) {
    for (const rootId of ALL_SKILL_ROOTS) {
      const entry = detail.details[rootId];
      if (entry) rawMap[rootId] = entry;
    }
  } else if (detail?.roots) {
    if (Array.isArray(detail.roots)) {
      for (const item of detail.roots) {
        if (item?.root) rawMap[item.root] = item;
      }
    } else {
      for (const rootId of ALL_SKILL_ROOTS) {
        const entry = detail.roots[rootId];
        if (entry) rawMap[rootId] = entry;
      }
    }
  }

  for (const rootId of ALL_SKILL_ROOTS) {
    const raw = rawMap[rootId];
    const cell = raw?.cell ?? effectiveRow?.cells?.[rootId] ?? null;
    const status: SkillCellStatus = raw?.status ?? cell?.status ?? 'missing';
    const rawFiles = raw?.files ?? (raw ? [] : detail?.files ?? []);
    const files = Array.isArray(rawFiles) ? rawFiles.map(normalizeFile) : [];
    const skillMd =
      raw?.skillMdContent ??
      raw?.skillMd ??
      raw?.content ??
      (cell?.exists && !raw && detail?.skillMd ? detail.skillMd : null);
    const frontmatter = raw?.frontmatter ?? (raw ? null : detail?.frontmatter ?? null);
    result[rootId] = { root: rootId, cell, status, skillMd, frontmatter, files };
  }

  return result;
}

const STATUS_STYLE: Record<
  SkillCellStatus,
  { label: string; color: string; bg: string }
> = {
  synced: { label: '已同步', color: 'var(--tone-good)', bg: 'var(--tone-good-soft)' },
  drifted: { label: '已漂移', color: 'var(--tone-warn)', bg: 'var(--tone-warn-soft)' },
  symlink: { label: '软链接', color: 'var(--tone-teal)', bg: 'var(--tone-teal-soft)' },
  orphan: { label: '孤岛', color: 'var(--tone-info)', bg: 'var(--tone-info-soft)' },
  broken: { label: '断链', color: 'var(--tone-bad)', bg: 'var(--tone-bad-soft)' },
  missing: { label: '缺失', color: 'var(--text-muted)', bg: 'var(--bg-inset)' },
};

export const SkillDetailDrawer: React.FC<SkillDetailDrawerProps> = ({
  open,
  skillName,
  row,
  onClose,
  onChanged,
}) => {
  const toast = useToast();
  const [tab, setTab] = useState<DrawerTab>('overview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetailResponse | null>(null);

  // Overview tab state
  const [activeRoot, setActiveRoot] = useState<SkillRootId>('agents');
  const [mdViewMode, setMdViewMode] = useState<'render' | 'source'>('render');
  const [selectedFile, setSelectedFile] = useState<string>('SKILL.md');
  const [deleteConfirm, setDeleteConfirm] = useState<SkillRootId | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Diff tab state
  const [diffLeft, setDiffLeft] = useState<SkillRootId>('agents');
  const [diffRight, setDiffRight] = useState<SkillRootId>('gemini');
  const [diffFile, setDiffFile] = useState<string>('SKILL.md');
  const [diffData, setDiffData] = useState<DiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  // Sync tab state
  const [syncSource, setSyncSource] = useState<SkillRootId>('agents');
  const [syncTargets, setSyncTargets] = useState<SkillRootId[]>([]);
  const [syncMode, setSyncMode] = useState<'copy' | 'symlink'>('copy');
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<SkillSyncResponse | null>(null);

  // Edit tab state
  const [editRoot, setEditRoot] = useState<SkillRootId>('agents');
  const [editFilePath, setEditFilePath] = useState<string>('SKILL.md');
  const [editContent, setEditContent] = useState<string>('');
  const [editView, setEditView] = useState<'split' | 'code' | 'preview'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'code' : 'split'
  );
  const [saving, setSaving] = useState(false);

  const detailSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const diffSeqRef = useRef(0);
  const diffAbortRef = useRef<AbortController | null>(null);

  const effectiveRow = detail?.row ?? row;
  const canonicalRoot = effectiveRow?.canonicalRoot ?? detail?.canonicalRoot ?? null;
  const normalized = useMemo(() => normalizeRoots(detail, row), [detail, row]);

  const allFileNames = useMemo(() => {
    const set = new Set<string>(['SKILL.md']);
    for (const rootId of ALL_SKILL_ROOTS) {
      for (const f of normalized[rootId].files) {
        if (f.path && !f.isBinary) set.add(f.path);
      }
    }
    return Array.from(set).sort((a, b) => {
      if (a === 'SKILL.md') return -1;
      if (b === 'SKILL.md') return 1;
      return a.localeCompare(b);
    });
  }, [normalized]);

  const loadDetail = useCallback(async () => {
    if (!skillName) return;
    detailAbortRef.current?.abort();
    const ac = new AbortController();
    detailAbortRef.current = ac;
    const seq = ++detailSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const res = await api.getSkillDetail(skillName, { signal: ac.signal });
      if (seq !== detailSeqRef.current) return;
      setDetail(res);
    } catch (err) {
      if (isAbortError(err) || seq !== detailSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载 Skill 详情失败');
      setDetail(null);
    } finally {
      if (seq === detailSeqRef.current) setLoading(false);
    }
  }, [skillName]);

  useEffect(() => {
    if (!open || !skillName) {
      detailAbortRef.current?.abort();
      diffAbortRef.current?.abort();
      return;
    }
    setTab('overview');
    setSyncResult(null);
    setDiffData(null);
    setDiffError(null);
    setSelectedFile('SKILL.md');
    setMdViewMode('render');
    void loadDetail();
    return () => {
      detailAbortRef.current?.abort();
      diffAbortRef.current?.abort();
    };
  }, [open, skillName, loadDetail]);

  // 初始化默认选中端
  useEffect(() => {
    if (!open) return;
    const presentRoots = ALL_SKILL_ROOTS.filter(
      (r) => normalized[r].cell?.exists || normalized[r].status !== 'missing'
    );
    const preferred =
      (canonicalRoot && presentRoots.includes(canonicalRoot)
        ? canonicalRoot
        : presentRoots[0]) ?? 'agents';

    setActiveRoot(preferred);
    setSyncSource(preferred);
    // 编辑端优先选非软链实体端，避免默认落到 symlink 触发 409
    const preferredEditable =
      (canonicalRoot && !normalized[canonicalRoot].cell?.isSymlink && presentRoots.includes(canonicalRoot)
        ? canonicalRoot
        : presentRoots.find((r) => !normalized[r].cell?.isSymlink)) ?? preferred;
    setEditRoot(preferredEditable);

    const driftedOrMissing = ALL_SKILL_ROOTS.filter(
      (r) => r !== preferred && normalized[r].status !== 'synced'
    );
    setSyncTargets(driftedOrMissing.length > 0 ? driftedOrMissing : ALL_SKILL_ROOTS.filter((r) => r !== preferred));

    setDiffLeft(preferred);
    const second =
      presentRoots.find((r) => r !== preferred && normalized[r].status === 'drifted') ??
      presentRoots.find((r) => r !== preferred) ??
      ALL_SKILL_ROOTS.find((r) => r !== preferred) ??
      'gemini';
    setDiffRight(second);
  }, [open, skillName, canonicalRoot]);

  // 加载 Diff
  const loadDiff = useCallback(async () => {
    if (!skillName || diffLeft === diffRight) {
      diffAbortRef.current?.abort();
      setDiffData(null);
      setDiffError(diffLeft === diffRight ? '请选择两个不同的端进行对比' : null);
      return;
    }
    diffAbortRef.current?.abort();
    const ac = new AbortController();
    diffAbortRef.current = ac;
    const seq = ++diffSeqRef.current;

    setDiffLoading(true);
    setDiffError(null);
    try {
      const res = await api.getSkillDiff(
        skillName,
        diffLeft,
        diffRight,
        diffFile || 'SKILL.md',
        { signal: ac.signal }
      );
      if (seq !== diffSeqRef.current) return;
      setDiffData(res);
    } catch (err) {
      if (isAbortError(err) || seq !== diffSeqRef.current) return;
      setDiffError(err instanceof Error ? err.message : '获取 Diff 失败');
      setDiffData(null);
    } finally {
      if (seq === diffSeqRef.current) setDiffLoading(false);
    }
  }, [skillName, diffLeft, diffRight, diffFile]);

  useEffect(() => {
    if (open && tab === 'diff') {
      loadDiff();
    }
  }, [open, tab, loadDiff]);

  // 同步编辑区内容
  useEffect(() => {
    const target = normalized[editRoot];
    if (!target) return;
    if (editFilePath === 'SKILL.md') {
      setEditContent(target.skillMd ?? '');
    } else {
      const found = target.files.find((f) => f.path === editFilePath);
      setEditContent(found?.content ?? '');
    }
  }, [editRoot, editFilePath, detail, normalized]);

  const handleDeleteRoot = async () => {
    if (!skillName || !deleteConfirm) return;
    setDeleting(true);
    try {
      const res = await api.deleteSkillRoot(skillName, deleteConfirm);
      toast.push(
        `已清理 ${SKILL_ROOT_META[deleteConfirm].label} 端${res?.backupId ? `（备份 ${res.backupId.slice(0, 8)}）` : ''}`,
        'good'
      );
      setDeleteConfirm(null);
      await loadDetail();
      onChanged();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '删除失败', 'bad');
    } finally {
      setDeleting(false);
    }
  };

  const handleSync = async () => {
    if (!skillName || syncTargets.length === 0) return;
    setSyncing(true);
    setSyncResult(null);
    try {
      const res = await api.syncSkill(skillName, {
        sourceRoot: syncSource,
        targetRoots: syncTargets,
        mode: syncMode,
      });
      setSyncResult(res);
      const okCount = res.results.filter((r) => r.ok).length;
      const failCount = res.results.length - okCount;
      toast.push(
        failCount === 0
          ? `同步完成：${okCount} 个目标端已更新`
          : `部分完成：成功 ${okCount}，失败 ${failCount}`,
        failCount === 0 ? 'good' : 'bad'
      );
      await loadDetail();
      onChanged();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '同步失败', 'bad');
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveFile = async () => {
    if (!skillName || !editFilePath.trim()) return;
    setSaving(true);
    try {
      const res = await api.saveSkillFile(skillName, {
        root: editRoot,
        filePath: editFilePath.trim(),
        content: editContent,
      });
      toast.push(
        `已保存 ${SKILL_ROOT_META[editRoot].label}/${editFilePath.trim()}${
          res?.backupId ? `（备份 ${res.backupId.slice(0, 8)}）` : ''
        }`,
        'good'
      );
      await loadDetail();
      onChanged();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '保存失败', 'bad');
    } finally {
      setSaving(false);
    }
  };

  const toggleSyncTarget = (rootId: SkillRootId) => {
    if (rootId === syncSource) return;
    setSyncTargets((prev) =>
      prev.includes(rootId) ? prev.filter((r) => r !== rootId) : [...prev, rootId]
    );
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.push(`已复制${label}`, 'info');
    } catch {
      toast.push('复制失败，请手动选取', 'bad');
    }
  };

  const currentRootData = normalized[activeRoot];
  const currentStatusMeta = STATUS_STYLE[currentRootData.status];
  const activeFileEntry = currentRootData.files.find((f) => f.path === selectedFile);
  const displayedFileContent =
    selectedFile === 'SKILL.md' ? currentRootData.skillMd ?? '' : activeFileEntry?.content ?? null;

  const tabs: Array<{ id: DrawerTab; label: string }> = [
    { id: 'overview', label: '概览与文件' },
    { id: 'diff', label: '双端 Diff' },
    { id: 'sync', label: '一键同步' },
    { id: 'edit', label: '在线编辑' },
  ];

  return (
    <>
      <SlideDrawer
        open={open}
        onClose={onClose}
        eyebrow="SKILL // LIFECYCLE CONTROL"
        title={skillName ?? 'Skill 详情'}
        wide={tab === 'diff'}
        allowExpand
        headerActions={
          <button
            type="button"
            onClick={loadDetail}
            title="刷新详情"
            className="p-1.5 rounded-md border transition-opacity hover:opacity-85"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        }
      >
        {/* 子 Tab 导航 */}
        <div
          className="px-4 sm:px-5 border-b flex items-center gap-1 sticky top-0 z-20 overflow-x-auto no-scrollbar whitespace-nowrap"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-rail)',
          }}
        >
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className="shrink-0 px-3 py-2.5 text-xs font-medium relative transition-colors whitespace-nowrap"
                style={{
                  color: active ? 'var(--signal)' : 'var(--text-secondary)',
                }}
              >
                {t.label}
                {active && (
                  <span
                    className="absolute bottom-0 left-2 right-2 h-0.5 rounded-full"
                    style={{ backgroundColor: 'var(--signal)' }}
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="p-4 sm:p-5 pb-safe space-y-4">
          {error && (
            <div
              className="p-3 rounded-md border text-xs flex items-center gap-2"
              style={{
                borderColor: 'var(--tone-bad)',
                backgroundColor: 'var(--tone-bad-soft)',
                color: 'var(--tone-bad)',
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading && !detail ? (
            <div className="space-y-3">
              <SkeletonBlock className="h-10 w-full" />
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-64 w-full" />
            </div>
          ) : (
            <>
              {/* ─── Tab 1: 概览与文件 ─── */}
              {tab === 'overview' && (
                <div className="space-y-4">
                  {/* 5 端切换胶囊 */}
                  <div className="flex flex-wrap gap-2">
                    {ALL_SKILL_ROOTS.map((rootId) => {
                      const meta = SKILL_ROOT_META[rootId];
                      const rd = normalized[rootId];
                      const st = STATUS_STYLE[rd.status];
                      const selected = activeRoot === rootId;
                      const isCanonical = (row?.canonicalRoot ?? detail?.canonicalRoot) === rootId;
                      return (
                        <button
                          key={rootId}
                          type="button"
                          onClick={() => {
                            setActiveRoot(rootId);
                            setSelectedFile('SKILL.md');
                          }}
                          className="max-w-full min-w-0 px-2.5 sm:px-3 py-1.5 rounded-md border flex items-center gap-2 text-xs transition-all"
                          style={{
                            borderColor: selected ? 'var(--border-accent)' : 'var(--border-hairline)',
                            backgroundColor: selected ? 'var(--signal-soft)' : 'var(--bg-elevated)',
                            color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: st.color }}
                          />
                          <span className="font-medium">{meta.label}</span>
                          {isCanonical && (
                            <span
                              className="font-telemetry text-[9px] px-1 rounded"
                              style={{
                                backgroundColor: 'var(--bg-inset)',
                                color: 'var(--signal)',
                              }}
                            >
                              BASE
                            </span>
                          )}
                          <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {rd.cell?.contentHash ? rd.cell.contentHash.slice(0, 6) : st.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* 当前端元信息卡 */}
                  <div className="tower-inset p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-display-serif text-sm font-semibold">
                            {SKILL_ROOT_META[activeRoot].label} 端
                          </span>
                          <span
                            className="px-2 py-0.5 rounded font-telemetry text-[10px]"
                            style={{
                              backgroundColor: currentStatusMeta.bg,
                              color: currentStatusMeta.color,
                            }}
                          >
                            {currentStatusMeta.label}
                          </span>
                          {currentRootData.cell?.isSymlink && (
                            <span
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-telemetry text-[10px]"
                              style={{
                                backgroundColor: 'var(--tone-teal-soft)',
                                color: 'var(--tone-teal)',
                              }}
                            >
                              <Link2 className="w-3 h-3" />
                              SYMLINK
                            </span>
                          )}
                        </div>
                        {currentRootData.cell?.resolvedPath && (
                          <div className="flex items-start gap-1.5 text-[11px] font-telemetry min-w-0" style={{ color: 'var(--text-secondary)' }}>
                            <FolderOpen className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--text-muted)' }} />
                            <span className="min-w-0 break-all">{shortenPath(currentRootData.cell.resolvedPath, 5)}</span>
                            <button
                              type="button"
                              onClick={() => handleCopyText(currentRootData.cell?.resolvedPath ?? '', '路径')}
                              className="p-0.5 hover:opacity-80 shrink-0"
                              title="复制完整路径"
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                        {currentRootData.cell?.symlinkTarget && (
                          <div className="text-[11px] font-telemetry break-all" style={{ color: 'var(--tone-teal)' }}>
                            → {currentRootData.cell.symlinkTarget}
                          </div>
                        )}
                      </div>

                      {(currentRootData.cell?.exists || currentRootData.status === 'broken') && (
                        <button
                          type="button"
                          onClick={() => setDeleteConfirm(activeRoot)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs transition-opacity hover:opacity-90 shrink-0"
                          style={{
                            borderColor: 'var(--tone-bad)',
                            backgroundColor: 'var(--tone-bad-soft)',
                            color: 'var(--tone-bad)',
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {currentRootData.status === 'broken' ? '清理断链' : '删除此端'}
                        </button>
                      )}
                    </div>

                    <div
                      className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t font-telemetry text-xs"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>SHA-256</div>
                        <div
                          className="mt-0.5 truncate"
                          title={currentRootData.cell?.fullHash ?? ''}
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {currentRootData.cell?.contentHash ? currentRootData.cell.contentHash.slice(0, 12) : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>文件数</div>
                        <div className="mt-0.5">{currentRootData.cell?.fileCount ?? currentRootData.files.length}</div>
                      </div>
                      <div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>总体积</div>
                        <div className="mt-0.5">{formatBytes(currentRootData.cell?.totalBytes)}</div>
                      </div>
                      <div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>最近修改</div>
                        <div className="mt-0.5">{formatDateTime(currentRootData.cell?.updatedAt)}</div>
                      </div>
                    </div>
                  </div>

                  {/* 文件树与正文预览 */}
                  {currentRootData.status === 'missing' ? (
                    <div
                      className="p-8 rounded-md border text-center text-xs"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      该端尚未安装此 Skill，可前往「一键同步」Tab 分发。
                    </div>
                  ) : currentRootData.status === 'broken' ? (
                    <div
                      className="p-5 rounded-md border text-xs flex items-center justify-between gap-3"
                      style={{
                        borderColor: 'var(--tone-bad)',
                        backgroundColor: 'var(--tone-bad-soft)',
                        color: 'var(--tone-bad)',
                      }}
                    >
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>检测到失效符号链接（指向目标不存在），请清理断链或重新同步。</span>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-[200px_1fr] gap-3">
                      {/* 附属文件树 */}
                      <div className="tower-inset p-2.5 space-y-1 max-h-[460px] overflow-y-auto">
                        <div
                          className="px-2 py-1 text-[10px] font-telemetry uppercase tracking-wider"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          文件树
                        </div>
                        {[{ path: 'SKILL.md', size: 0, isBinary: false }, ...currentRootData.files.filter((f) => f.path !== 'SKILL.md')].map((file) => {
                          const active = selectedFile === file.path;
                          return (
                            <button
                              key={file.path}
                              type="button"
                              onClick={() => setSelectedFile(file.path)}
                              className="w-full text-left px-2 py-1.5 rounded text-xs font-telemetry flex items-center justify-between gap-1.5 transition-colors"
                              style={{
                                backgroundColor: active ? 'var(--signal-soft)' : 'transparent',
                                color: active ? 'var(--signal)' : 'var(--text-secondary)',
                              }}
                              title={file.path}
                            >
                              <span className="flex items-center gap-1.5 min-w-0">
                                {file.path === 'SKILL.md' ? (
                                  <FileText className="w-3.5 h-3.5 shrink-0" />
                                ) : (
                                  <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span className="truncate">{file.path}</span>
                              </span>
                              {file.size > 0 && (
                                <span className="text-[10px] shrink-0 opacity-70">
                                  {formatBytes(file.size)}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* 文件内容区 */}
                      <div className="tower-card overflow-hidden flex flex-col min-w-0">
                        <div
                          className="px-3.5 py-2 border-b flex items-center justify-between gap-2"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-elevated)',
                          }}
                        >
                          <span className="font-telemetry text-xs truncate">{selectedFile}</span>
                          {selectedFile.endsWith('.md') && (
                            <div
                              className="inline-flex rounded p-0.5 border"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                backgroundColor: 'var(--bg-inset)',
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => setMdViewMode('render')}
                                className="px-2 py-0.5 rounded text-[11px]"
                                style={{
                                  backgroundColor:
                                    mdViewMode === 'render' ? 'var(--bg-elevated)' : 'transparent',
                                  color:
                                    mdViewMode === 'render'
                                      ? 'var(--text-primary)'
                                      : 'var(--text-muted)',
                                }}
                              >
                                渲染
                              </button>
                              <button
                                type="button"
                                onClick={() => setMdViewMode('source')}
                                className="px-2 py-0.5 rounded text-[11px]"
                                style={{
                                  backgroundColor:
                                    mdViewMode === 'source' ? 'var(--bg-elevated)' : 'transparent',
                                  color:
                                    mdViewMode === 'source'
                                      ? 'var(--text-primary)'
                                      : 'var(--text-muted)',
                                }}
                              >
                                源码
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="p-4 max-h-[420px] overflow-y-auto">
                          {displayedFileContent === null ? (
                            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                              {activeFileEntry?.isBinary
                                ? '二进制文件暂不支持预览。'
                                : '后端未返回该附属文件正文，可前往「双端 Diff」对比或「在线编辑」修改。'}
                            </div>
                          ) : displayedFileContent === '' ? (
                            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                              文件内容为空。
                            </div>
                          ) : selectedFile.endsWith('.md') && mdViewMode === 'render' ? (
                            <SafeMarkdown content={displayedFileContent} />
                          ) : (
                            <pre
                              className="font-telemetry text-xs leading-relaxed whitespace-pre-wrap break-words m-0"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {displayedFileContent}
                            </pre>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Frontmatter 信息 */}
                  {currentRootData.frontmatter &&
                    Object.keys(currentRootData.frontmatter).length > 0 && (
                      <div className="tower-inset p-3.5 space-y-2">
                        <div
                          className="font-telemetry text-[10px] uppercase tracking-wider"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Frontmatter 元数据
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                          {Object.entries(currentRootData.frontmatter).map(([k, v]) => (
                            <div key={k} className="flex gap-2 min-w-0">
                              <span
                                className="font-telemetry shrink-0"
                                style={{ color: 'var(--signal)' }}
                              >
                                {k}:
                              </span>
                              <span
                                className="truncate"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                {typeof v === 'string' ? v : JSON.stringify(v)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                </div>
              )}

              {/* ─── Tab 2: 双端 Diff ─── */}
              {tab === 'diff' && (
                <div className="space-y-3">
                  <div className="tower-inset p-3 flex flex-wrap items-end gap-2.5 sm:gap-3">
                    <div className="w-full sm:w-auto sm:flex-1 sm:min-w-[140px] min-w-0">
                      <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                        Left 端
                      </label>
                      <select
                        value={diffLeft}
                        onChange={(e) => setDiffLeft(e.target.value as SkillRootId)}
                        className="w-full px-2.5 py-1.5 rounded-md border text-xs font-telemetry"
                        style={{
                          borderColor: 'var(--border-strong)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {ALL_SKILL_ROOTS.map((r) => (
                          <option key={r} value={r}>
                            {SKILL_ROOT_META[r].label} ({STATUS_STYLE[normalized[r].status].label})
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setDiffLeft(diffRight);
                        setDiffRight(diffLeft);
                      }}
                      title="互换左右端"
                      className="p-2 rounded-md border transition-opacity hover:opacity-80"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5" />
                    </button>

                    <div className="w-full sm:w-auto sm:flex-1 sm:min-w-[140px] min-w-0">
                      <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                        Right 端
                      </label>
                      <select
                        value={diffRight}
                        onChange={(e) => setDiffRight(e.target.value as SkillRootId)}
                        className="w-full px-2.5 py-1.5 rounded-md border text-xs font-telemetry"
                        style={{
                          borderColor: 'var(--border-strong)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {ALL_SKILL_ROOTS.map((r) => (
                          <option key={r} value={r}>
                            {SKILL_ROOT_META[r].label} ({STATUS_STYLE[normalized[r].status].label})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="w-full sm:w-auto sm:flex-1 sm:min-w-[160px] min-w-0">
                      <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                        对比文件
                      </label>
                      <select
                        value={diffFile}
                        onChange={(e) => setDiffFile(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-md border text-xs font-telemetry"
                        style={{
                          borderColor: 'var(--border-strong)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {allFileNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="button"
                      onClick={loadDiff}
                      disabled={diffLoading}
                      className="px-3 py-1.5 rounded-md text-xs font-medium transition-opacity disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--signal)',
                        color: 'var(--bg-canvas)',
                      }}
                    >
                      {diffLoading ? '计算中…' : '对比'}
                    </button>
                  </div>

                  {diffLoading && <SkeletonBlock className="h-72 w-full" />}
                  {!diffLoading && diffError && (
                    <div
                      className="p-4 rounded-md border text-xs"
                      style={{
                        borderColor: 'var(--tone-warn)',
                        backgroundColor: 'var(--tone-warn-soft)',
                        color: 'var(--tone-warn)',
                      }}
                    >
                      {diffError}
                    </div>
                  )}
                  {!diffLoading && diffData && <SideBySideDiffView diff={diffData} />}
                </div>
              )}

              {/* ─── Tab 3: 一键同步 ─── */}
              {tab === 'sync' && (
                <div className="space-y-4">
                  {/* 备份安全提示 */}
                  <div
                    className="p-3.5 rounded-md border flex items-start gap-2.5 text-xs"
                    style={{
                      borderColor: 'var(--border-accent)',
                      backgroundColor: 'var(--signal-soft)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--signal)' }} />
                    <div>
                      <div className="font-medium">自动备份保护已开启</div>
                      <div className="mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                        同步前将自动备份目标端原始内容至{' '}
                        <code className="font-telemetry px-1 py-0.5 rounded break-all" style={{ backgroundColor: 'var(--bg-inset)', color: 'var(--signal)' }}>
                          ~/.agent-ops/backups
                        </code>
                        ，随时可在「备份与回滚」抽屉一键恢复。
                      </div>
                    </div>
                  </div>

                  {/* 选择基准端 */}
                  <div className="tower-inset p-4 space-y-2.5">
                    <div className="font-telemetry text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      1. 选择基准端 (Source Root)
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {ALL_SKILL_ROOTS.map((r) => {
                        const rd = normalized[r];
                        const usable = rd.status !== 'missing' && rd.status !== 'broken';
                        const active = syncSource === r;
                        return (
                          <button
                            key={r}
                            type="button"
                            disabled={!usable}
                            onClick={() => {
                              setSyncSource(r);
                              setSyncTargets((prev) => prev.filter((x) => x !== r));
                            }}
                            className="px-3 py-1.5 rounded-md border text-xs flex items-center gap-2 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                            style={{
                              borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                              backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-surface)',
                              color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                            }}
                          >
                            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: STATUS_STYLE[rd.status].color }} />
                            <span>{SKILL_ROOT_META[r].label}</span>
                            {row?.canonicalRoot === r && (
                              <span className="font-telemetry text-[9px]" style={{ color: 'var(--signal)' }}>
                                推荐
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 多选目标端 */}
                  <div className="tower-inset p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="font-telemetry text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                        2. 勾选目标端 (Target Roots)
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setSyncTargets(
                              ALL_SKILL_ROOTS.filter(
                                (r) => r !== syncSource && normalized[r].status !== 'synced'
                              )
                            )
                          }
                          className="text-[11px] font-telemetry hover:underline"
                          style={{ color: 'var(--signal)' }}
                        >
                          仅漂移/缺失/断链
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setSyncTargets(ALL_SKILL_ROOTS.filter((r) => r !== syncSource))
                          }
                          className="text-[11px] font-telemetry hover:underline"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          全选其它端
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {ALL_SKILL_ROOTS.filter((r) => r !== syncSource).map((r) => {
                        const checked = syncTargets.includes(r);
                        const st = STATUS_STYLE[normalized[r].status];
                        return (
                          <label
                            key={r}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-md border cursor-pointer text-xs transition-colors"
                            style={{
                              borderColor: checked ? 'var(--border-accent)' : 'var(--border-hairline)',
                              backgroundColor: checked ? 'var(--signal-soft)' : 'var(--bg-surface)',
                            }}
                          >
                            <span className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleSyncTarget(r)}
                                className="accent-[var(--signal)]"
                              />
                              <span className="font-medium">{SKILL_ROOT_META[r].label}</span>
                            </span>
                            <span
                              className="font-telemetry text-[10px] px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: st.bg, color: st.color }}
                            >
                              {st.label}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* 同步模式 */}
                  <div className="tower-inset p-4 space-y-2.5">
                    <div className="font-telemetry text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      3. 同步模式
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {(
                        [
                          {
                            id: 'copy',
                            title: '实体复制 (copy)',
                            desc: '各端保留独立目录副本，互不干扰，适合各工具定制差异。',
                          },
                          {
                            id: 'symlink',
                            title: '符号链接 (symlink)',
                            desc: '目标端软链指向基准端，一处修改五端实时生效。',
                          },
                        ] as const
                      ).map((m) => {
                        const active = syncMode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setSyncMode(m.id)}
                            className="text-left p-3 rounded-md border transition-all"
                            style={{
                              borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                              backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-surface)',
                            }}
                          >
                            <div className="text-xs font-medium flex items-center gap-2">
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{
                                  backgroundColor: active ? 'var(--signal)' : 'var(--text-muted)',
                                }}
                              />
                              {m.title}
                            </div>
                            <p className="text-[11px] mt-1 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                              {m.desc}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={syncing || syncTargets.length === 0}
                      onClick={handleSync}
                      className="w-full sm:w-auto px-4 py-2 rounded-md text-xs font-medium transition-opacity disabled:opacity-45"
                      style={{
                        backgroundColor: 'var(--signal)',
                        color: 'var(--bg-canvas)',
                      }}
                    >
                      {syncing
                        ? '正在备份并同步…'
                        : `同步到 ${syncTargets.length} 个目标端 (${syncMode})`}
                    </button>
                  </div>

                  {syncResult && (
                    <div className="tower-card p-3.5 space-y-2">
                      <div className="font-telemetry text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                        同步执行结果
                      </div>
                      <div className="space-y-1.5">
                        {syncResult.results.map((r) => (
                          <div
                            key={r.targetRoot}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded text-xs"
                            style={{
                              backgroundColor: r.ok ? 'var(--tone-good-soft)' : 'var(--tone-bad-soft)',
                              color: r.ok ? 'var(--tone-good)' : 'var(--tone-bad)',
                            }}
                          >
                            <span className="flex items-center gap-1.5 font-medium">
                              {r.ok ? (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              ) : (
                                <AlertTriangle className="w-3.5 h-3.5" />
                              )}
                              {SKILL_ROOT_META[r.targetRoot].label}
                            </span>
                            <span className="font-telemetry text-[11px] break-all min-w-0">
                              {r.ok
                                ? r.backupId
                                  ? `backupId: ${r.backupId}`
                                  : '同步成功（无旧版备份）'
                                : r.error ?? '同步失败'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ─── Tab 4: 在线编辑 ─── */}
              {tab === 'edit' && (
                <div className="space-y-3">
                  <div className="tower-inset p-3 flex flex-wrap items-end gap-2.5 sm:gap-3">
                    <div className="w-full sm:w-auto sm:min-w-[140px] min-w-0">
                      <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                        目标端
                      </label>
                      <select
                        value={editRoot}
                        onChange={(e) => setEditRoot(e.target.value as SkillRootId)}
                        className="w-full px-2.5 py-1.5 rounded-md border text-xs font-telemetry"
                        style={{
                          borderColor: 'var(--border-strong)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {ALL_SKILL_ROOTS.map((r) => (
                          <option key={r} value={r}>
                            {SKILL_ROOT_META[r].label} ({STATUS_STYLE[normalized[r].status].label})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="w-full sm:w-auto sm:flex-1 sm:min-w-[180px] min-w-0">
                      <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                        文件路径（相对 Skill 目录）
                      </label>
                      <input
                        type="text"
                        list="skill-edit-files"
                        value={editFilePath}
                        onChange={(e) => setEditFilePath(e.target.value)}
                        placeholder="SKILL.md"
                        className="w-full px-2.5 py-1.5 rounded-md border text-xs font-telemetry"
                        style={{
                          borderColor: 'var(--border-strong)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <datalist id="skill-edit-files">
                        {allFileNames.map((f) => (
                          <option key={f} value={f} />
                        ))}
                      </datalist>
                    </div>

                    <div
                      className="inline-flex rounded-md p-0.5 border shrink-0"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-surface)',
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
                          onClick={() => setEditView(v.id)}
                          className={`px-2.5 py-1 rounded text-[11px] whitespace-nowrap ${
                            v.id === 'split' ? 'hidden lg:inline-block' : ''
                          }`}
                          style={{
                            backgroundColor: editView === v.id ? 'var(--bg-elevated)' : 'transparent',
                            color: editView === v.id ? 'var(--text-primary)' : 'var(--text-muted)',
                          }}
                        >
                          {v.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {normalized[editRoot].cell?.isSymlink && (
                    <div
                      className="px-3.5 py-2.5 rounded-md border text-xs flex flex-wrap items-center justify-between gap-2"
                      style={{
                        borderColor: 'var(--border-accent)',
                        backgroundColor: 'var(--tone-warn-soft)',
                        color: 'var(--tone-warn)',
                      }}
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <Link2 className="w-4 h-4 shrink-0 mt-0.5" />
                        <span className="leading-relaxed">
                          当前端为符号链接（指向{' '}
                          <code className="font-telemetry text-[11px]">
                            {normalized[editRoot].cell?.symlinkTarget ?? '目标目录'}
                          </code>
                          ），后端已开启只读保护（409 CONFLICT）禁止直接覆写软链。请切换到实体基准端编辑，或先在「一键同步」以 Copy 模式转为独立副本。
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        {canonicalRoot && !normalized[canonicalRoot].cell?.isSymlink && (
                          <button
                            type="button"
                            onClick={() => setEditRoot(canonicalRoot)}
                            className="px-2.5 py-1 rounded border text-[11px] font-medium"
                            style={{
                              borderColor: 'var(--border-accent)',
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--signal)',
                            }}
                          >
                            切到基准端 ({SKILL_ROOT_META[canonicalRoot].label})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setTab('sync')}
                          className="px-2.5 py-1 rounded border text-[11px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          去 Copy 同步
                        </button>
                      </div>
                    </div>
                  )}

                  <div
                    className={`grid gap-3 ${
                      editView === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
                    }`}
                  >
                    {editView !== 'preview' && (
                      <textarea
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        readOnly={Boolean(normalized[editRoot].cell?.isSymlink)}
                        spellCheck={false}
                        className="w-full h-[420px] p-3.5 rounded-md border font-telemetry text-xs leading-relaxed resize-y focus:outline-none read-only:opacity-70"
                        style={{
                          borderColor: 'var(--border-strong)',
                          backgroundColor: 'var(--bg-inset)',
                          color: 'var(--text-primary)',
                        }}
                        placeholder="在此编辑 Skill 内容…"
                      />
                    )}
                    {editView !== 'code' && (
                      <div
                        className="h-[420px] overflow-y-auto p-4 rounded-md border"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-surface)',
                        }}
                      >
                        <SafeMarkdown content={editContent || '*暂无内容预览*'} />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-1">
                    <span className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                      {normalized[editRoot].cell?.isSymlink
                        ? '软链接端已禁用直接保存，请切至实体端编辑'
                        : '保存时将自动备份旧版至备份目录'}
                    </span>
                    <button
                      type="button"
                      disabled={
                        saving ||
                        !editFilePath.trim() ||
                        Boolean(normalized[editRoot].cell?.isSymlink)
                      }
                      onClick={handleSaveFile}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium transition-opacity disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
                      style={{
                        backgroundColor: 'var(--signal)',
                        color: 'var(--bg-canvas)',
                      }}
                    >
                      <Save className="w-3.5 h-3.5" />
                      {saving ? '保存中…' : '保存并备份旧版'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </SlideDrawer>

      <ConfirmDialog
        open={deleteConfirm !== null}
        danger
        busy={deleting}
        title={
          deleteConfirm
            ? currentRootData.status === 'broken'
              ? `清理 ${SKILL_ROOT_META[deleteConfirm].label} 端断链？`
              : `删除 ${SKILL_ROOT_META[deleteConfirm].label} 端的 ${skillName}？`
            : ''
        }
        description="执行前将自动创建完整备份至 ~/.agent-ops/backups，误删后可随时在「备份与回滚」抽屉一键还原。"
        confirmLabel="确认删除"
        onCancel={() => setDeleteConfirm(null)}
        onConfirm={handleDeleteRoot}
      />
    </>
  );
};
