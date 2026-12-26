import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  History,
  Layers,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes, shortenPath } from '../lib/format';
import { ALL_SKILL_ROOTS, SKILL_ROOT_META } from '../lib/theme';
import type {
  SkillCell,
  SkillCellStatus,
  SkillMatrixResponse,
  SkillMatrixRow,
  SkillRootId,
  SkillRootInfo,
  SkillsFilterPreset,
} from '../types/contracts';
import {
  EmptyState,
  SkeletonBlock,
  TelemetryEyebrow,
  useToast,
} from '../components/common/Primitives';
import { SkillDetailDrawer } from '../components/skills/SkillDetailDrawer';
import { SkillCreateModal } from '../components/skills/SkillCreateModal';
import { BackupDrawer } from '../components/skills/BackupDrawer';

export interface SkillsMatrixPageProps {
  preset?: SkillsFilterPreset | null;
  onConsumePreset?: () => void;
  onAssetChanged?: () => void;
}

type StatusFilter = 'all' | 'drifted' | 'broken' | 'orphan' | 'healthy';

/** 纯 SVG 几何图元：全部带自适应 viewBox="0 0 24 24" 零裁切 */
const CellGlyph: React.FC<{ status: SkillCellStatus; size?: number }> = ({
  status,
  size = 18,
}) => {
  switch (status) {
    case 'synced':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="7" fill="var(--tone-good)" />
          <circle cx="12" cy="12" r="9.5" fill="none" stroke="var(--tone-good)" strokeOpacity="0.28" strokeWidth="1.5" />
        </svg>
      );
    case 'drifted':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
          <circle
            cx="12"
            cy="12"
            r="9.2"
            fill="none"
            stroke="var(--tone-warn)"
            strokeWidth="1.7"
            className="animate-pulse-ring"
            style={{ transformOrigin: '12px 12px' }}
          />
          <circle cx="12" cy="12" r="4.6" fill="var(--tone-warn)" />
        </svg>
      );
    case 'symlink':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
          <rect
            x="3.5"
            y="8.5"
            width="9.5"
            height="7"
            rx="3.5"
            fill="none"
            stroke="var(--tone-teal)"
            strokeWidth="2"
          />
          <rect
            x="11"
            y="8.5"
            width="9.5"
            height="7"
            rx="3.5"
            fill="none"
            stroke="var(--tone-teal)"
            strokeWidth="2"
          />
        </svg>
      );
    case 'orphan':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
          <polygon
            points="12,3.5 20.5,12 12,20.5 3.5,12"
            fill="var(--tone-info-soft)"
            stroke="var(--tone-info)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'broken':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
          <circle
            cx="12"
            cy="12"
            r="9"
            fill="var(--tone-bad-soft)"
            stroke="var(--tone-bad)"
            strokeWidth="1.6"
          />
          <line x1="8" y1="8" x2="16" y2="16" stroke="var(--tone-bad)" strokeWidth="2.1" strokeLinecap="round" />
          <line x1="16" y1="8" x2="8" y2="16" stroke="var(--tone-bad)" strokeWidth="2.1" strokeLinecap="round" />
        </svg>
      );
    case 'missing':
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
          <line x1="7" y1="12" x2="17" y2="12" stroke="var(--text-muted)" strokeOpacity="0.55" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
  }
};

const LEGEND_ITEMS: Array<{ status: SkillCellStatus; label: string; desc: string }> = [
  { status: 'synced', label: '已同步', desc: '与基准哈希一致' },
  { status: 'drifted', label: '漂移', desc: '内容哈希分叉' },
  { status: 'symlink', label: '软链接', desc: '符号链接映射' },
  { status: 'orphan', label: '孤岛', desc: '仅单端存在' },
  { status: 'broken', label: '断链', desc: '软链目标失效' },
  { status: 'missing', label: '缺失', desc: '该端未安装' },
];

const OVERALL_META: Record<
  SkillMatrixRow['overallStatus'],
  { label: string; color: string; bg: string }
> = {
  healthy: { label: '健康', color: 'var(--tone-good)', bg: 'var(--tone-good-soft)' },
  drifted: { label: '漂移', color: 'var(--tone-warn)', bg: 'var(--tone-warn-soft)' },
  orphan: { label: '孤岛', color: 'var(--tone-info)', bg: 'var(--tone-info-soft)' },
  broken: { label: '含断链', color: 'var(--tone-bad)', bg: 'var(--tone-bad-soft)' },
};

const ROOT_MOBILE_CODE: Record<SkillRootId, string> = {
  agents: 'AG',
  gemini: 'GM',
  claude: 'CL',
  opencode: 'OC',
  dsh: 'DS',
};

const CELL_SHORT_LABEL: Record<SkillCellStatus, string> = {
  synced: '同步',
  drifted: '漂移',
  symlink: '软链',
  orphan: '孤岛',
  broken: '断链',
  missing: '缺失',
};

function buildTooltipText(row: SkillMatrixRow, cell: SkillCell | undefined): string {
  if (!cell) return `${row.name} · 未知状态`;
  const rootLabel = SKILL_ROOT_META[cell.root]?.label ?? cell.root;
  const parts = [`${row.name} @ ${rootLabel} [${cell.status}]`];
  if (cell.resolvedPath) parts.push(`路径: ${cell.resolvedPath}`);
  if (cell.symlinkTarget) parts.push(`软链 -> ${cell.symlinkTarget}`);
  if (cell.contentHash) parts.push(`Hash: ${cell.fullHash ?? cell.contentHash}`);
  if (cell.exists) parts.push(`${cell.fileCount} 个文件 · ${formatBytes(cell.totalBytes)}`);
  return parts.join('\n');
}

export const SkillsMatrixPage: React.FC<SkillsMatrixPageProps> = ({
  preset,
  onConsumePreset,
  onAssetChanged,
}) => {
  const toast = useToast();
  const [matrix, setMatrix] = useState<SkillMatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');

  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);

  const loadMatrix = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await api.getSkillsMatrix();
      setMatrix(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 5 端 Skill 矩阵失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMatrix();
  }, [loadMatrix]);

  // 响应外部深链接 preset
  useEffect(() => {
    if (!preset) return;
    if (preset.status) {
      setStatusFilter(preset.status);
    }
    if (preset.openSkillName) {
      setSelectedSkill(preset.openSkillName);
    }
    onConsumePreset?.();
  }, [preset, onConsumePreset]);

  const rows = useMemo(() => (Array.isArray(matrix?.rows) ? matrix.rows : []), [matrix]);

  const rootInfoMap = useMemo(() => {
    const map = {} as Partial<Record<string, SkillRootInfo>>;
    for (const r of matrix?.roots ?? []) {
      map[r.id] = r;
    }
    return map;
  }, [matrix]);

  const counts = useMemo(() => {
    if (matrix?.summary) {
      return {
        all: matrix.summary.totalSkills,
        drifted: matrix.summary.drifted,
        broken: matrix.summary.hasBroken,
        orphan: matrix.summary.orphan,
        healthy: matrix.summary.healthy,
      };
    }
    return {
      all: rows.length,
      drifted: rows.filter((r) => r.overallStatus === 'drifted').length,
      broken: rows.filter((r) => r.overallStatus === 'broken').length,
      orphan: rows.filter((r) => r.overallStatus === 'orphan').length,
      healthy: rows.filter((r) => r.overallStatus === 'healthy').length,
    };
  }, [matrix, rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter !== 'all' && row.overallStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        (row.description ?? '').toLowerCase().includes(q)
      );
    });
  }, [rows, statusFilter, search]);

  const selectedRow = useMemo(
    () => rows.find((r) => r.name === selectedSkill) ?? null,
    [rows, selectedSkill]
  );

  const handleAssetUpdated = useCallback(() => {
    loadMatrix(true);
    onAssetChanged?.();
  }, [loadMatrix, onAssetChanged]);

  const filterCapsules: Array<{ id: StatusFilter; label: string; count: number; color: string }> = [
    { id: 'all', label: '全部', count: counts.all, color: 'var(--text-primary)' },
    { id: 'drifted', label: '漂移', count: counts.drifted, color: 'var(--tone-warn)' },
    { id: 'broken', label: '含断链', count: counts.broken, color: 'var(--tone-bad)' },
    { id: 'orphan', label: '孤岛', count: counts.orphan, color: 'var(--tone-info)' },
    { id: 'healthy', label: '健康', count: counts.healthy, color: 'var(--tone-good)' },
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-5 pb-12 space-y-5 min-w-0 animate-reveal">
      {/* 页头 */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <TelemetryEyebrow accent>03 // 5-Root Skill Matrix</TelemetryEyebrow>
          <h1 className="font-display-serif text-2xl font-semibold tracking-tight">
            五端 Skill 几何矩阵
          </h1>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            实时监测 Agents / Gemini / Claude / OpenCode / DSH 之间的哈希漂移、软链映射与断链资产。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              loadMatrix();
              toast.push('已重新扫描 5 端 Skill 目录', 'info');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs transition-opacity hover:opacity-85"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <button
            type="button"
            onClick={() => setBackupOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs transition-opacity hover:opacity-85"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
            }}
          >
            <History className="w-3.5 h-3.5" style={{ color: 'var(--signal)' }} />
            备份与回滚
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium transition-opacity hover:opacity-90"
            style={{
              backgroundColor: 'var(--signal)',
              color: 'var(--bg-canvas)',
            }}
          >
            <Plus className="w-3.5 h-3.5" />
            新建 Skill
          </button>
        </div>
      </div>

      {/* 状态胶囊 + 搜索 */}
      <div className="tower-card p-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="w-full md:w-auto min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar whitespace-nowrap md:flex-wrap">
          {filterCapsules.map((cap) => {
            const active = statusFilter === cap.id;
            return (
              <button
                key={cap.id}
                type="button"
                onClick={() => setStatusFilter(cap.id)}
                className="shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs transition-all"
                style={{
                  borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                  backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-inset)',
                  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                }}
              >
                <span>{cap.label}</span>
                <span
                  className="font-telemetry text-[11px] font-medium"
                  style={{ color: cap.count > 0 || cap.id === 'all' ? cap.color : 'var(--text-muted)' }}
                >
                  {cap.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-auto min-w-0 md:min-w-[220px] md:flex-1 md:max-w-xs">
          <Search
            className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--text-muted)' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 Skill 名称或描述…"
            className="w-full pl-8 pr-3 py-1.5 rounded-md border text-xs focus:outline-none"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-inset)',
              color: 'var(--text-primary)',
            }}
          />
        </div>
      </div>

      {/* 几何图例条 */}
      <div className="tower-inset px-4 py-2.5 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px]">
        <span className="font-telemetry text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          图例
        </span>
        {LEGEND_ITEMS.map((item) => (
          <span key={item.status} className="inline-flex items-center gap-1.5">
            <CellGlyph status={item.status} size={15} />
            <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
              {item.label}
            </span>
            <span style={{ color: 'var(--text-muted)' }}>{item.desc}</span>
          </span>
        ))}
        {matrix?.summary?.brokenCells ? (
          <span className="ml-auto font-telemetry text-[10px]" style={{ color: 'var(--tone-bad)' }}>
            共 {matrix.summary.brokenCells} 个断链单元格
          </span>
        ) : null}
      </div>

      {error && (
        <div
          className="p-3.5 rounded-md border text-xs"
          style={{
            borderColor: 'var(--tone-bad)',
            backgroundColor: 'var(--tone-bad-soft)',
            color: 'var(--tone-bad)',
          }}
        >
          {error}
        </div>
      )}

      {/* 五端棋盘矩阵 */}
      <div className="tower-card overflow-hidden">
        {loading && !matrix ? (
          <div className="p-5 space-y-2.5">
            {Array.from({ length: 8 }).map((_, i) => (
              <SkeletonBlock key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : filteredRows.length === 0 ? (
          <EmptyState
            icon={<Layers className="w-5 h-5" />}
            title="未找到匹配的 Skill"
            description={
              search || statusFilter !== 'all'
                ? '可尝试清空搜索词或切换回「全部」状态查看。'
                : '当前 5 端目录中尚未检测到任何 Skill，点击「新建 Skill」开始创建。'
            }
          />
        ) : (
          <>
            {/* 移动端 Skill 卡片流 */}
            <div className="block md:hidden divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {filteredRows.map((row) => {
                const om = OVERALL_META[row.overallStatus];
                return (
                  <button
                    key={row.name}
                    type="button"
                    onClick={() => setSelectedSkill(row.name)}
                    className="w-full text-left p-3.5 space-y-2.5 transition-colors hover:bg-[var(--bg-elevated)] active:bg-[var(--bg-elevated)]"
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="font-display-serif text-sm font-semibold truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {row.name}
                          </span>
                          <span
                            className="font-telemetry text-[9px] px-1 py-0.5 rounded shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-inset)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            {row.presentCount}/5
                          </span>
                        </div>
                        <p
                          className="text-[11px] leading-relaxed line-clamp-2"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {row.description || '暂无描述'}
                        </p>
                      </div>
                      <span
                        className="shrink-0 inline-block px-2 py-0.5 rounded font-telemetry text-[10px]"
                        style={{ backgroundColor: om.bg, color: om.color }}
                      >
                        {om.label}
                      </span>
                    </div>

                    <div className="grid grid-cols-5 gap-1.5">
                      {ALL_SKILL_ROOTS.map((rootId) => {
                        const cell = row.cells?.[rootId];
                        const status: SkillCellStatus = cell?.status ?? 'missing';
                        const isCanonical = row.canonicalRoot === rootId;
                        return (
                          <div
                            key={rootId}
                            className="min-w-0 py-1.5 px-1 rounded-md border flex flex-col items-center justify-center gap-1"
                            style={{
                              borderColor: isCanonical
                                ? 'var(--border-accent)'
                                : status === 'drifted'
                                  ? 'rgba(229, 154, 60, 0.35)'
                                  : status === 'broken'
                                    ? 'rgba(224, 93, 77, 0.4)'
                                    : 'var(--border-hairline)',
                              backgroundColor:
                                status === 'missing' ? 'var(--bg-inset)' : 'var(--bg-surface)',
                            }}
                          >
                            <span
                              className="font-telemetry text-[9px] font-medium leading-none"
                              style={{
                                color: isCanonical ? 'var(--signal)' : 'var(--text-secondary)',
                              }}
                            >
                              {ROOT_MOBILE_CODE[rootId]}
                            </span>
                            <CellGlyph status={status} size={14} />
                            <span
                              className="text-[9px] leading-none whitespace-nowrap"
                              style={{
                                color:
                                  status === 'missing'
                                    ? 'var(--text-muted)'
                                    : status === 'broken'
                                      ? 'var(--tone-bad)'
                                      : status === 'drifted'
                                        ? 'var(--tone-warn)'
                                        : 'var(--text-secondary)',
                              }}
                            >
                              {CELL_SHORT_LABEL[status]}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* 桌面端 5×N 几何符号热力棋盘宽表 */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full border-collapse min-w-[780px]">
              <thead>
                <tr
                  className="border-b text-left"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--bg-rail)',
                  }}
                >
                  <th className="py-3 px-4 font-telemetry text-[10px] uppercase tracking-wider min-w-[240px]" style={{ color: 'var(--text-muted)' }}>
                    Skill 资产 ({filteredRows.length})
                  </th>
                  <th className="py-3 px-3 font-telemetry text-[10px] uppercase tracking-wider w-[90px] text-center" style={{ color: 'var(--text-muted)' }}>
                    状态
                  </th>
                  {ALL_SKILL_ROOTS.map((rootId) => {
                    const meta = SKILL_ROOT_META[rootId];
                    const info = rootInfoMap[rootId];
                    return (
                      <th
                        key={rootId}
                        className="py-3 px-2 text-center w-[112px]"
                        title={info?.path ?? meta.label}
                      >
                        <div className="inline-flex items-center gap-1.5 justify-center">
                          <span
                            className="w-1.5 h-1.5 rounded-full"
                            style={{ backgroundColor: meta.colorVar }}
                          />
                          <span className="font-telemetry text-[11px] font-medium" style={{ color: 'var(--text-primary)' }}>
                            {meta.label}
                          </span>
                        </div>
                        <div className="font-telemetry text-[9px] mt-0.5 flex items-center justify-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                          <span>{info ? `${info.totalSkills}项` : '—'}</span>
                          {info?.brokenCount ? (
                            <span style={{ color: 'var(--tone-bad)' }}>{info.brokenCount}断</span>
                          ) : null}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => {
                  const om = OVERALL_META[row.overallStatus];
                  return (
                    <tr
                      key={row.name}
                      onClick={() => setSelectedSkill(row.name)}
                      className="border-b cursor-pointer transition-colors hover:bg-[var(--bg-elevated)]"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="py-2.5 px-4 max-w-[320px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-telemetry text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                            {row.name}
                          </span>
                          <span
                            className="font-telemetry text-[9px] px-1 py-0.5 rounded shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-inset)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            {row.presentCount}/5
                          </span>
                        </div>
                        <div
                          className="text-[11px] truncate mt-0.5"
                          style={{ color: 'var(--text-secondary)' }}
                          title={row.description}
                        >
                          {row.description || '暂无描述'}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-center">
                        <span
                          className="inline-block px-2 py-0.5 rounded font-telemetry text-[10px]"
                          style={{ backgroundColor: om.bg, color: om.color }}
                        >
                          {om.label}
                        </span>
                      </td>

                      {ALL_SKILL_ROOTS.map((rootId) => {
                        const cell = row.cells?.[rootId];
                        const status: SkillCellStatus = cell?.status ?? 'missing';
                        const isCanonical = row.canonicalRoot === rootId;
                        const subLabel = cell?.contentHash
                          ? cell.contentHash.slice(0, 6)
                          : status === 'symlink'
                            ? 'LINK'
                            : status === 'broken'
                              ? 'BROKEN'
                              : '—';

                        return (
                          <td
                            key={rootId}
                            className="py-2 px-2 text-center align-middle"
                            title={buildTooltipText(row, cell)}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedSkill(row.name);
                            }}
                          >
                            <div
                              className="mx-auto w-[90px] py-1.5 px-1 rounded-md border flex flex-col items-center justify-center gap-0.5 transition-all hover:scale-[1.03]"
                              style={{
                                borderColor: isCanonical
                                  ? 'var(--border-accent)'
                                  : status === 'drifted'
                                    ? 'rgba(229, 154, 60, 0.35)'
                                    : status === 'broken'
                                      ? 'rgba(224, 93, 77, 0.4)'
                                      : 'var(--border-hairline)',
                                backgroundColor:
                                  status === 'missing' ? 'var(--bg-inset)' : 'var(--bg-surface)',
                              }}
                            >
                              <CellGlyph status={status} size={17} />
                              <span
                                className="font-telemetry text-[9px] leading-none tracking-tight"
                                style={{
                                  color:
                                    status === 'missing'
                                      ? 'var(--text-muted)'
                                      : status === 'broken'
                                        ? 'var(--tone-bad)'
                                        : 'var(--text-secondary)',
                                }}
                              >
                                {subLabel}
                              </span>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </>
        )}
      </div>

      {/* 底部 5 端目录路径速览 */}
      {matrix?.roots && matrix.roots.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {matrix.roots.map((r) => (
            <div
              key={r.id}
              className="tower-inset px-3 py-2 text-[11px] space-y-0.5 min-w-0"
              title={r.path}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-medium truncate">{r.label}</span>
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    backgroundColor: r.exists ? 'var(--tone-good)' : 'var(--text-muted)',
                  }}
                />
              </div>
              <div className="font-telemetry text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                {shortenPath(r.path, 3)}
              </div>
            </div>
          ))}
        </div>
      )}

      <SkillDetailDrawer
        open={selectedSkill !== null}
        skillName={selectedSkill}
        row={selectedRow}
        onClose={() => setSelectedSkill(null)}
        onChanged={handleAssetUpdated}
      />

      <SkillCreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(name) => {
          setCreateOpen(false);
          handleAssetUpdated();
          setSelectedSkill(name);
        }}
      />

      <BackupDrawer
        open={backupOpen}
        onClose={() => setBackupOpen(false)}
        onRolledBack={handleAssetUpdated}
      />
    </div>
  );
};
