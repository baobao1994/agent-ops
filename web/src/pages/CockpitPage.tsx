import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bookmark,
  FolderKanban,
  Grid2x2Check,
  Layers,
  MessageSquareText,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import type {
  ArchaeologyFilterPreset,
  CockpitOverviewResponse,
  InspectorPreset,
  SkillsFilterPreset,
  SourceTool,
  VaultPreset,
} from '../types/contracts';
import { api, isAbortError } from '../lib/api';
import { formatNumber, formatPercent, formatRelativeTime, formatTokens } from '../lib/format';
import { ALL_SOURCES, SOURCE_META } from '../lib/theme';
import { CacheGaugeSvg, SourceBreakdownBar } from '../components/charts/CacheGaugeSvg';
import { Heatmap90dSvg } from '../components/charts/Heatmap90dSvg';
import { ModelStackChart, ProjectRankList, ToolRankList } from '../components/charts/StackedModelBars';
import { EmptyState, SkeletonBlock, TelemetryEyebrow } from '../components/common/Primitives';

interface CockpitPageProps {
  completedTick: number;
  onOpenArchaeology: (preset: ArchaeologyFilterPreset) => void;
  onOpenSkills: (preset: SkillsFilterPreset) => void;
  onOpenInspector: (preset: InspectorPreset) => void;
  onOpenVault: (preset: VaultPreset) => void;
  onHealthLoaded?: (summary: {
    skillsAlerts: number;
    mcpAlerts: number;
    totalSessions: number;
  }) => void;
}

export const CockpitPage: React.FC<CockpitPageProps> = ({
  completedTick,
  onOpenArchaeology,
  onOpenSkills,
  onOpenInspector,
  onOpenVault,
  onHealthLoaded,
}) => {
  const [data, setData] = useState<CockpitOverviewResponse | null>(null);
  const [activeSource, setActiveSource] = useState<SourceTool | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(
    async (sourceFilter: SourceTool | null) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const seq = ++reqSeqRef.current;

      setLoading(true);
      setError(null);
      try {
        const res = await api.getCockpitOverview(
          {
            days: 90,
            source: sourceFilter ?? undefined,
          },
          { signal: ac.signal }
        );
        if (seq !== reqSeqRef.current) return;
        setData(res);
        if (!sourceFilter && onHealthLoaded) {
          onHealthLoaded({
            skillsAlerts: (res.assetHealth.driftedSkills ?? 0) + (res.assetHealth.brokenSymlinks ?? 0),
            mcpAlerts: res.assetHealth.mcpAlerts ?? 0,
            totalSessions: res.kpis.totalSessions ?? 0,
          });
        }
      } catch (err) {
        if (isAbortError(err) || seq !== reqSeqRef.current) return;
        setError(err instanceof Error ? err.message : '加载总览数据失败');
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [onHealthLoaded]
  );

  useEffect(() => {
    void load(activeSource);
    return () => {
      abortRef.current?.abort();
    };
  }, [load, activeSource, completedTick]);

  const handleToggleSource = (src: SourceTool) => {
    setActiveSource((prev) => (prev === src ? null : src));
  };

  if (loading && !data) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-5 space-y-4">
        <div className="grid grid-cols-12 gap-4">
          <div className="col-span-12 lg:col-span-5 tower-card p-5 space-y-4">
            <SkeletonBlock className="h-4 w-36" />
            <SkeletonBlock className="h-10 w-52" />
            <SkeletonBlock className="h-32 w-full" />
            <SkeletonBlock className="h-20 w-full" />
          </div>
          <div className="col-span-12 lg:col-span-7 tower-card p-5 space-y-4">
            <SkeletonBlock className="h-5 w-48" />
            <SkeletonBlock className="h-52 w-full" />
          </div>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <SkeletonBlock className="h-20" />
          <SkeletonBlock className="h-20" />
          <SkeletonBlock className="h-20" />
          <SkeletonBlock className="h-20" />
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-10">
        <div className="tower-card p-6">
          <EmptyState
            icon={<AlertTriangle className="w-5 h-5" />}
            title="控制塔概览读取失败"
            description={error}
            action={
              <button
                type="button"
                onClick={() => void load(activeSource)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium"
                style={{ backgroundColor: 'var(--signal)', color: 'var(--bg-canvas)' }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                重试
              </button>
            }
          />
        </div>
      </div>
    );
  }

  if (!data) return null;

  const { kpis, assetHealth } = data;
  const errRate = kpis.totalToolCalls > 0 ? kpis.totalToolErrors / kpis.totalToolCalls : 0;
  const skillIssueCount = assetHealth.driftedSkills + assetHealth.brokenSymlinks;

  return (
    <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-5 space-y-4 pb-10">
      {/* ─── 上层非对称 12 列 Hero ─── */}
      <section className="grid grid-cols-12 gap-4">
        {/* 左 5 列：超大 Token 账本 + Cache Gauge + 6 工具占比 */}
        <div className="col-span-12 lg:col-span-5 tower-card p-5 flex flex-col justify-between gap-4 animate-reveal stagger-1 min-w-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <TelemetryEyebrow accent>
                TOKEN LEDGER // {activeSource ? SOURCE_META[activeSource].label.toUpperCase() : `ALL ${ALL_SOURCES.length} TOOLS`}
              </TelemetryEyebrow>
              <div className="flex items-baseline gap-2 mt-1.5 flex-wrap">
                <span
                  className="font-telemetry font-bold tabular-nums leading-none tracking-tight"
                  style={{ fontSize: 'clamp(28px, 2.8vw, 38px)', color: 'var(--text-primary)' }}
                >
                  {formatTokens(kpis.tokens.total)}
                </span>
                <span className="font-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  tokens · {data.rangeDays}d
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 font-telemetry text-[10.5px] tabular-nums">
                <span style={{ color: 'var(--text-secondary)' }}>
                  In <strong style={{ color: 'var(--signal)' }}>{formatTokens(kpis.tokens.input)}</strong>
                </span>
                <span style={{ color: 'var(--text-secondary)' }}>
                  Cache <strong style={{ color: 'var(--tone-teal)' }}>{formatTokens(kpis.tokens.cacheRead)}</strong>
                </span>
                <span style={{ color: 'var(--text-secondary)' }}>
                  Out <strong style={{ color: 'var(--tone-info)' }}>{formatTokens(kpis.tokens.output)}</strong>
                </span>
              </div>
            </div>

            {activeSource && (
              <button
                type="button"
                onClick={() => onOpenArchaeology({ sources: [activeSource] })}
                className="shrink-0 inline-flex items-center gap-1 font-telemetry text-[10px] px-2 py-1 rounded border hover:border-[var(--border-accent)]"
                style={{
                  backgroundColor: 'var(--signal-soft)',
                  borderColor: 'var(--border-accent)',
                  color: 'var(--signal)',
                }}
              >
                查会话
                <ArrowUpRight className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* 弧形 Prompt Cache Gauge */}
          <div className="py-1 border-y" style={{ borderColor: 'var(--border-hairline)' }}>
            <CacheGaugeSvg
              hitRate={kpis.tokens.cacheHitRate}
              cacheReadTokens={kpis.tokens.cacheRead}
              totalTokens={kpis.tokens.total}
            />
          </div>

          {/* 6 工具贡献占比分段条 */}
          <SourceBreakdownBar
            items={data.bySource}
            activeSource={activeSource}
            onSelectSource={handleToggleSource}
          />
        </div>

        {/* 右 7 列：90 天脉冲热力图 */}
        <div className="col-span-12 lg:col-span-7 tower-card p-4 sm:p-5 flex flex-col justify-between animate-reveal stagger-2 min-w-0">
          <div className="overflow-x-auto no-scrollbar -mx-1 px-1">
            <div className="min-w-[540px] md:min-w-0">
              <Heatmap90dSvg
                days={data.heatmap}
                onSelectDay={(date) =>
                  onOpenArchaeology({
                    from: date,
                    to: date,
                    sources: activeSource ? [activeSource] : undefined,
                  })
                }
              />
            </div>
          </div>
          <p
            className="md:hidden text-center font-telemetry text-[10px] mt-1.5"
            style={{ color: 'var(--text-muted)' }}
          >
            ← 可左右滑动查看 90 天脉冲 →
          </p>

          <div
            className="mt-3 pt-3 border-t flex flex-wrap items-center justify-between gap-2 text-[11px]"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
          >
            <span className="font-telemetry text-[10px] inline-flex items-center gap-1.5">
              <Activity className="w-3 h-3" style={{ color: 'var(--tone-good)' }} />
              快照更新 {formatRelativeTime(data.generatedAt)}
            </span>
            <button
              type="button"
              onClick={() =>
                onOpenArchaeology({
                  sources: activeSource ? [activeSource] : undefined,
                })
              }
              className="inline-flex items-center gap-1 font-telemetry text-[10.5px] hover:underline"
              style={{ color: 'var(--signal)' }}
            >
              进入跨工具编年史检索
              <ArrowUpRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      </section>

      {/* ─── 中层：4 枚精炼遥测条 ─── */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 animate-reveal stagger-3">
        <button
          type="button"
          onClick={() => onOpenArchaeology({})}
          className="tower-card p-4 text-left group hover:border-[var(--border-accent)] transition-colors"
        >
          <div className="flex items-center justify-between">
            <TelemetryEyebrow>SESSIONS // MESSAGES</TelemetryEyebrow>
            <MessageSquareText className="w-3.5 h-3.5" style={{ color: 'var(--tool-antigravity)' }} />
          </div>
          <div className="mt-2 flex items-baseline gap-2 flex-wrap">
            <span className="font-telemetry text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
              {formatNumber(kpis.totalSessions)}
            </span>
            <span className="font-telemetry text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              {formatNumber(kpis.totalMessages)} 消息
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenArchaeology({})}
          className="tower-card p-4 text-left group hover:border-[var(--border-accent)] transition-colors"
        >
          <div className="flex items-center justify-between">
            <TelemetryEyebrow>PROJECTS // STEPS</TelemetryEyebrow>
            <FolderKanban className="w-3.5 h-3.5" style={{ color: 'var(--tool-paseo)' }} />
          </div>
          <div className="mt-2 flex items-baseline gap-2 flex-wrap">
            <span className="font-telemetry text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
              {formatNumber(kpis.activeProjects)}
            </span>
            <span className="font-telemetry text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              {formatNumber(kpis.totalSteps)} 步骤
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenArchaeology({ hasToolError: kpis.totalToolErrors > 0 })}
          className="tower-card p-4 text-left group hover:border-[var(--border-accent)] transition-colors"
        >
          <div className="flex items-center justify-between">
            <TelemetryEyebrow>TOOL CALLS // ERR</TelemetryEyebrow>
            <Wrench className="w-3.5 h-3.5" style={{ color: errRate >= 0.05 ? 'var(--tone-bad)' : 'var(--tool-opencode)' }} />
          </div>
          <div className="mt-2 flex items-baseline gap-2 flex-wrap">
            <span className="font-telemetry text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
              {formatNumber(kpis.totalToolCalls)}
            </span>
            <span
              className="font-telemetry text-[11px] tabular-nums px-1.5 py-0.5 rounded"
              style={{
                backgroundColor: kpis.totalToolErrors > 0 ? 'var(--tone-bad-soft)' : 'var(--tone-good-soft)',
                color: kpis.totalToolErrors > 0 ? 'var(--tone-bad)' : 'var(--tone-good)',
              }}
            >
              {formatPercent(errRate, 1)} ({formatNumber(kpis.totalToolErrors)})
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenVault({ tab: 'cards' })}
          className="tower-card p-4 text-left group hover:border-[var(--border-accent)] transition-colors"
        >
          <div className="flex items-center justify-between">
            <TelemetryEyebrow>STARRED // VAULT</TelemetryEyebrow>
            <Bookmark className="w-3.5 h-3.5" style={{ color: 'var(--signal)' }} />
          </div>
          <div className="mt-2 flex items-baseline gap-2 flex-wrap">
            <span className="font-telemetry text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
              {formatNumber(kpis.vaultCards)}
            </span>
            <span className="font-telemetry text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              {formatNumber(kpis.starredSessions)} 收藏会话
            </span>
          </div>
        </button>
      </section>

      {/* ─── 资产健康脉冲告警栏 ─── */}
      <section
        className="tower-card px-4 py-3 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3 animate-reveal stagger-4 min-w-0"
        style={{
          borderColor:
            skillIssueCount > 0 || assetHealth.mcpAlerts > 0
              ? 'var(--border-accent)'
              : 'var(--border-hairline)',
        }}
      >
        <div
          className="flex items-center gap-2 shrink-0 sm:pr-2 sm:border-r"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <Layers className="w-3.5 h-3.5" style={{ color: 'var(--signal)' }} />
          <span className="font-telemetry text-[10px] uppercase tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
            ASSET PULSE
          </span>
        </div>

        {/* Skills 漂移/断链 */}
        <button
          type="button"
          onClick={() =>
            onOpenSkills({
              status: assetHealth.brokenSymlinks > 0 ? 'broken' : assetHealth.driftedSkills > 0 ? 'drifted' : 'all',
            })
          }
          className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-md border text-xs transition-colors hover:border-[var(--border-accent)] max-w-full min-w-0 text-left"
          style={{
            backgroundColor: skillIssueCount > 0 ? 'var(--tone-warn-soft)' : 'var(--bg-inset)',
            borderColor: skillIssueCount > 0 ? 'var(--tone-warn)' : 'var(--border-hairline)',
          }}
        >
          <Grid2x2Check
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: skillIssueCount > 0 ? 'var(--tone-warn)' : 'var(--tone-good)' }}
          />
          <span style={{ color: 'var(--text-primary)' }}>
            Skills <strong>{assetHealth.syncedSkills}/{assetHealth.totalSkills}</strong> 对齐
          </span>
          {assetHealth.driftedSkills > 0 && (
            <span className="font-telemetry text-[10px] px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--tone-warn)' }}>
              {assetHealth.driftedSkills} 漂移
            </span>
          )}
          {assetHealth.brokenSymlinks > 0 && (
            <span className="font-telemetry text-[10px] px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--tone-bad-soft)', color: 'var(--tone-bad)' }}>
              {assetHealth.brokenSymlinks} 断链
            </span>
          )}
          <ArrowUpRight className="w-3 h-3 shrink-0 ml-auto sm:ml-0" style={{ color: 'var(--text-muted)' }} />
        </button>

        {/* MCP 告警 */}
        <button
          type="button"
          onClick={() => onOpenInspector({ tab: 'mcp' })}
          className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-md border text-xs transition-colors hover:border-[var(--border-accent)] max-w-full min-w-0 text-left"
          style={{
            backgroundColor: assetHealth.mcpAlerts > 0 ? 'var(--tone-bad-soft)' : 'var(--bg-inset)',
            borderColor: assetHealth.mcpAlerts > 0 ? 'var(--tone-bad)' : 'var(--border-hairline)',
          }}
        >
          <ShieldAlert
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: assetHealth.mcpAlerts > 0 ? 'var(--tone-bad)' : 'var(--tone-good)' }}
          />
          <span style={{ color: 'var(--text-primary)' }}>
            MCP <strong>{assetHealth.mcpServers}</strong> 服务
          </span>
          <span
            className="font-telemetry text-[10px] px-1.5 py-0.5 rounded"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: assetHealth.mcpAlerts > 0 ? 'var(--tone-bad)' : 'var(--tone-good)',
            }}
          >
            {assetHealth.mcpAlerts > 0 ? `${assetHealth.mcpAlerts} 告警` : '健康'}
          </span>
          <ArrowUpRight className="w-3 h-3 shrink-0 ml-auto sm:ml-0" style={{ color: 'var(--text-muted)' }} />
        </button>

        {/* Rules Token 占用 */}
        <button
          type="button"
          onClick={() => onOpenInspector({ tab: 'rules' })}
          className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-md border text-xs transition-colors hover:border-[var(--border-accent)] max-w-full min-w-0 text-left"
          style={{
            backgroundColor: 'var(--bg-inset)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <ScrollText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--tone-info)' }} />
          <span style={{ color: 'var(--text-primary)' }}>
            Rules <strong>{assetHealth.rulesCount}</strong> 文件
          </span>
          <span className="font-telemetry text-[10px] px-1.5 py-0.5 rounded tabular-nums" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
            ~{formatTokens(assetHealth.rulesTotalTokens)} tok
          </span>
          <ArrowUpRight className="w-3 h-3 shrink-0 ml-auto sm:ml-0" style={{ color: 'var(--text-muted)' }} />
        </button>
      </section>

      {/* ─── 下层：3 组精密排行卡片 ─── */}
      <section className="grid grid-cols-12 gap-4 animate-reveal stagger-5">
        <div className="col-span-12 lg:col-span-5 tower-card p-4 sm:p-5 min-w-0 overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <div>
              <TelemetryEyebrow>MODEL & PROVIDER</TelemetryEyebrow>
              <h3 className="font-display-serif text-base font-semibold mt-0.5">算力消耗堆叠排行</h3>
            </div>
            <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
              点击过滤会话
            </span>
          </div>
          <ModelStackChart
            items={data.topModels}
            onSelectModel={(model) =>
              onOpenArchaeology({
                model,
                sources: activeSource ? [activeSource] : undefined,
              })
            }
          />
        </div>

        <div className="col-span-12 md:col-span-6 lg:col-span-4 tower-card p-4 sm:p-5 min-w-0 overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <div>
              <TelemetryEyebrow>WORKSPACES</TelemetryEyebrow>
              <h3 className="font-display-serif text-base font-semibold mt-0.5">Top 项目投入榜</h3>
            </div>
            <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {data.topProjects.length} 项
            </span>
          </div>
          <ProjectRankList
            items={data.topProjects}
            onSelectProject={(projectPath) =>
              onOpenArchaeology({
                project: projectPath,
                sources: activeSource ? [activeSource] : undefined,
              })
            }
          />
        </div>

        <div className="col-span-12 md:col-span-6 lg:col-span-3 tower-card p-4 sm:p-5 min-w-0 overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <div>
              <TelemetryEyebrow>TOOL TELEMETRY</TelemetryEyebrow>
              <h3 className="font-display-serif text-base font-semibold mt-0.5">工具调用与错率</h3>
            </div>
            <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
              Top {Math.min(8, data.topTools.length)}
            </span>
          </div>
          <ToolRankList
            items={data.topTools}
            onSelectToolError={() =>
              onOpenArchaeology({
                hasToolError: true,
                sources: activeSource ? [activeSource] : undefined,
              })
            }
          />
        </div>
      </section>
    </div>
  );
};
