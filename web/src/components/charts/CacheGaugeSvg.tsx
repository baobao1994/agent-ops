import React from 'react';
import type { SourceSummaryItem, SourceTool } from '../../types/contracts';
import { formatPercent, formatTokens } from '../../lib/format';
import { ALL_SOURCES, SOURCE_META } from '../../lib/theme';

interface CacheGaugeSvgProps {
  /** 0 ~ 1 之间的命中率 */
  hitRate: number;
  /** 被 Prompt Cache 命中的 Token 总数 */
  cacheReadTokens: number;
  /** 总输入侧 Token（可选说明） */
  totalTokens?: number;
  className?: string;
}

/**
 * 纯 SVG 半圆弧形 Prompt Cache 省流仪表盘 Gauge
 * 自适应 viewBox="0 0 220 130" + w-full，零裁切
 */
export const CacheGaugeSvg: React.FC<CacheGaugeSvgProps> = ({
  hitRate,
  cacheReadTokens,
  totalTokens,
  className = '',
}) => {
  const safeRate = Number.isFinite(hitRate) ? Math.max(0, Math.min(1, hitRate)) : 0;
  const cx = 110;
  const cy = 104;
  const r = 78;
  const strokeWidth = 13;

  // 半圆弧长 = π * r
  const circumference = Math.PI * r;
  const dashOffset = circumference * (1 - safeRate);

  // 指针终点坐标（从左 180° 到右 0°）
  const angleRad = Math.PI * (1 - safeRate);
  const dotX = cx + r * Math.cos(angleRad);
  const dotY = cy - r * Math.sin(angleRad);

  // 刻度线：0%, 25%, 50%, 75%, 100%
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  const arcPath = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;

  return (
    <div className={`w-full flex flex-col items-center ${className}`}>
      <svg
        viewBox="0 0 220 130"
        className="w-full h-auto max-w-[260px] overflow-visible"
        role="img"
        aria-label={`Prompt Cache 命中率 ${formatPercent(safeRate, 1)}`}
      >
        <defs>
          <linearGradient id="agentops-gauge-grad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--tone-warn)" stopOpacity="0.82" />
            <stop offset="65%" stopColor="var(--signal)" stopOpacity="1" />
            <stop offset="100%" stopColor="var(--tone-good)" stopOpacity="0.95" />
          </linearGradient>
          <filter id="agentops-gauge-glow" x="-25%" y="-25%" width="150%" height="150%">
            <feGaussianBlur stdDeviation="3.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* 外圈精密虚线刻度轨 */}
        <path
          d={`M ${cx - (r + 12)} ${cy} A ${r + 12} ${r + 12} 0 0 1 ${cx + (r + 12)} ${cy}`}
          fill="none"
          stroke="var(--border-hairline)"
          strokeWidth="1"
          strokeDasharray="2 5"
        />

        {/* 5 个主刻度 */}
        {ticks.map((t) => {
          const a = Math.PI * (1 - t);
          const x1 = cx + (r + 9) * Math.cos(a);
          const y1 = cy - (r + 9) * Math.sin(a);
          const x2 = cx + (r + 15) * Math.cos(a);
          const y2 = cy - (r + 15) * Math.sin(a);
          return (
            <line
              key={t}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke="var(--border-strong)"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          );
        })}

        {/* 底轨 */}
        <path
          d={arcPath}
          fill="none"
          stroke="var(--bg-elevated)"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
        />
        <path
          d={arcPath}
          fill="none"
          stroke="var(--border-hairline)"
          strokeWidth={strokeWidth + 2}
          strokeLinecap="round"
          strokeOpacity="0.45"
        />

        {/* 发光信号弧 */}
        {safeRate > 0.002 && (
          <path
            d={arcPath}
            fill="none"
            stroke="url(#agentops-gauge-grad)"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            filter="url(#agentops-gauge-glow)"
            style={{ transition: 'stroke-dashoffset 680ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        )}

        {/* 端点高亮光标 */}
        {safeRate > 0.002 && (
          <g style={{ transition: 'transform 680ms cubic-bezier(0.22, 1, 0.36, 1)' }}>
            <circle cx={dotX} cy={dotY} r="5.5" fill="var(--bg-surface)" stroke="var(--signal)" strokeWidth="2.2" />
            <circle cx={dotX} cy={dotY} r="2" fill="var(--signal)" />
          </g>
        )}

        {/* 中央读数 */}
        <text
          x={cx}
          y={76}
          textAnchor="middle"
          fill="var(--text-primary)"
          className="font-telemetry tabular-nums"
          style={{ fontSize: '28px', fontWeight: 700, letterSpacing: '-0.03em' }}
        >
          {(safeRate * 100).toFixed(1)}%
        </text>
        <text
          x={cx}
          y={94}
          textAnchor="middle"
          fill="var(--text-muted)"
          className="font-telemetry"
          style={{ fontSize: '9px', letterSpacing: '0.16em' }}
        >
          CACHE HIT RATE
        </text>
        <text
          x={cx}
          y={114}
          textAnchor="middle"
          fill="var(--signal)"
          className="font-telemetry tabular-nums"
          style={{ fontSize: '10.5px', fontWeight: 600 }}
        >
          省流 {formatTokens(cacheReadTokens)}
          {totalTokens && totalTokens > 0 ? ` / ${formatTokens(totalTokens)}` : ''}
        </text>

        {/* 左右端点标签 */}
        <text
          x={cx - r}
          y={121}
          textAnchor="middle"
          fill="var(--text-muted)"
          className="font-telemetry"
          style={{ fontSize: '8.5px' }}
        >
          0
        </text>
        <text
          x={cx + r}
          y={121}
          textAnchor="middle"
          fill="var(--text-muted)"
          className="font-telemetry"
          style={{ fontSize: '8.5px' }}
        >
          100
        </text>
      </svg>
    </div>
  );
};

interface SourceBreakdownBarProps {
  items: SourceSummaryItem[];
  activeSource?: SourceTool | null;
  onSelectSource?: (source: SourceTool) => void;
  className?: string;
}

/**
 * 6 大工具贡献占比分段条 + 图例点击筛选
 */
export const SourceBreakdownBar: React.FC<SourceBreakdownBarProps> = ({
  items,
  activeSource = null,
  onSelectSource,
  className = '',
}) => {
  const byMap = new Map<SourceTool, SourceSummaryItem>();
  for (const item of items) {
    byMap.set(item.source, item);
  }

  const normalized = ALL_SOURCES.map((source) => {
    const found = byMap.get(source);
    return {
      source,
      sessions: found?.sessions ?? 0,
      tokens: found?.tokens?.total ?? 0,
      cacheHitRate: found?.tokens?.cacheHitRate ?? 0,
      estimatedInput: found?.estimatedTokens?.input ?? 0,
      estimatedOutput: found?.estimatedTokens?.output ?? 0,
      estimatedTokens: found?.estimatedTokens?.total ?? 0,
    };
  });

  const estimatedSources = normalized.filter((s) => s.estimatedTokens > 0);

  const totalTokens = normalized.reduce((acc, s) => acc + s.tokens, 0);
  const totalSessions = normalized.reduce((acc, s) => acc + s.sessions, 0);
  const useSessionsWeight = totalTokens === 0;
  const grandTotal = useSessionsWeight ? totalSessions : totalTokens;

  return (
    <div className={`space-y-2.5 ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <span
          className="font-telemetry text-[10px] uppercase tracking-[0.14em]"
          style={{ color: 'var(--text-muted)' }}
        >
          {ALL_SOURCES.length} TOOLS // {useSessionsWeight ? 'SESSION SHARE' : 'TOKEN SHARE'}
        </span>
        {activeSource && onSelectSource && (
          <button
            type="button"
            onClick={() => onSelectSource(activeSource)}
            className="font-telemetry text-[10px] px-1.5 py-0.5 rounded border hover:opacity-80"
            style={{
              borderColor: 'var(--border-accent)',
              color: 'var(--signal)',
              backgroundColor: 'var(--signal-soft)',
            }}
          >
            清除筛选: {SOURCE_META[activeSource].short} ×
          </button>
        )}
      </div>

      {/* 分段进度条 */}
      <div
        className="w-full h-3 rounded-[4px] overflow-hidden flex gap-[1.5px] p-[1px]"
        style={{
          backgroundColor: 'var(--bg-inset)',
          border: '1px solid var(--border-hairline)',
        }}
      >
        {grandTotal === 0 ? (
          <div className="w-full h-full rounded-[2px]" style={{ backgroundColor: 'var(--bg-elevated)' }} />
        ) : (
          normalized.map((entry) => {
            const val = useSessionsWeight ? entry.sessions : entry.tokens;
            if (val <= 0) return null;
            const pct = (val / grandTotal) * 100;
            const meta = SOURCE_META[entry.source];
            const isDimmed = activeSource !== null && activeSource !== entry.source;
            return (
              <button
                key={entry.source}
                type="button"
                onClick={() => onSelectSource?.(entry.source)}
                title={`${meta.label}: ${formatTokens(entry.tokens)} tokens${entry.estimatedTokens > 0 ? ` · 估算≈${formatTokens(entry.estimatedTokens)} tok（非账单）` : ''} · ${entry.sessions} 会话 (${pct.toFixed(1)}%)`}
                className="h-full rounded-[2px] transition-all hover:brightness-110 focus:outline-none"
                style={{
                  width: `${Math.max(pct, 1.4)}%`,
                  backgroundColor: meta.cssVar,
                  opacity: isDimmed ? 0.25 : 1,
                }}
              />
            );
          })
        )}
      </div>

      {/* 矿石色图例网格 */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
        {normalized.map((entry) => {
          const meta = SOURCE_META[entry.source];
          const val = useSessionsWeight ? entry.sessions : entry.tokens;
          const pct = grandTotal > 0 ? val / grandTotal : 0;
          const isActive = activeSource === entry.source;
          const isDimmed = activeSource !== null && activeSource !== entry.source;

          return (
            <button
              key={entry.source}
              type="button"
              onClick={() => onSelectSource?.(entry.source)}
              className="flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md border text-left transition-colors"
              style={{
                backgroundColor: isActive ? 'var(--signal-soft)' : 'var(--bg-inset)',
                borderColor: isActive ? 'var(--border-accent)' : 'var(--border-hairline)',
                opacity: isDimmed ? 0.52 : 1,
              }}
              title={
                entry.estimatedTokens > 0
                  ? `估算（非账单）：输入≈${formatTokens(entry.estimatedInput)} · 输出≈${formatTokens(entry.estimatedOutput)}`
                  : undefined
              }
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: meta.cssVar }}
                />
                <span className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                  {meta.label}
                </span>
              </span>
              <span
                className="font-telemetry text-[10px] tabular-nums shrink-0 flex items-center gap-1"
                style={{ color: isActive ? 'var(--signal)' : 'var(--text-secondary)' }}
              >
                {formatPercent(pct, pct > 0 && pct < 0.01 ? 1 : 0)}
                {entry.estimatedTokens > 0 && (
                  <span style={{ color: 'var(--text-muted)' }}>≈{formatTokens(entry.estimatedTokens)}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {estimatedSources.length > 0 && (
        <div
          className="rounded-md border px-2 py-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-inset)',
            color: 'var(--text-secondary)',
          }}
        >
          <span
            className="font-telemetry uppercase tracking-[0.1em] shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            估算 / 非账单
          </span>
          {estimatedSources.map((entry) => (
            <span
              key={entry.source}
              className="font-telemetry tabular-nums"
              title={`输入≈${formatTokens(entry.estimatedInput)} · 输出≈${formatTokens(entry.estimatedOutput)}（按文本字符估算，不计入精确 Token 账本）`}
            >
              {SOURCE_META[entry.source].short} ≈ {formatTokens(entry.estimatedTokens)} tok
            </span>
          ))}
          <span style={{ color: 'var(--text-muted)' }}>按文本字符估算，不计入精确账本</span>
        </div>
      )}
    </div>
  );
};
