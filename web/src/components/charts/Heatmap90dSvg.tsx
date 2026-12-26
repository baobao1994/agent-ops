import React, { useMemo, useState } from 'react';
import type { HeatmapDay } from '../../types/contracts';
import { formatNumber, formatTokens } from '../../lib/format';

type MetricMode = 'tokens' | 'sessions';

interface Heatmap90dSvgProps {
  days: HeatmapDay[];
  onSelectDay?: (date: string) => void;
  className?: string;
}

interface GridCell {
  date: string;
  weekIdx: number;
  dayOfWeek: number; // 0 = Sun ... 6 = Sat
  data: HeatmapDay;
  level: 0 | 1 | 2 | 3 | 4;
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 5 级信号琥珀/朱砂色阶（基于 CSS Variables 与透明度混合，兼容深浅双主题）
 */
function cellFillStyle(level: 0 | 1 | 2 | 3 | 4): { fill: string; fillOpacity: number; stroke: string } {
  switch (level) {
    case 0:
      return { fill: 'var(--bg-elevated)', fillOpacity: 0.9, stroke: 'var(--border-hairline)' };
    case 1:
      return { fill: 'var(--signal)', fillOpacity: 0.24, stroke: 'var(--signal)' };
    case 2:
      return { fill: 'var(--signal)', fillOpacity: 0.45, stroke: 'var(--signal)' };
    case 3:
      return { fill: 'var(--signal)', fillOpacity: 0.72, stroke: 'var(--signal)' };
    case 4:
      return { fill: 'var(--signal)', fillOpacity: 1, stroke: 'var(--signal)' };
  }
}

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];

export const Heatmap90dSvg: React.FC<Heatmap90dSvgProps> = ({
  days,
  onSelectDay,
  className = '',
}) => {
  const [metric, setMetric] = useState<MetricMode>('tokens');
  const [hovered, setHovered] = useState<GridCell | null>(null);

  const { cells, weekCount, monthLabels, maxVal, activeDays, peakDay } = useMemo(() => {
    const dayMap = new Map<string, HeatmapDay>();
    for (const d of days) {
      dayMap.set(d.date, d);
    }

    // 生成连续 91 天（或覆盖服务端返回日期），以今天结尾，按周对齐
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const endDate =
      days.length > 0
        ? (() => {
            const lastStr = days[days.length - 1].date;
            const parsed = new Date(`${lastStr}T00:00:00`);
            return Number.isNaN(parsed.getTime()) ? today : parsed > today ? parsed : today;
          })()
        : today;

    const spanDays = Math.max(90, Math.min(105, days.length > 90 ? days.length : 90));
    const startDate = new Date(endDate.getTime() - (spanDays - 1) * 86_400_000);
    // 向左补齐到周日，确保 7 行完整整齐
    const alignedStart = new Date(startDate.getTime() - startDate.getDay() * 86_400_000);

    const rawEntries: Array<{ date: string; weekIdx: number; dayOfWeek: number; data: HeatmapDay; val: number }> = [];
    let cursor = new Date(alignedStart.getTime());
    let dayIndex = 0;

    while (cursor <= endDate) {
      const dateStr = toIsoDate(cursor);
      const data = dayMap.get(dateStr) ?? {
        date: dateStr,
        sessions: 0,
        tokens: 0,
        cacheRead: 0,
        messages: 0,
      };
      const val = metric === 'tokens' ? data.tokens : data.sessions;
      rawEntries.push({
        date: dateStr,
        weekIdx: Math.floor(dayIndex / 7),
        dayOfWeek: cursor.getDay(),
        data,
        val,
      });
      cursor = new Date(cursor.getTime() + 86_400_000);
      dayIndex += 1;
    }

    const nonZeroVals = rawEntries.map((e) => e.val).filter((v) => v > 0).sort((a, b) => a - b);
    const localMax = nonZeroVals.length > 0 ? nonZeroVals[nonZeroVals.length - 1] : 0;

    // 分位数定级：兼顾偏态分布（偶发超高 Token 日不至于压平其他天）
    const q1 = nonZeroVals.length > 0 ? nonZeroVals[Math.floor(nonZeroVals.length * 0.25)] : 0;
    const q2 = nonZeroVals.length > 0 ? nonZeroVals[Math.floor(nonZeroVals.length * 0.5)] : 0;
    const q3 = nonZeroVals.length > 0 ? nonZeroVals[Math.floor(nonZeroVals.length * 0.78)] : 0;

    const computedCells: GridCell[] = rawEntries.map((e) => {
      let level: 0 | 1 | 2 | 3 | 4 = 0;
      if (e.val > 0) {
        if (nonZeroVals.length < 4) {
          const ratio = localMax > 0 ? e.val / localMax : 0;
          level = ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.25 ? 2 : 1;
        } else if (e.val <= q1) {
          level = 1;
        } else if (e.val <= q2) {
          level = 2;
        } else if (e.val <= q3) {
          level = 3;
        } else {
          level = 4;
        }
      }
      return {
        date: e.date,
        weekIdx: e.weekIdx,
        dayOfWeek: e.dayOfWeek,
        data: e.data,
        level,
      };
    });

    const totalWeeks = rawEntries.length > 0 ? rawEntries[rawEntries.length - 1].weekIdx + 1 : 14;
    const labels: Array<{ weekIdx: number; text: string }> = [];
    let lastMonth = '';
    for (const c of computedCells) {
      if (c.dayOfWeek !== 0) continue;
      const month = c.date.slice(0, 7);
      if (month !== lastMonth) {
        lastMonth = month;
        const mNum = Number(c.date.slice(5, 7));
        labels.push({ weekIdx: c.weekIdx, text: `${mNum}月` });
      }
    }

    let best: HeatmapDay | null = null;
    for (const c of computedCells) {
      const v = metric === 'tokens' ? c.data.tokens : c.data.sessions;
      if (v > 0 && (!best || v > (metric === 'tokens' ? best.tokens : best.sessions))) {
        best = c.data;
      }
    }

    return {
      cells: computedCells,
      weekCount: totalWeeks,
      monthLabels: labels,
      maxVal: localMax,
      activeDays: nonZeroVals.length,
      peakDay: best,
    };
  }, [days, metric]);

  const cellSize = 16;
  const gap = 4;
  const leftPad = 24;
  const topPad = 20;
  const rightPad = 8;
  const bottomPad = 8;
  const svgWidth = leftPad + weekCount * (cellSize + gap) - gap + rightPad;
  const svgHeight = topPad + 7 * (cellSize + gap) - gap + bottomPad;

  // 计算 Tooltip 在 SVG 百分比内的锚点位置，自动避免贴边溢出
  const tooltipPos = useMemo(() => {
    if (!hovered) return null;
    const rawX = ((leftPad + hovered.weekIdx * (cellSize + gap) + cellSize / 2) / svgWidth) * 100;
    const rawY = ((topPad + hovered.dayOfWeek * (cellSize + gap)) / svgHeight) * 100;
    const alignRight = rawX > 64;
    const placeBelow = rawY < 32;
    return {
      left: `${rawX}%`,
      top: `${rawY}%`,
      transform: `translate(${alignRight ? '-94%' : '-6%'}, ${placeBelow ? '22px' : 'calc(-100% - 8px)'})`,
    };
  }, [hovered, svgWidth, svgHeight]);

  return (
    <div className={`flex flex-col gap-3 h-full ${className}`}>
      {/* 头部标题与双指标切换 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div
            className="font-telemetry text-[10px] uppercase tracking-[0.16em]"
            style={{ color: 'var(--text-muted)' }}
          >
            90D PULSE // ACTIVITY MATRIX
          </div>
          <div className="flex items-baseline gap-2.5 mt-0.5">
            <h3 className="font-display-serif text-base font-semibold">90 天脉冲热力图</h3>
            <span className="font-telemetry text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              活跃 {activeDays} 天
              {peakDay && (
                <>
                  {' · '}峰值{' '}
                  <span style={{ color: 'var(--signal)' }}>
                    {metric === 'tokens' ? formatTokens(maxVal) : `${maxVal} 会话`}
                  </span>{' '}
                  ({peakDay.date.slice(5)})
                </>
              )}
            </span>
          </div>
        </div>

        <div
          className="inline-flex items-center p-0.5 rounded-md border"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-inset)' }}
        >
          {(['tokens', 'sessions'] as const).map((m) => {
            const active = metric === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => setMetric(m)}
                className="font-telemetry text-[10px] uppercase tracking-wider px-2.5 py-1 rounded-[4px] transition-colors"
                style={{
                  backgroundColor: active ? 'var(--signal)' : 'transparent',
                  color: active ? 'var(--bg-canvas)' : 'var(--text-secondary)',
                  fontWeight: active ? 600 : 500,
                }}
              >
                {m === 'tokens' ? 'Tokens' : 'Sessions'}
              </button>
            );
          })}
        </div>
      </div>

      {/* 自适应 SVG 热力图画布 + 悬停 Tooltip */}
      <div className="relative flex-1 flex items-center tower-inset px-3 py-3">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="w-full h-auto block"
          role="img"
          aria-label="最近 90 天活动热力图，点击任意一天跳转当日会话记录"
        >
          {/* 月份标签 */}
          {monthLabels.map((ml) => (
            <text
              key={`${ml.weekIdx}-${ml.text}`}
              x={leftPad + ml.weekIdx * (cellSize + gap)}
              y={12}
              fill="var(--text-muted)"
              className="font-telemetry"
              style={{ fontSize: '9.5px' }}
            >
              {ml.text}
            </text>
          ))}

          {/* 星期标签（仅显 一/三/五 保持留白） */}
          {[1, 3, 5].map((dw) => (
            <text
              key={dw}
              x={14}
              y={topPad + dw * (cellSize + gap) + cellSize / 2 + 3.5}
              textAnchor="end"
              fill="var(--text-muted)"
              className="font-telemetry"
              style={{ fontSize: '9px' }}
            >
              {WEEKDAY_LABELS[dw]}
            </text>
          ))}

          {/* 日期方格 */}
          {cells.map((cell) => {
            const x = leftPad + cell.weekIdx * (cellSize + gap);
            const y = topPad + cell.dayOfWeek * (cellSize + gap);
            const style = cellFillStyle(cell.level);
            const isHovered = hovered?.date === cell.date;
            return (
              <rect
                key={cell.date}
                x={x}
                y={y}
                width={cellSize}
                height={cellSize}
                rx={3}
                ry={3}
                fill={style.fill}
                fillOpacity={style.fillOpacity}
                stroke={isHovered ? 'var(--text-primary)' : style.stroke}
                strokeOpacity={isHovered ? 0.95 : cell.level === 0 ? 1 : 0.25}
                strokeWidth={isHovered ? 1.5 : 0.8}
                className="cursor-pointer transition-opacity duration-150"
                onMouseEnter={() => setHovered(cell)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(cell)}
                onBlur={() => setHovered(null)}
                onClick={() => onSelectDay?.(cell.date)}
                tabIndex={0}
                role="button"
                aria-label={`${cell.date}: ${cell.data.sessions} 会话, ${formatTokens(cell.data.tokens)} tokens`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectDay?.(cell.date);
                  }
                }}
              />
            );
          })}
        </svg>

        {/* 精密悬浮 Tooltip */}
        {hovered && tooltipPos && (
          <div
            className="pointer-events-none absolute z-20 px-3 py-2 rounded-md border shadow-xl min-w-[176px]"
            style={{
              left: tooltipPos.left,
              top: tooltipPos.top,
              transform: tooltipPos.transform,
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-accent)',
            }}
          >
            <div className="flex items-center justify-between gap-2 pb-1 mb-1 border-b" style={{ borderColor: 'var(--border-hairline)' }}>
              <span className="font-telemetry text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {hovered.date}
              </span>
              <span className="font-telemetry text-[9px] uppercase" style={{ color: 'var(--signal)' }}>
                点击检索
              </span>
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-telemetry text-[10.5px] tabular-nums">
              <span style={{ color: 'var(--text-muted)' }}>Sessions</span>
              <span className="text-right" style={{ color: 'var(--text-primary)' }}>
                {formatNumber(hovered.data.sessions)}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>Tokens</span>
              <span className="text-right font-semibold" style={{ color: 'var(--signal)' }}>
                {formatTokens(hovered.data.tokens)}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>Cache Read</span>
              <span className="text-right" style={{ color: 'var(--tone-good)' }}>
                {formatTokens(hovered.data.cacheRead)}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>Messages</span>
              <span className="text-right" style={{ color: 'var(--text-secondary)' }}>
                {formatNumber(hovered.data.messages)}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* 底部图例与操作提示 */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span style={{ color: 'var(--text-muted)' }}>
          点击任意方格直达 <span className="font-telemetry">02 // ARCHAEOLOGY</span> 过滤当日会话
        </span>
        <div className="flex items-center gap-1.5 font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
          <span>少</span>
          {([0, 1, 2, 3, 4] as const).map((lvl) => {
            const st = cellFillStyle(lvl);
            return (
              <span
                key={lvl}
                className="w-3 h-3 rounded-[2px] border inline-block"
                style={{
                  backgroundColor: st.fill,
                  opacity: lvl === 0 ? 1 : st.fillOpacity,
                  borderColor: lvl === 0 ? 'var(--border-hairline)' : 'transparent',
                }}
              />
            );
          })}
          <span>多</span>
        </div>
      </div>
    </div>
  );
};
