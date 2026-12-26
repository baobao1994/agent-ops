import React, { useMemo, useState } from 'react';
import { Columns2, Rows3, CheckCircle2 } from 'lucide-react';
import type { DiffLine, DiffResponse } from '../../types/contracts';

interface SideBySideDiffViewProps {
  diff: DiffResponse;
  className?: string;
}

interface PairedRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

function pairLines(lines: DiffLine[]): PairedRow[] {
  const rows: PairedRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (cur.type === 'equal') {
      rows.push({ left: cur, right: cur });
      i += 1;
      continue;
    }
    const dels: DiffLine[] = [];
    const ins: DiffLine[] = [];
    while (i < lines.length && lines[i].type !== 'equal') {
      if (lines[i].type === 'delete') dels.push(lines[i]);
      else ins.push(lines[i]);
      i += 1;
    }
    const maxLen = Math.max(dels.length, ins.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({ left: dels[k] ?? null, right: ins[k] ?? null });
    }
  }
  return rows;
}

export const SideBySideDiffView: React.FC<SideBySideDiffViewProps> = ({ diff, className = '' }) => {
  const [mode, setMode] = useState<'split' | 'unified'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'unified' : 'split'
  );
  const [onlyChanges, setOnlyChanges] = useState(false);

  const paired = useMemo(() => pairLines(diff.lines), [diff.lines]);

  const visibleUnified = useMemo(() => {
    if (!onlyChanges) return diff.lines;
    const keep = new Set<number>();
    diff.lines.forEach((l, idx) => {
      if (l.type !== 'equal') {
        for (let d = -3; d <= 3; d++) {
          if (idx + d >= 0 && idx + d < diff.lines.length) keep.add(idx + d);
        }
      }
    });
    return diff.lines.filter((_, idx) => keep.has(idx));
  }, [diff.lines, onlyChanges]);

  const visiblePaired = useMemo(() => {
    if (!onlyChanges) return paired;
    const keep = new Set<number>();
    paired.forEach((row, idx) => {
      if (row.left?.type !== 'equal' || row.right?.type !== 'equal') {
        for (let d = -3; d <= 3; d++) {
          if (idx + d >= 0 && idx + d < paired.length) keep.add(idx + d);
        }
      }
    });
    return paired.filter((_, idx) => keep.has(idx));
  }, [paired, onlyChanges]);

  return (
    <div className={`tower-card overflow-hidden flex flex-col ${className}`}>
      <div
        className="px-3.5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-telemetry text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
            {diff.filePath}
          </span>
          {diff.identical ? (
            <span
              className="inline-flex items-center gap-1 font-telemetry text-[11px] px-2 py-0.5 rounded"
              style={{ backgroundColor: 'var(--tone-good-soft)', color: 'var(--tone-good)' }}
            >
              <CheckCircle2 className="w-3 h-3" />
              完全一致
            </span>
          ) : (
            <span className="font-telemetry text-[11px] flex items-center gap-2">
              <span style={{ color: 'var(--tone-good)' }}>+{diff.additions}</span>
              <span style={{ color: 'var(--tone-bad)' }}>-{diff.deletions}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!diff.identical && (
            <button
              type="button"
              onClick={() => setOnlyChanges((v) => !v)}
              className="px-2 py-1 rounded text-[11px] font-telemetry border transition-colors"
              style={{
                borderColor: onlyChanges ? 'var(--border-accent)' : 'var(--border-hairline)',
                backgroundColor: onlyChanges ? 'var(--signal-soft)' : 'var(--bg-surface)',
                color: onlyChanges ? 'var(--signal)' : 'var(--text-secondary)',
              }}
            >
              {onlyChanges ? '仅差异行' : '全部行'}
            </button>
          )}
          <div
            className="inline-flex rounded-md p-0.5 border"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-inset)' }}
          >
            <button
              type="button"
              onClick={() => setMode('split')}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-telemetry transition-colors"
              style={{
                backgroundColor: mode === 'split' ? 'var(--bg-elevated)' : 'transparent',
                color: mode === 'split' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              <Columns2 className="w-3 h-3" />
              并排
            </button>
            <button
              type="button"
              onClick={() => setMode('unified')}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-telemetry transition-colors"
              style={{
                backgroundColor: mode === 'unified' ? 'var(--bg-elevated)' : 'transparent',
                color: mode === 'unified' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              <Rows3 className="w-3 h-3" />
              行内
            </button>
          </div>
        </div>
      </div>

      {mode === 'split' ? (
        <div className="overflow-x-auto max-h-[540px] overflow-y-auto font-telemetry text-xs leading-5">
          <div
            className="grid grid-cols-2 border-b text-[10px] uppercase tracking-wider sticky top-0 z-10"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-rail)', color: 'var(--text-muted)' }}
          >
            <div className="px-3 py-1.5 border-r truncate" style={{ borderColor: 'var(--border-hairline)' }}>
              LEFT // {diff.leftLabel}
            </div>
            <div className="px-3 py-1.5 truncate">RIGHT // {diff.rightLabel}</div>
          </div>
          {visiblePaired.map((row, idx) => (
            <div
              key={idx}
              className="grid grid-cols-2 border-b"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div
                className="flex border-r min-w-0"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor:
                    row.left?.type === 'delete' ? 'var(--diff-del-bg)' : 'transparent',
                  color:
                    row.left?.type === 'delete' ? 'var(--diff-del-text)' : 'var(--text-primary)',
                }}
              >
                <span
                  className="w-10 shrink-0 px-2 py-0.5 text-right select-none border-r text-[10px]"
                  style={{ color: 'var(--text-muted)', borderColor: 'var(--border-hairline)' }}
                >
                  {row.left?.leftLineNo ?? ''}
                </span>
                <span className="w-4 shrink-0 text-center select-none opacity-75">
                  {row.left?.type === 'delete' ? '-' : ''}
                </span>
                <pre className="flex-1 px-1.5 py-0.5 whitespace-pre-wrap break-all m-0">
                  {row.left?.content ?? ''}
                </pre>
              </div>
              <div
                className="flex min-w-0"
                style={{
                  backgroundColor:
                    row.right?.type === 'insert' ? 'var(--diff-add-bg)' : 'transparent',
                  color:
                    row.right?.type === 'insert' ? 'var(--diff-add-text)' : 'var(--text-primary)',
                }}
              >
                <span
                  className="w-10 shrink-0 px-2 py-0.5 text-right select-none border-r text-[10px]"
                  style={{ color: 'var(--text-muted)', borderColor: 'var(--border-hairline)' }}
                >
                  {row.right?.rightLineNo ?? ''}
                </span>
                <span className="w-4 shrink-0 text-center select-none opacity-75">
                  {row.right?.type === 'insert' ? '+' : ''}
                </span>
                <pre className="flex-1 px-1.5 py-0.5 whitespace-pre-wrap break-all m-0">
                  {row.right?.content ?? ''}
                </pre>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto max-h-[540px] overflow-y-auto font-telemetry text-xs leading-5">
          {visibleUnified.map((line, idx) => {
            const bg =
              line.type === 'insert'
                ? 'var(--diff-add-bg)'
                : line.type === 'delete'
                  ? 'var(--diff-del-bg)'
                  : 'transparent';
            const fg =
              line.type === 'insert'
                ? 'var(--diff-add-text)'
                : line.type === 'delete'
                  ? 'var(--diff-del-text)'
                  : 'var(--text-primary)';
            return (
              <div
                key={idx}
                className="flex border-b"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: bg, color: fg }}
              >
                <span
                  className="w-10 shrink-0 px-2 py-0.5 text-right select-none border-r text-[10px]"
                  style={{ color: 'var(--text-muted)', borderColor: 'var(--border-hairline)' }}
                >
                  {line.leftLineNo ?? ''}
                </span>
                <span
                  className="w-10 shrink-0 px-2 py-0.5 text-right select-none border-r text-[10px]"
                  style={{ color: 'var(--text-muted)', borderColor: 'var(--border-hairline)' }}
                >
                  {line.rightLineNo ?? ''}
                </span>
                <span className="w-5 shrink-0 text-center select-none">
                  {line.type === 'insert' ? '+' : line.type === 'delete' ? '-' : ' '}
                </span>
                <pre className="flex-1 px-1.5 py-0.5 whitespace-pre-wrap break-all m-0">
                  {line.content}
                </pre>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
