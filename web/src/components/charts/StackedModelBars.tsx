import React from 'react';
import { FolderGit2, Wrench, AlertTriangle, ArrowUpRight } from 'lucide-react';
import type { ModelRankItem, ProjectRankItem, ToolRankItem } from '../../types/contracts';
import { formatNumber, formatPercent, formatRelativeTime, formatTokens, shortenPath } from '../../lib/format';
import { SOURCE_META } from '../../lib/theme';
import { EmptyState } from '../common/Primitives';

/* ─── 1. Model & Provider 算力消耗三色堆叠条 ─── */
interface ModelStackChartProps {
  items: ModelRankItem[];
  onSelectModel?: (model: string) => void;
}

export const ModelStackChart: React.FC<ModelStackChartProps> = ({ items, onSelectModel }) => {
  const top = items.slice(0, 7);
  const maxTotal = top.reduce((m, it) => Math.max(m, it.tokens.total), 0);

  if (top.length === 0) {
    return <EmptyState title="暂无模型账单数据" description="完成本地索引同步后将在此展示算力消耗分布。" />;
  }

  return (
    <div className="space-y-3">
      {/* 图例 */}
      <div className="flex flex-wrap items-center gap-3 font-telemetry text-[10px]" style={{ color: 'var(--text-secondary)' }}>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2 rounded-[2px]" style={{ backgroundColor: 'var(--signal)' }} />
          Input
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2 rounded-[2px]" style={{ backgroundColor: 'var(--tone-teal)' }} />
          Cache Read
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2 rounded-[2px]" style={{ backgroundColor: 'var(--tone-info)' }} />
          Output
        </span>
      </div>

      <div className="space-y-2.5">
        {top.map((item) => {
          const t = item.tokens;
          const sumBar = Math.max(1, t.input + t.cacheRead + t.output + t.reasoning);
          const barWidthPct = maxTotal > 0 ? (t.total / maxTotal) * 100 : 0;
          const inputPct = (t.input / sumBar) * 100;
          const cachePct = (t.cacheRead / sumBar) * 100;
          const outputPct = ((t.output + t.reasoning) / sumBar) * 100;

          return (
            <button
              key={`${item.provider}-${item.model}`}
              type="button"
              onClick={() => onSelectModel?.(item.model)}
              className="w-full text-left group rounded-md px-2.5 py-2 -mx-2.5 transition-colors hover:bg-[var(--bg-elevated)]"
              title={`点击检索使用 ${item.model} 的会话`}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="min-w-0 flex items-center gap-1.5">
                  <span
                    className="font-telemetry text-xs font-medium truncate group-hover:text-[var(--signal)] transition-colors"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {item.model || 'unknown'}
                  </span>
                  {item.provider && (
                    <span
                      className="font-telemetry text-[9.5px] uppercase px-1.5 py-0.5 rounded shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-inset)',
                        color: 'var(--text-muted)',
                        border: '1px solid var(--border-hairline)',
                      }}
                    >
                      {item.provider}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 font-telemetry text-[11px] tabular-nums shrink-0">
                  <span style={{ color: 'var(--tone-teal)' }}>
                    {formatPercent(t.cacheHitRate, 0)}
                  </span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {formatTokens(t.total)}
                  </span>
                </div>
              </div>

              {/* 三色自适应堆叠条 SVG */}
              <svg
                viewBox="0 0 360 10"
                preserveAspectRatio="none"
                className="w-full h-2.5 rounded-[3px] overflow-hidden block"
                style={{ backgroundColor: 'var(--bg-inset)' }}
              >
                {barWidthPct > 0 && (() => {
                  const totalW = Math.max(4, (barWidthPct / 100) * 360);
                  const wIn = (inputPct / 100) * totalW;
                  const wCa = (cachePct / 100) * totalW;
                  const wOut = Math.max(0, totalW - wIn - wCa);
                  return (
                    <>
                      <rect x={0} y={0} width={wIn} height={10} fill="var(--signal)" />
                      <rect x={wIn} y={0} width={wCa} height={10} fill="var(--tone-teal)" />
                      <rect
                        x={wIn + wCa}
                        y={0}
                        width={outputPct > 0 ? Math.max(1.5, wOut) : 0}
                        height={10}
                        fill="var(--tone-info)"
                      />
                    </>
                  );
                })()}
              </svg>

              <div className="flex items-center justify-between gap-2 mt-1 font-telemetry text-[9.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                <span>
                  {formatNumber(item.sessions)} 会话 · {formatNumber(item.calls)} 调用
                </span>
                <span>
                  In {formatTokens(t.input)} / Cache {formatTokens(t.cacheRead)} / Out {formatTokens(t.output)}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

/* ─── 2. Top 项目工作区投入榜 ─── */
interface ProjectRankListProps {
  items: ProjectRankItem[];
  onSelectProject?: (projectPath: string) => void;
}

export const ProjectRankList: React.FC<ProjectRankListProps> = ({ items, onSelectProject }) => {
  const top = items.slice(0, 7);
  const maxWeight = top.reduce((m, it) => Math.max(m, it.tokens.total || it.sessions), 0);

  if (top.length === 0) {
    return <EmptyState icon={<FolderGit2 className="w-5 h-5" />} title="暂无项目工作区" description="索引后会按工作区目录自动汇总投入度。" />;
  }

  return (
    <div className="space-y-1.5">
      {top.map((proj, idx) => {
        const weight = proj.tokens.total > 0 ? proj.tokens.total : proj.sessions;
        const pct = maxWeight > 0 ? (weight / maxWeight) * 100 : 0;
        const displayName = proj.projectName || shortenPath(proj.projectPath, 1);

        return (
          <button
            key={proj.projectPath || idx}
            type="button"
            onClick={() => onSelectProject?.(proj.projectPath)}
            className="w-full text-left group rounded-md px-2.5 py-2 border transition-colors"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-hairline)',
            }}
            title={`点击检索项目 ${proj.projectPath} 下的会话`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="font-telemetry text-[10px] w-4 shrink-0 tabular-nums"
                  style={{ color: idx < 3 ? 'var(--signal)' : 'var(--text-muted)' }}
                >
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <span
                  className="text-xs font-medium truncate group-hover:text-[var(--signal)] transition-colors"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {displayName}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-telemetry text-[11px] font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                  {proj.tokens.total > 0 ? formatTokens(proj.tokens.total) : `${proj.sessions} 会话`}
                </span>
                <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: 'var(--signal)' }} />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 mt-1 pl-6">
              <span className="font-telemetry text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                {shortenPath(proj.projectPath, 3)}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="flex items-center gap-1">
                  {proj.sources.slice(0, 4).map((src) => (
                    <span
                      key={src}
                      title={SOURCE_META[src]?.label ?? src}
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: SOURCE_META[src]?.cssVar ?? 'var(--signal)' }}
                    />
                  ))}
                </span>
                <span className="font-telemetry text-[9.5px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                  {proj.sessions} 会话 · {formatRelativeTime(proj.lastActiveAt)}
                </span>
              </div>
            </div>

            {/* 底层精密投入条 */}
            <div className="mt-1.5 ml-6 h-1 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-elevated)' }}>
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{
                  width: `${Math.max(pct, 2)}%`,
                  backgroundColor: idx === 0 ? 'var(--signal)' : 'var(--tone-warn)',
                  opacity: idx === 0 ? 1 : 0.65,
                }}
              />
            </div>
          </button>
        );
      })}
    </div>
  );
};

/* ─── 3. Top 工具调用频次与错误率排行 ─── */
interface ToolRankListProps {
  items: ToolRankItem[];
  onSelectToolError?: () => void;
}

export const ToolRankList: React.FC<ToolRankListProps> = ({ items, onSelectToolError }) => {
  const top = items.slice(0, 8);
  const maxCalls = top.reduce((m, it) => Math.max(m, it.calls), 0);

  if (top.length === 0) {
    return <EmptyState icon={<Wrench className="w-5 h-5" />} title="暂无工具调用统计" description="完成解析后将展示各 Tool 调用频次与错误率。" />;
  }

  return (
    <div className="space-y-2">
      {top.map((tool) => {
        const callPct = maxCalls > 0 ? (tool.calls / maxCalls) * 100 : 0;
        const errPct = Math.max(0, Math.min(100, tool.errorRate * 100));
        const hasWarn = tool.errors > 0 && tool.errorRate >= 0.05;

        return (
          <div
            key={tool.toolName}
            className="rounded-md px-2.5 py-1.5 border"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: hasWarn ? 'rgba(224, 93, 77, 0.35)' : 'var(--border-hairline)',
            }}
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="min-w-0 flex items-center gap-1.5">
                <span className="font-telemetry text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                  {tool.toolName}
                </span>
                {hasWarn && (
                  <AlertTriangle className="w-3 h-3 shrink-0" style={{ color: 'var(--tone-bad)' }} />
                )}
              </div>
              <div className="flex items-center gap-2 font-telemetry text-[10px] tabular-nums shrink-0">
                <span style={{ color: 'var(--text-secondary)' }}>{formatNumber(tool.calls)}</span>
                {tool.errors > 0 ? (
                  <button
                    type="button"
                    onClick={onSelectToolError}
                    className="px-1.5 py-0.5 rounded-[3px] hover:opacity-80"
                    style={{
                      backgroundColor: 'var(--tone-bad-soft)',
                      color: 'var(--tone-bad)',
                    }}
                    title="点击筛选含 Tool Error 的会话"
                  >
                    err {formatPercent(tool.errorRate, 1)}
                  </button>
                ) : (
                  <span style={{ color: 'var(--tone-good)' }}>0%</span>
                )}
              </div>
            </div>

            {/* 双轨道精密条：上方频次条，下方错误率预警条 */}
            <div className="space-y-1">
              <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.max(callPct, 2)}%`,
                    backgroundColor: 'var(--tone-teal)',
                  }}
                />
              </div>
              {tool.errors > 0 && (
                <div className="h-[3px] rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${Math.max(errPct, 2)}%`,
                      backgroundColor: 'var(--tone-bad)',
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
