import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  History,
  Link2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatDateTime, formatRelativeTime } from '../../lib/format';
import { SKILL_ROOT_META } from '../../lib/theme';
import type { BackupRecord } from '../../types/contracts';
import {
  ConfirmDialog,
  EmptyState,
  SkeletonBlock,
  SlideDrawer,
  useToast,
} from '../common/Primitives';

export interface BackupDrawerProps {
  open: boolean;
  skillFilter?: string | null;
  onClose: () => void;
  onRolledBack: () => void;
}

const ACTION_META: Record<
  BackupRecord['action'],
  { label: string; color: string; bg: string }
> = {
  sync: { label: 'SYNC', color: 'var(--tone-warn)', bg: 'var(--tone-warn-soft)' },
  edit: { label: 'EDIT', color: 'var(--tone-info)', bg: 'var(--tone-info-soft)' },
  create: { label: 'CREATE', color: 'var(--tone-good)', bg: 'var(--tone-good-soft)' },
  delete: { label: 'DELETE', color: 'var(--tone-bad)', bg: 'var(--tone-bad-soft)' },
  rollback: { label: 'ROLLBACK', color: 'var(--tone-teal)', bg: 'var(--tone-teal-soft)' },
};

const ACTION_FILTERS: Array<'all' | BackupRecord['action']> = [
  'all',
  'sync',
  'edit',
  'create',
  'delete',
  'rollback',
];

export const BackupDrawer: React.FC<BackupDrawerProps> = ({
  open,
  skillFilter = null,
  onClose,
  onRolledBack,
}) => {
  const toast = useToast();
  const [records, setRecords] = useState<BackupRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState<'all' | BackupRecord['action']>('all');
  const [confirmTarget, setConfirmTarget] = useState<BackupRecord | null>(null);
  const [rollingBack, setRollingBack] = useState(false);
  const [backupDirLabel, setBackupDirLabel] = useState<string>('~/.agent-ops/backups');

  useEffect(() => {
    if (!open) return;
    api
      .getHealth()
      .then((h) => {
        if (h?.dataDir) {
          const base = h.dataDir.replace(/\/+$/, '');
          setBackupDirLabel(`${base}/backups`);
        }
      })
      .catch(() => {
        // 保留默认回退路径
      });
  }, [open]);

  const loadBackups = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getBackups({
        skill: skillFilter || undefined,
        limit: 80,
      });
      const list = Array.isArray(res) ? res : (res?.items ?? res?.backups ?? []);
      setRecords(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取备份记录失败');
    } finally {
      setLoading(false);
    }
  }, [skillFilter]);

  useEffect(() => {
    if (open) {
      loadBackups();
    }
  }, [open, loadBackups]);

  const filtered = useMemo(() => {
    if (actionFilter === 'all') return records;
    return records.filter((r) => r.action === actionFilter);
  }, [records, actionFilter]);

  const handleRollback = async () => {
    if (!confirmTarget) return;
    setRollingBack(true);
    try {
      const res = await api.rollbackBackup(confirmTarget.id);
      const restored = res?.restoredBackup;
      const safetyNote = res?.safetyBackupId ? `（安全快照 ${res.safetyBackupId.slice(0, 10)}）` : '';
      toast.push(
        `已回滚 ${restored?.skillName ?? confirmTarget.skillName} (${restored?.targetRoot ?? confirmTarget.targetRoot})${safetyNote}`,
        'good'
      );
      setConfirmTarget(null);
      await loadBackups();
      onRolledBack();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '回滚失败', 'bad');
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <>
      <SlideDrawer
        open={open}
        onClose={onClose}
        allowExpand
        eyebrow={`BACKUP // ${backupDirLabel}`}
        title={skillFilter ? `备份与回滚 · ${skillFilter}` : '备份与一键回滚时间线'}
        headerActions={
          <button
            type="button"
            onClick={loadBackups}
            title="刷新备份列表"
            className="p-1.5 rounded-md border hover:opacity-80"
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
        <div className="p-5 space-y-4">
          {/* 动作筛选胶囊 */}
          <div className="flex flex-wrap items-center gap-1.5">
            {ACTION_FILTERS.map((f) => {
              const active = actionFilter === f;
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => setActionFilter(f)}
                  className="px-2.5 py-1 rounded-md border font-telemetry text-[11px] uppercase transition-colors"
                  style={{
                    borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                    backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-elevated)',
                    color: active ? 'var(--signal)' : 'var(--text-secondary)',
                  }}
                >
                  {f === 'all' ? `ALL (${records.length})` : f}
                </button>
              );
            })}
          </div>

          {error && (
            <div
              className="p-3 rounded-md border text-xs"
              style={{
                borderColor: 'var(--tone-bad)',
                backgroundColor: 'var(--tone-bad-soft)',
                color: 'var(--tone-bad)',
              }}
            >
              {error}
            </div>
          )}

          {loading && records.length === 0 ? (
            <div className="space-y-3">
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<History className="w-5 h-5" />}
              title="暂无匹配的备份记录"
              description="每次执行 Skill 同步、在线编辑、新建或删除前，系统都会在此留下可一键回滚的快照。"
            />
          ) : (
            <div className="relative pl-5 space-y-3">
              <div
                className="absolute left-[7px] top-2 bottom-2 w-px"
                style={{ backgroundColor: 'var(--border-strong)' }}
              />
              {filtered.map((rec) => {
                const am = ACTION_META[rec.action] ?? ACTION_META.sync;
                const restored = Boolean(rec.restoredAt);
                const rootMeta = SKILL_ROOT_META[rec.targetRoot];
                return (
                  <div key={rec.id} className="relative tower-inset p-3.5 space-y-2">
                    <span
                      className="absolute -left-[19px] top-4 w-2.5 h-2.5 rounded-full border-2"
                      style={{
                        borderColor: 'var(--bg-surface)',
                        backgroundColor: restored ? 'var(--tone-good)' : am.color,
                      }}
                    />

                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className="px-1.5 py-0.5 rounded font-telemetry text-[10px] font-medium"
                            style={{ backgroundColor: am.bg, color: am.color }}
                          >
                            {am.label}
                          </span>
                          <span className="font-display-serif text-sm font-semibold">
                            {rec.skillName}
                          </span>
                          <span
                            className="px-1.5 py-0.5 rounded border font-telemetry text-[10px]"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              backgroundColor: 'var(--bg-elevated)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {rootMeta?.label ?? rec.targetRoot}
                          </span>
                          {restored && (
                            <span
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-telemetry text-[10px]"
                              style={{
                                backgroundColor: 'var(--tone-good-soft)',
                                color: 'var(--tone-good)',
                              }}
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              已回滚
                            </span>
                          )}
                        </div>
                        <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                          {rec.summary}
                        </p>
                      </div>

                      {!restored && (
                        <button
                          type="button"
                          onClick={() => setConfirmTarget(rec)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-[11px] font-medium transition-colors shrink-0 hover:opacity-90"
                          style={{
                            borderColor: 'var(--border-accent)',
                            backgroundColor: 'var(--signal-soft)',
                            color: 'var(--signal)',
                          }}
                        >
                          <RotateCcw className="w-3 h-3" />
                          一键回滚
                        </button>
                      )}
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-2 border-t font-telemetry text-[10px]"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
                    >
                      <span>ID: {rec.id.slice(0, 10)}</span>
                      <span>
                        原状态:{' '}
                        <span style={{ color: 'var(--text-secondary)' }}>
                          {rec.hadPrevious ? rec.previousKind : 'none'}
                        </span>
                      </span>
                      {rec.previousHash && (
                        <span>Hash: {rec.previousHash.slice(0, 8)}</span>
                      )}
                      {rec.previousSymlink && (
                        <span className="inline-flex items-center gap-1" style={{ color: 'var(--tone-teal)' }}>
                          <Link2 className="w-3 h-3" />
                          {rec.previousSymlink}
                        </span>
                      )}
                      <span className="ml-auto" title={formatDateTime(rec.createdAt)}>
                        {formatRelativeTime(rec.createdAt)} · {formatDateTime(rec.createdAt)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SlideDrawer>

      <ConfirmDialog
        open={confirmTarget !== null}
        busy={rollingBack}
        title={
          confirmTarget
            ? `确认回滚 ${confirmTarget.skillName} (${SKILL_ROOT_META[confirmTarget.targetRoot]?.label ?? confirmTarget.targetRoot})？`
            : ''
        }
        description={
          confirmTarget
            ? `将把目标路径恢复至 ${formatDateTime(confirmTarget.createdAt)} 之前的快照状态（原类型：${
                confirmTarget.hadPrevious ? confirmTarget.previousKind : '不存在'
              }）。`
            : ''
        }
        confirmLabel="执行回滚"
        onCancel={() => setConfirmTarget(null)}
        onConfirm={handleRollback}
      />
    </>
  );
};
