import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  FileText,
  GitCompare,
  Info,
  Link2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api, isAbortError } from '../lib/api';
import { formatBytes, formatNumber, formatTokens, shortenPath } from '../lib/format';
import { ALL_MCP_TOOLS, MCP_TOOL_META } from '../lib/theme';
import type {
  DiffResponse,
  InspectorPreset,
  McpDiagnostic,
  McpOverviewResponse,
  RuleFileItem,
  RuleScope,
  RulesOverviewResponse,
} from '../types/contracts';
import {
  EmptyState,
  SkeletonBlock,
  SlideDrawer,
  TelemetryEyebrow,
  useToast,
} from '../components/common/Primitives';
import { SafeMarkdown } from '../components/common/SafeMarkdown';
import { SideBySideDiffView } from '../components/diff/SideBySideDiffView';

export interface InspectorPageProps {
  preset?: InspectorPreset | null;
  onConsumePreset?: () => void;
}

type InspectorTab = 'mcp' | 'rules';

const SEVERITY_META: Record<
  McpDiagnostic['severity'],
  { label: string; color: string; bg: string; Icon: React.FC<{ className?: string }> }
> = {
  error: {
    label: 'ERROR',
    color: 'var(--tone-bad)',
    bg: 'var(--tone-bad-soft)',
    Icon: AlertOctagon,
  },
  warn: {
    label: 'WARN',
    color: 'var(--tone-warn)',
    bg: 'var(--tone-warn-soft)',
    Icon: AlertTriangle,
  },
  info: {
    label: 'INFO',
    color: 'var(--tone-info)',
    bg: 'var(--tone-info-soft)',
    Icon: Info,
  },
};

const SCOPE_META: Record<RuleScope, { label: string; color: string; bg: string }> = {
  global: { label: 'GLOBAL', color: 'var(--signal)', bg: 'var(--signal-soft)' },
  workspace: { label: 'WORKSPACE', color: 'var(--tone-good)', bg: 'var(--tone-good-soft)' },
  tool: { label: 'TOOL', color: 'var(--tone-teal)', bg: 'var(--tone-teal-soft)' },
  plugin: { label: 'PLUGIN', color: 'var(--tone-info)', bg: 'var(--tone-info-soft)' },
};

const SEGMENT_COLORS = [
  'var(--signal)',
  'var(--tone-teal)',
  'var(--tone-good)',
  'var(--tone-info)',
  'var(--tool-claude)',
  'var(--tone-bad)',
];

const BUDGET_200K = 200_000;

export const InspectorPage: React.FC<InspectorPageProps> = ({
  preset,
  onConsumePreset,
}) => {
  const toast = useToast();
  const [tab, setTab] = useState<InspectorTab>('mcp');

  // MCP state
  const [mcpData, setMcpData] = useState<McpOverviewResponse | null>(null);
  const [mcpLoading, setMcpLoading] = useState(true);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [diagFilter, setDiagFilter] = useState<'all' | McpDiagnostic['severity']>('all');
  const [highlightedServer, setHighlightedServer] = useState<string | null>(null);
  const serverRowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});
  const serverCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Rules state
  const [rulesData, setRulesData] = useState<RulesOverviewResponse | null>(null);
  const [rulesLoading, setRulesLoading] = useState(true);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<'all' | RuleScope>('all');
  const [ruleSearch, setRuleSearch] = useState('');
  const [selectedRuleIds, setSelectedRuleIds] = useState<string[]>([]);

  // Rule Reader Drawer
  const [readingRule, setReadingRule] = useState<RuleFileItem | null>(null);
  const [ruleContent, setRuleContent] = useState<string>('');
  const [ruleContentLoading, setRuleContentLoading] = useState(false);
  const [ruleViewMode, setRuleViewMode] = useState<'render' | 'source'>('render');

  // Rules Diff Drawer
  const [diffDrawerOpen, setDiffDrawerOpen] = useState(false);
  const [rulesDiff, setRulesDiff] = useState<DiffResponse | null>(null);
  const [rulesDiffLoading, setRulesDiffLoading] = useState(false);
  const [rulesDiffError, setRulesDiffError] = useState<string | null>(null);

  const mcpSeqRef = useRef(0);
  const mcpAbortRef = useRef<AbortController | null>(null);
  const rulesSeqRef = useRef(0);
  const rulesAbortRef = useRef<AbortController | null>(null);
  const ruleContentSeqRef = useRef(0);
  const ruleContentAbortRef = useRef<AbortController | null>(null);
  const rulesDiffSeqRef = useRef(0);
  const rulesDiffAbortRef = useRef<AbortController | null>(null);

  const loadMcp = useCallback(async () => {
    mcpAbortRef.current?.abort();
    const ac = new AbortController();
    mcpAbortRef.current = ac;
    const seq = ++mcpSeqRef.current;

    setMcpLoading(true);
    setMcpError(null);
    try {
      const res = await api.getMcpOverview({ signal: ac.signal });
      if (seq !== mcpSeqRef.current) return;
      setMcpData(res);
    } catch (err) {
      if (isAbortError(err) || seq !== mcpSeqRef.current) return;
      setMcpError(err instanceof Error ? err.message : '加载 MCP 体检数据失败');
    } finally {
      if (seq === mcpSeqRef.current) setMcpLoading(false);
    }
  }, []);

  const loadRules = useCallback(async () => {
    rulesAbortRef.current?.abort();
    const ac = new AbortController();
    rulesAbortRef.current = ac;
    const seq = ++rulesSeqRef.current;

    setRulesLoading(true);
    setRulesError(null);
    try {
      const res = await api.getRulesOverview({ signal: ac.signal });
      if (seq !== rulesSeqRef.current) return;
      setRulesData(res);
    } catch (err) {
      if (isAbortError(err) || seq !== rulesSeqRef.current) return;
      setRulesError(err instanceof Error ? err.message : '加载 Rules 预算数据失败');
    } finally {
      if (seq === rulesSeqRef.current) setRulesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMcp();
    void loadRules();
    return () => {
      mcpAbortRef.current?.abort();
      rulesAbortRef.current?.abort();
      ruleContentAbortRef.current?.abort();
      rulesDiffAbortRef.current?.abort();
    };
  }, [loadMcp, loadRules]);

  // 响应深链接 preset
  useEffect(() => {
    if (!preset) return;
    if (preset.tab) setTab(preset.tab);
    if (preset.highlightServer) {
      setTab('mcp');
      setHighlightedServer(preset.highlightServer);
    }
    onConsumePreset?.();
  }, [preset, onConsumePreset]);

  // 滚动到高亮 Server 行 / 卡片
  useEffect(() => {
    if (tab !== 'mcp' || !highlightedServer) return;
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const el = isMobile
      ? serverCardRefs.current[highlightedServer]
      : serverRowRefs.current[highlightedServer];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [tab, highlightedServer, mcpData]);

  const diagnostics = useMemo(
    () => (Array.isArray(mcpData?.diagnostics) ? mcpData.diagnostics : []),
    [mcpData]
  );

  // 与驾驶舱 assetHealth.mcpAlerts 口径对齐：仅统计 error + warn 为严重告警，info 单独列示为提示
  const alertDiagnosticsCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'error' || d.severity === 'warn').length,
    [diagnostics]
  );
  const infoDiagnosticsCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'info').length,
    [diagnostics]
  );

  const filteredDiagnostics = useMemo(() => {
    if (diagFilter === 'all') return diagnostics;
    return diagnostics.filter((d) => d.severity === diagFilter);
  }, [diagnostics, diagFilter]);

  const servers = useMemo(
    () => (Array.isArray(mcpData?.servers) ? mcpData.servers : []),
    [mcpData]
  );

  const ruleFiles = useMemo(
    () => (Array.isArray(rulesData?.files) ? rulesData.files : []),
    [rulesData]
  );

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    return ruleFiles.filter((f) => {
      if (scopeFilter !== 'all' && f.scope !== scopeFilter) return false;
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.path.toLowerCase().includes(q) ||
        f.toolOrPlugin.toLowerCase().includes(q)
      );
    });
  }, [ruleFiles, scopeFilter, ruleSearch]);

  // 200K 上下文预算分段条
  const budgetSegments = useMemo(() => {
    const sorted = [...ruleFiles]
      .filter((f) => f.estimatedTokens > 0)
      .sort((a, b) => b.estimatedTokens - a.estimatedTokens);
    const top = sorted.slice(0, 5);
    const restTokens = sorted
      .slice(5)
      .reduce((acc, item) => acc + item.estimatedTokens, 0);
    const segs = top.map((f, idx) => ({
      id: f.id,
      label: f.name,
      tokens: f.estimatedTokens,
      color: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
    }));
    if (restTokens > 0) {
      segs.push({
        id: '__rest__',
        label: `其它 ${sorted.length - 5} 份`,
        tokens: restTokens,
        color: SEGMENT_COLORS[5],
      });
    }
    return segs;
  }, [ruleFiles]);

  const totalTokens = rulesData?.totalEstimatedTokens ?? 0;
  const budgetPct = rulesData?.contextBudget200kPct ?? (totalTokens / BUDGET_200K) * 100;

  const openRuleReader = async (rule: RuleFileItem) => {
    ruleContentAbortRef.current?.abort();
    const ac = new AbortController();
    ruleContentAbortRef.current = ac;
    const seq = ++ruleContentSeqRef.current;

    setReadingRule(rule);
    setRuleContent('');
    setRuleViewMode('render');
    setRuleContentLoading(true);
    try {
      const res = await api.getRuleContent(rule.id, { signal: ac.signal });
      if (seq !== ruleContentSeqRef.current) return;
      setRuleContent(res?.content ?? '');
    } catch (err) {
      if (isAbortError(err) || seq !== ruleContentSeqRef.current) return;
      toast.push(err instanceof Error ? err.message : '读取规则文件失败', 'bad');
      setRuleContent('');
    } finally {
      if (seq === ruleContentSeqRef.current) setRuleContentLoading(false);
    }
  };

  const toggleRuleSelect = (id: string) => {
    setSelectedRuleIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) {
        return [prev[1], id];
      }
      return [...prev, id];
    });
  };

  const handleCompareRules = async () => {
    if (selectedRuleIds.length !== 2) return;
    rulesDiffAbortRef.current?.abort();
    const ac = new AbortController();
    rulesDiffAbortRef.current = ac;
    const seq = ++rulesDiffSeqRef.current;

    const [leftId, rightId] = selectedRuleIds;
    setDiffDrawerOpen(true);
    setRulesDiff(null);
    setRulesDiffError(null);
    setRulesDiffLoading(true);
    try {
      const res = await api.getRulesDiff(leftId, rightId, { signal: ac.signal });
      if (seq !== rulesDiffSeqRef.current) return;
      setRulesDiff(res);
    } catch (err) {
      if (isAbortError(err) || seq !== rulesDiffSeqRef.current) return;
      setRulesDiffError(err instanceof Error ? err.message : '对比 Rules 失败');
    } finally {
      if (seq === rulesDiffSeqRef.current) setRulesDiffLoading(false);
    }
  };

  const focusServer = (serverName: string) => {
    setHighlightedServer(serverName);
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const el = isMobile
      ? serverCardRefs.current[serverName]
      : serverRowRefs.current[serverName];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-5 pb-12 space-y-5 min-w-0 animate-reveal">
      {/* 页头 */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <TelemetryEyebrow accent>04 // MCP & Rules Inspector</TelemetryEyebrow>
          <h1 className="font-display-serif text-2xl font-semibold tracking-tight">
            配置体检与 Token 预算审计
          </h1>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            脱敏审查 {ALL_MCP_TOOLS.length} 端 MCP 服务健康状态与全局/项目规则文件对 200K 上下文窗口的占用比例。
          </p>
        </div>

        <button
          type="button"
          onClick={() => (tab === 'mcp' ? loadMcp() : loadRules())}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs transition-opacity hover:opacity-85"
          style={{
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
          }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${(tab === 'mcp' ? mcpLoading : rulesLoading) ? 'animate-spin' : ''}`} />
          重新扫描
        </button>
      </div>

      {/* 顶部切页 */}
      <div
        className="max-w-full inline-flex rounded-lg p-1 border overflow-x-auto no-scrollbar whitespace-nowrap"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-rail)',
        }}
      >
        {(
          [
            { id: 'mcp', label: `MCP 控制面体检`, count: alertDiagnosticsCount },
            { id: 'rules', label: `Rules Token 预算`, count: ruleFiles.length },
          ] as const
        ).map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className="shrink-0 px-3 sm:px-4 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-2 transition-all whitespace-nowrap"
              style={{
                backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                border: active ? '1px solid var(--border-accent)' : '1px solid transparent',
              }}
            >
              <span>{t.label}</span>
              <span
                className="font-telemetry text-[10px] px-1.5 py-0.5 rounded"
                style={{
                  backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-inset)',
                  color: active ? 'var(--signal)' : 'var(--text-muted)',
                }}
              >
                {t.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* ═══════════════ MCP TAB ═══════════════ */}
      {tab === 'mcp' && (
        <div className="space-y-4">
          {/* 安全脱敏徽条 */}
          <div
            className="px-4 py-2.5 rounded-lg border flex items-center gap-2.5 text-xs"
            style={{
              borderColor: 'var(--tone-good)',
              backgroundColor: 'var(--tone-good-soft)',
              color: 'var(--tone-good)',
            }}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              安全脱敏保护：所有密钥值已在服务端剥离，前端仅展示脱敏键名（<span className="font-telemetry">envKeys / headerKeys</span>）。
            </span>
          </div>

          {/* 各工具配置文件概览 */}
          {mcpData?.configFiles && mcpData.configFiles.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
              {mcpData.configFiles.map((cf) => {
                const meta = MCP_TOOL_META[cf.tool];
                return (
                  <div
                    key={`${cf.tool}-${cf.path}`}
                    className="tower-inset p-3 space-y-1 min-w-0"
                    title={cf.path}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: meta?.colorVar ?? 'var(--signal)' }} />
                        {meta?.label ?? cf.tool}
                      </span>
                      <span
                        className="font-telemetry text-[10px]"
                        style={{ color: cf.exists ? 'var(--tone-good)' : 'var(--text-muted)' }}
                      >
                        {cf.exists ? `${cf.serverCount} 服务` : '未配置'}
                      </span>
                    </div>
                    <div className="font-telemetry text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                      {shortenPath(cf.path, 3)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {mcpError && (
            <div
              className="p-3.5 rounded-md border text-xs"
              style={{
                borderColor: 'var(--tone-bad)',
                backgroundColor: 'var(--tone-bad-soft)',
                color: 'var(--tone-bad)',
              }}
            >
              {mcpError}
            </div>
          )}

          {/* 诊断告警横幅 */}
          {diagnostics.length > 0 && (
            <div className="tower-card overflow-hidden">
              <div
                className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-rail)',
                }}
              >
                <div className="flex items-center gap-2.5 flex-wrap">
                  <TelemetryEyebrow accent>
                    DIAGNOSTICS // {alertDiagnosticsCount} 严重告警
                  </TelemetryEyebrow>
                  {infoDiagnosticsCount > 0 && (
                    <span
                      className="font-telemetry text-[10px] px-1.5 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--tone-info-soft)', color: 'var(--tone-info)' }}
                    >
                      +{infoDiagnosticsCount} 提示 (info)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 max-w-full overflow-x-auto no-scrollbar whitespace-nowrap">
                  {(['all', 'error', 'warn', 'info'] as const).map((sev) => {
                    const active = diagFilter === sev;
                    return (
                      <button
                        key={sev}
                        type="button"
                        onClick={() => setDiagFilter(sev)}
                        className="shrink-0 px-2 py-0.5 rounded font-telemetry text-[10px] uppercase border"
                        style={{
                          borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                          backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-inset)',
                          color: active ? 'var(--signal)' : 'var(--text-muted)',
                        }}
                      >
                        {sev}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {filteredDiagnostics.map((d) => {
                  const sm = SEVERITY_META[d.severity] ?? SEVERITY_META.info;
                  const SevIcon = sm.Icon;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => focusServer(d.serverName)}
                      className="w-full text-left px-3.5 sm:px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-start gap-2.5 sm:gap-3 transition-colors hover:bg-[var(--bg-elevated)]"
                    >
                      <span
                        className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-telemetry text-[10px] shrink-0"
                        style={{ backgroundColor: sm.bg, color: sm.color }}
                      >
                        <SevIcon className="w-3 h-3" />
                        {sm.label}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-xs">
                          <span className="font-telemetry font-medium break-all" style={{ color: 'var(--text-primary)' }}>
                            {d.tool} / "{d.serverName}"
                          </span>
                          <span
                            className="font-telemetry text-[10px] px-1 rounded break-all"
                            style={{ backgroundColor: 'var(--bg-inset)', color: 'var(--text-muted)' }}
                          >
                            {d.code}
                          </span>
                        </div>
                        <div className="text-xs break-words" style={{ color: 'var(--text-secondary)' }}>
                          {d.message}
                        </div>
                        {d.suggestion && (
                          <div className="text-[11px] break-words" style={{ color: 'var(--text-muted)' }}>
                            建议：{d.suggestion}
                          </div>
                        )}
                      </div>
                      <span className="font-telemetry text-[10px] shrink-0 self-center ml-auto sm:ml-0" style={{ color: 'var(--signal)' }}>
                        定位 →
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Server × 工具覆盖矩阵 */}
          <div className="tower-card overflow-hidden">
            {mcpLoading && !mcpData ? (
              <div className="p-5 space-y-2.5">
                {Array.from({ length: 6 }).map((_, i) => (
                  <SkeletonBlock key={i} className="h-16 w-full" />
                ))}
              </div>
            ) : servers.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="w-5 h-5" />}
                title="未检测到 MCP Server 配置"
                description={`${ALL_MCP_TOOLS.length} 端工具配置文件中暂无已注册的 MCP 服务。`}
              />
            ) : (
              <>
                {/* 移动端 Server 诊断卡片流 */}
                <div className="block md:hidden divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                  {servers.map((srv) => {
                    const isHighlighted = highlightedServer === srv.name;
                    const configuredTools = ALL_MCP_TOOLS.filter((toolId) => Boolean(srv.instances?.[toolId]));
                    const missingTools = ALL_MCP_TOOLS.filter((toolId) => !srv.instances?.[toolId]);

                    return (
                      <div
                        key={srv.name}
                        ref={(el) => {
                          serverCardRefs.current[srv.name] = el;
                        }}
                        className="p-3.5 space-y-2.5 transition-colors min-w-0"
                        style={{
                          backgroundColor: isHighlighted ? 'var(--signal-soft)' : 'transparent',
                          boxShadow: isHighlighted ? 'inset 3px 0 0 var(--signal)' : undefined,
                        }}
                      >
                        <div className="flex items-start justify-between gap-2 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <span
                              className="font-telemetry text-xs font-semibold break-all"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {srv.name}
                            </span>
                            {srv.hasAlert && (
                              <AlertTriangle
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: 'var(--tone-warn)' }}
                              />
                            )}
                          </div>
                          <span
                            className="font-telemetry text-[10px] px-1.5 py-0.5 rounded shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-inset)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            {srv.tools?.length ?? configuredTools.length}/{ALL_MCP_TOOLS.length} 端
                          </span>
                        </div>

                        <div className="space-y-2">
                          {configuredTools.map((toolId) => {
                            const inst = srv.instances?.[toolId];
                            if (!inst) return null;
                            const meta = MCP_TOOL_META[toolId];
                            const keys = [...(inst.envKeys ?? []), ...(inst.headerKeys ?? [])];
                            const cmdOrUrl = inst.url
                              ? inst.url
                              : [inst.command, ...(inst.args ?? [])].filter(Boolean).join(' ');

                            return (
                              <div
                                key={toolId}
                                className="p-2.5 rounded-md border space-y-1.5 min-w-0"
                                style={{
                                  borderColor: inst.disabled ? 'var(--tone-warn)' : 'var(--border-hairline)',
                                  backgroundColor: 'var(--bg-inset)',
                                  opacity: inst.disabled ? 0.72 : 1,
                                }}
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium mr-0.5">
                                    <span
                                      className="w-2 h-2 rounded-full shrink-0"
                                      style={{ backgroundColor: meta?.colorVar ?? 'var(--signal)' }}
                                    />
                                    <span>{meta?.label ?? toolId}</span>
                                  </span>
                                  <span
                                    className="font-telemetry text-[9px] uppercase px-1.5 py-0.5 rounded"
                                    style={{
                                      backgroundColor: 'var(--bg-elevated)',
                                      color: 'var(--signal)',
                                    }}
                                  >
                                    {inst.transport}
                                  </span>
                                  <span
                                    className="font-telemetry text-[9px] uppercase px-1 py-0.5 rounded"
                                    style={{
                                      backgroundColor: 'var(--bg-surface)',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    {inst.scope}
                                  </span>
                                  {inst.disabled && (
                                    <span
                                      className="font-telemetry text-[9px] px-1.5 py-0.5 rounded"
                                      style={{
                                        backgroundColor: 'var(--tone-warn-soft)',
                                        color: 'var(--tone-warn)',
                                      }}
                                    >
                                      DISABLED
                                    </span>
                                  )}
                                </div>

                                {cmdOrUrl && (
                                  <div
                                    className="font-telemetry text-[10px] leading-snug break-all"
                                    style={{ color: 'var(--text-secondary)' }}
                                  >
                                    {cmdOrUrl}
                                  </div>
                                )}

                                {keys.length > 0 && (
                                  <div className="flex flex-wrap gap-1 pt-0.5">
                                    {keys.map((k) => (
                                      <span
                                        key={k}
                                        className="inline-flex items-center gap-1 font-telemetry text-[9px] px-1.5 py-0.5 rounded border max-w-full break-all"
                                        style={{
                                          borderColor: 'var(--border-hairline)',
                                          backgroundColor: 'var(--bg-elevated)',
                                          color: 'var(--text-primary)',
                                        }}
                                      >
                                        <Lock className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--tone-good)' }} />
                                        {k}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {missingTools.length > 0 && (
                          <div className="text-[10px] font-telemetry" style={{ color: 'var(--text-muted)' }}>
                            未配置：{missingTools.map((t) => MCP_TOOL_META[t]?.label ?? t).join(' · ')}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* 桌面端 Server × 工具宽表 */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full border-collapse min-w-[1500px]">
                  <thead>
                    <tr
                      className="border-b text-left"
                      style={{
                        borderColor: 'var(--border-strong)',
                        backgroundColor: 'var(--bg-rail)',
                      }}
                    >
                      <th className="py-3 px-4 font-telemetry text-[10px] uppercase tracking-wider w-[190px]" style={{ color: 'var(--text-muted)' }}>
                        MCP Server ({servers.length})
                      </th>
                      {ALL_MCP_TOOLS.map((toolId) => {
                        const meta = MCP_TOOL_META[toolId];
                        return (
                          <th key={toolId} className="py-3 px-3 font-telemetry text-[11px] font-medium">
                            <span className="inline-flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: meta.colorVar }} />
                              {meta.label}
                            </span>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {servers.map((srv) => {
                      const isHighlighted = highlightedServer === srv.name;
                      return (
                        <tr
                          key={srv.name}
                          ref={(el) => {
                            serverRowRefs.current[srv.name] = el;
                          }}
                          className="border-b align-top transition-colors"
                          style={{
                            borderColor: isHighlighted ? 'var(--signal)' : 'var(--border-hairline)',
                            backgroundColor: isHighlighted ? 'var(--signal-soft)' : 'transparent',
                            boxShadow: isHighlighted ? 'inset 3px 0 0 var(--signal)' : undefined,
                          }}
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <span className="font-telemetry text-xs font-medium break-all" style={{ color: 'var(--text-primary)' }}>
                                {srv.name}
                              </span>
                              {srv.hasAlert && (
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--tone-warn)' }} />
                              )}
                            </div>
                            <div className="font-telemetry text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>
                              覆盖 {srv.tools?.length ?? 0}/{ALL_MCP_TOOLS.length} 端
                            </div>
                          </td>

                          {ALL_MCP_TOOLS.map((toolId) => {
                            const inst = srv.instances?.[toolId];
                            if (!inst) {
                              return (
                                <td key={toolId} className="py-3 px-3">
                                  <div
                                    className="h-full min-h-[54px] rounded-md border border-dashed flex items-center justify-center font-telemetry text-[11px]"
                                    style={{
                                      borderColor: 'var(--border-hairline)',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    —
                                  </div>
                                </td>
                              );
                            }

                            const keys = [...(inst.envKeys ?? []), ...(inst.headerKeys ?? [])];
                            return (
                              <td key={toolId} className="py-3 px-3 max-w-[230px]">
                                <div
                                  className="p-2.5 rounded-md border space-y-1.5"
                                  style={{
                                    borderColor: inst.disabled ? 'var(--tone-warn)' : 'var(--border-hairline)',
                                    backgroundColor: 'var(--bg-inset)',
                                    opacity: inst.disabled ? 0.72 : 1,
                                  }}
                                >
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      className="font-telemetry text-[9px] uppercase px-1.5 py-0.5 rounded"
                                      style={{
                                        backgroundColor: 'var(--bg-elevated)',
                                        color: 'var(--signal)',
                                      }}
                                    >
                                      {inst.transport}
                                    </span>
                                    <span
                                      className="font-telemetry text-[9px] uppercase px-1 py-0.5 rounded"
                                      style={{
                                        backgroundColor: 'var(--bg-surface)',
                                        color: 'var(--text-muted)',
                                      }}
                                    >
                                      {inst.scope}
                                    </span>
                                    {inst.disabled && (
                                      <span
                                        className="font-telemetry text-[9px] px-1.5 py-0.5 rounded"
                                        style={{
                                          backgroundColor: 'var(--tone-warn-soft)',
                                          color: 'var(--tone-warn)',
                                        }}
                                      >
                                        DISABLED
                                      </span>
                                    )}
                                  </div>

                                  {(inst.command || inst.url) && (
                                    <div
                                      className="font-telemetry text-[10px] leading-snug break-all"
                                      style={{ color: 'var(--text-secondary)' }}
                                      title={[inst.command, ...(inst.args ?? [])].filter(Boolean).join(' ') || inst.url || ''}
                                    >
                                      {inst.url
                                        ? inst.url
                                        : [inst.command, ...(inst.args ?? [])].filter(Boolean).join(' ')}
                                    </div>
                                  )}

                                  {keys.length > 0 && (
                                    <div className="flex flex-wrap gap-1 pt-0.5">
                                      {keys.map((k) => (
                                        <span
                                          key={k}
                                          className="inline-flex items-center gap-1 font-telemetry text-[9px] px-1.5 py-0.5 rounded border"
                                          style={{
                                            borderColor: 'var(--border-hairline)',
                                            backgroundColor: 'var(--bg-elevated)',
                                            color: 'var(--text-primary)',
                                          }}
                                        >
                                          <Lock className="w-2.5 h-2.5" style={{ color: 'var(--tone-good)' }} />
                                          {k}
                                        </span>
                                      ))}
                                    </div>
                                  )}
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
        </div>
      )}

      {/* ═══════════════ RULES TAB ═══════════════ */}
      {tab === 'rules' && (
        <div className="space-y-4">
          {/* 200K 上下文预算分色堆积横条 */}
          <div className="tower-card p-4 space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2.5 sm:gap-3">
              <div className="min-w-0">
                <TelemetryEyebrow accent>CONTEXT BUDGET // 200K WINDOW</TelemetryEyebrow>
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 mt-1">
                  <span className="font-telemetry text-2xl font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {formatTokens(totalTokens)}
                  </span>
                  <span className="font-telemetry text-xs" style={{ color: 'var(--text-muted)' }}>
                    / 200K Tokens
                  </span>
                  <span
                    className="font-telemetry text-xs font-medium px-2 py-0.5 rounded"
                    style={{
                      backgroundColor:
                        budgetPct >= 30
                          ? 'var(--tone-bad-soft)'
                          : budgetPct >= 15
                            ? 'var(--tone-warn-soft)'
                            : 'var(--tone-good-soft)',
                      color:
                        budgetPct >= 30
                          ? 'var(--tone-bad)'
                          : budgetPct >= 15
                            ? 'var(--tone-warn)'
                            : 'var(--tone-good)',
                    }}
                  >
                    {budgetPct.toFixed(1)}%
                  </span>
                </div>
              </div>
              <div className="font-telemetry text-xs flex flex-wrap items-center gap-x-4 gap-y-1" style={{ color: 'var(--text-secondary)' }}>
                <span>文件数: {rulesData?.totalFiles ?? ruleFiles.length}</span>
                <span>总体积: {formatBytes(rulesData?.totalBytes)}</span>
              </div>
            </div>

            {/* 自适应 SVG 分色堆积横条 */}
            <div className="space-y-1.5">
              <svg
                viewBox="0 0 1000 28"
                preserveAspectRatio="none"
                className="w-full h-7 rounded-md overflow-hidden block"
                role="img"
                aria-label={`Rules 占用 200K 上下文预算 ${budgetPct.toFixed(1)}%`}
              >
                <rect x="0" y="0" width="1000" height="28" fill="var(--bg-inset)" />
                {/* 刻度线 */}
                {[250, 500, 750].map((x) => (
                  <line
                    key={x}
                    x1={x}
                    y1="0"
                    x2={x}
                    y2="28"
                    stroke="var(--border-strong)"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                ))}
                {(() => {
                  let offset = 0;
                  return budgetSegments.map((seg) => {
                    const width = Math.max(4, (seg.tokens / BUDGET_200K) * 1000);
                    const clippedWidth = Math.min(width, Math.max(0, 1000 - offset));
                    const rect = (
                      <rect
                        key={seg.id}
                        x={offset}
                        y="2"
                        width={clippedWidth}
                        height="24"
                        rx="2"
                        fill={seg.color}
                      >
                        <title>{`${seg.label}: ${formatTokens(seg.tokens)} tokens`}</title>
                      </rect>
                    );
                    offset += clippedWidth + 2;
                    return rect;
                  });
                })()}
              </svg>
              <div className="flex justify-between font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                <span>0</span>
                <span>50K (25%)</span>
                <span>100K (50%)</span>
                <span>150K (75%)</span>
                <span>200K (100%)</span>
              </div>
            </div>

            {budgetSegments.length > 0 && (
              <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] pt-1">
                {budgetSegments.map((seg) => (
                  <span key={seg.id} className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: seg.color }} />
                    <span className="font-telemetry truncate max-w-[160px]">{seg.label}</span>
                    <span className="font-telemetry" style={{ color: 'var(--text-muted)' }}>
                      {formatTokens(seg.tokens)}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 对比浮现条 + 筛选 */}
          <div className="tower-card p-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div className="w-full md:w-auto min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar whitespace-nowrap md:flex-wrap">
              {(['all', 'global', 'workspace', 'tool', 'plugin'] as const).map((sc) => {
                const active = scopeFilter === sc;
                return (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => setScopeFilter(sc)}
                    className="shrink-0 px-2.5 py-1 rounded-md border font-telemetry text-[11px] uppercase"
                    style={{
                      borderColor: active ? 'var(--border-accent)' : 'var(--border-hairline)',
                      backgroundColor: active ? 'var(--signal-soft)' : 'var(--bg-inset)',
                      color: active ? 'var(--signal)' : 'var(--text-secondary)',
                    }}
                  >
                    {sc === 'all' ? `ALL (${ruleFiles.length})` : sc}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full md:w-auto md:flex-1 md:justify-end min-w-0">
              {selectedRuleIds.length > 0 && (
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  {selectedRuleIds.length === 2 ? (
                    <button
                      type="button"
                      onClick={handleCompareRules}
                      className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium animate-reveal whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--signal)',
                        color: 'var(--bg-canvas)',
                      }}
                    >
                      <GitCompare className="w-3.5 h-3.5 shrink-0" />
                      对比所选 2 份 Rules
                    </button>
                  ) : (
                    <span className="font-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      再勾选 1 份即可对比
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedRuleIds([])}
                    className="p-1.5 rounded border hover:opacity-80 shrink-0"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-muted)',
                    }}
                    title="清除勾选"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="relative w-full md:w-auto min-w-0 md:min-w-[200px] md:max-w-xs md:flex-1">
                <Search
                  className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  type="text"
                  value={ruleSearch}
                  onChange={(e) => setRuleSearch(e.target.value)}
                  placeholder="搜索规则名称、路径或工具…"
                  className="w-full pl-8 pr-3 py-1.5 rounded-md border text-xs focus:outline-none"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--bg-inset)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>
          </div>

          {rulesError && (
            <div
              className="p-3.5 rounded-md border text-xs"
              style={{
                borderColor: 'var(--tone-bad)',
                backgroundColor: 'var(--tone-bad-soft)',
                color: 'var(--tone-bad)',
              }}
            >
              {rulesError}
            </div>
          )}

          {/* 规则文件表格 */}
          <div className="tower-card overflow-hidden">
            {rulesLoading && !rulesData ? (
              <div className="p-5 space-y-2.5">
                {Array.from({ length: 6 }).map((_, i) => (
                  <SkeletonBlock key={i} className="h-12 w-full" />
                ))}
              </div>
            ) : filteredRules.length === 0 ? (
              <EmptyState
                icon={<FileText className="w-5 h-5" />}
                title="没有匹配的规则文件"
                description="可切换作用域筛选或清空搜索关键词。"
              />
            ) : (
              <>
                {/* 移动端 Rules 卡片流 */}
                <div className="block md:hidden divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                  {filteredRules.map((rule) => {
                    const sm = SCOPE_META[rule.scope] ?? SCOPE_META.global;
                    const checked = selectedRuleIds.includes(rule.id);
                    const pctOf200k = (rule.estimatedTokens / BUDGET_200K) * 100;
                    return (
                      <div
                        key={rule.id}
                        onClick={() => openRuleReader(rule)}
                        className="p-3.5 flex items-start gap-2.5 cursor-pointer transition-colors hover:bg-[var(--bg-elevated)] min-w-0"
                        style={{
                          backgroundColor: checked ? 'var(--signal-soft)' : 'transparent',
                        }}
                      >
                        <div
                          className="pt-0.5 pr-0.5 shrink-0"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRuleSelect(rule.id);
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {}}
                            aria-label={`选择 ${rule.name} 参与对比`}
                            className="w-4 h-4 accent-[var(--signal)] cursor-pointer"
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-start justify-between gap-2 min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                              <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--signal)' }} />
                              <span
                                className="text-xs font-medium truncate"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                {rule.name}
                              </span>
                              {rule.isSymlink && (
                                <Link2 className="w-3 h-3 shrink-0" style={{ color: 'var(--tone-teal)' }} />
                              )}
                            </div>
                            <span
                              className="font-telemetry text-xs font-semibold tabular-nums shrink-0"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {formatTokens(rule.estimatedTokens)}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-telemetry">
                            <span
                              className="px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: sm.bg, color: sm.color }}
                            >
                              {sm.label}
                            </span>
                            <span style={{ color: 'var(--text-secondary)' }}>
                              {rule.toolOrPlugin}
                            </span>
                            <span style={{ color: 'var(--text-muted)' }}>
                              {rule.lines} 行 · {formatBytes(rule.bytes)}
                            </span>
                          </div>

                          <div
                            className="font-telemetry text-[10px] truncate"
                            style={{ color: 'var(--text-muted)' }}
                            title={rule.path}
                          >
                            {shortenPath(rule.path, 4)}
                          </div>

                          <div
                            className="h-1 rounded-full overflow-hidden w-full"
                            style={{ backgroundColor: 'var(--bg-inset)' }}
                          >
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.min(100, Math.max(3, pctOf200k * 4))}%`,
                                backgroundColor:
                                  pctOf200k >= 10
                                    ? 'var(--tone-bad)'
                                    : pctOf200k >= 4
                                      ? 'var(--tone-warn)'
                                      : 'var(--signal)',
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 桌面端 Rules 宽表 */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full border-collapse min-w-[820px]">
                  <thead>
                    <tr
                      className="border-b text-left font-telemetry text-[10px] uppercase tracking-wider"
                      style={{
                        borderColor: 'var(--border-strong)',
                        backgroundColor: 'var(--bg-rail)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <th className="py-2.5 px-3 w-14 text-center whitespace-nowrap">对比</th>
                      <th className="py-2.5 px-3">规则文件 / 路径</th>
                      <th className="py-2.5 px-3 w-[100px]">作用域</th>
                      <th className="py-2.5 px-3 w-[120px]">所属工具</th>
                      <th className="py-2.5 px-3 w-[140px] text-right">CJK / ASCII</th>
                      <th className="py-2.5 px-3 w-[120px] text-right">估算 Token</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRules.map((rule) => {
                      const sm = SCOPE_META[rule.scope] ?? SCOPE_META.global;
                      const checked = selectedRuleIds.includes(rule.id);
                      const pctOf200k = (rule.estimatedTokens / BUDGET_200K) * 100;
                      return (
                        <tr
                          key={rule.id}
                          onClick={() => openRuleReader(rule)}
                          className="border-b cursor-pointer transition-colors hover:bg-[var(--bg-elevated)]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: checked ? 'var(--signal-soft)' : 'transparent',
                          }}
                        >
                          <td
                            className="py-2.5 px-3 text-center"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleRuleSelect(rule.id);
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {}}
                              className="accent-[var(--signal)] cursor-pointer"
                            />
                          </td>
                          <td className="py-2.5 px-3 max-w-[360px]">
                            <div className="flex items-center gap-2 min-w-0">
                              <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--signal)' }} />
                              <span className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                                {rule.name}
                              </span>
                              {rule.isSymlink && (
                                <Link2 className="w-3 h-3 shrink-0" style={{ color: 'var(--tone-teal)' }} />
                              )}
                            </div>
                            <div
                              className="font-telemetry text-[10px] truncate mt-0.5 pl-5"
                              style={{ color: 'var(--text-muted)' }}
                              title={rule.path}
                            >
                              {shortenPath(rule.path, 4)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className="font-telemetry text-[10px] px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: sm.bg, color: sm.color }}
                            >
                              {sm.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-telemetry text-xs" style={{ color: 'var(--text-secondary)' }}>
                            {rule.toolOrPlugin}
                          </td>
                          <td className="py-2.5 px-3 text-right font-telemetry text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            {formatNumber(rule.cjkChars)} / {formatNumber(rule.asciiChars)}
                            <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              {rule.lines} 行 · {formatBytes(rule.bytes)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="font-telemetry text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                              {formatTokens(rule.estimatedTokens)}
                            </div>
                            <div
                              className="h-1.5 rounded-full overflow-hidden mt-1 ml-auto w-20"
                              style={{ backgroundColor: 'var(--bg-inset)' }}
                            >
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${Math.min(100, Math.max(3, pctOf200k * 4))}%`,
                                  backgroundColor:
                                    pctOf200k >= 10 ? 'var(--tone-bad)' : pctOf200k >= 4 ? 'var(--tone-warn)' : 'var(--signal)',
                                }}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Rules 阅读抽屉 */}
      <SlideDrawer
        open={readingRule !== null}
        onClose={() => setReadingRule(null)}
        allowExpand
        eyebrow="RULE // READER"
        title={readingRule?.name ?? '规则文件'}
        headerActions={
          <div
            className="inline-flex rounded p-0.5 border"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-inset)',
            }}
          >
            <button
              type="button"
              onClick={() => setRuleViewMode('render')}
              className="px-2 py-0.5 rounded text-[11px]"
              style={{
                backgroundColor: ruleViewMode === 'render' ? 'var(--bg-elevated)' : 'transparent',
                color: ruleViewMode === 'render' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              渲染
            </button>
            <button
              type="button"
              onClick={() => setRuleViewMode('source')}
              className="px-2 py-0.5 rounded text-[11px]"
              style={{
                backgroundColor: ruleViewMode === 'source' ? 'var(--bg-elevated)' : 'transparent',
                color: ruleViewMode === 'source' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              源码
            </button>
          </div>
        }
      >
        <div className="p-4 sm:p-5 pb-safe space-y-4">
          {readingRule && (
            <div className="tower-inset p-3 font-telemetry text-[11px] flex flex-wrap gap-x-4 gap-y-1" style={{ color: 'var(--text-secondary)' }}>
              <span className="break-all">{readingRule.path}</span>
              <span>{formatTokens(readingRule.estimatedTokens)} tokens</span>
              <span>{readingRule.lines} 行</span>
              <span>{formatBytes(readingRule.bytes)}</span>
            </div>
          )}

          {ruleContentLoading ? (
            <div className="space-y-2.5">
              <SkeletonBlock className="h-6 w-2/3" />
              <SkeletonBlock className="h-6 w-full" />
              <SkeletonBlock className="h-48 w-full" />
            </div>
          ) : ruleViewMode === 'render' ? (
            <div className="tower-card p-5">
              <SafeMarkdown content={ruleContent || '*文件为空*'} />
            </div>
          ) : (
            <pre
              className="tower-inset p-4 font-telemetry text-xs leading-relaxed whitespace-pre-wrap break-words m-0"
              style={{ color: 'var(--text-primary)' }}
            >
              {ruleContent}
            </pre>
          )}
        </div>
      </SlideDrawer>

      {/* Rules 双份 Diff 抽屉 */}
      <SlideDrawer
        open={diffDrawerOpen}
        onClose={() => setDiffDrawerOpen(false)}
        wide
        allowExpand
        eyebrow="RULES // SIDE-BY-SIDE DIFF"
        title="规则文件差异对比"
      >
        <div className="p-4 sm:p-5 pb-safe">
          {rulesDiffLoading && <SkeletonBlock className="h-80 w-full" />}
          {!rulesDiffLoading && rulesDiffError && (
            <div
              className="p-4 rounded-md border text-xs"
              style={{
                borderColor: 'var(--tone-bad)',
                backgroundColor: 'var(--tone-bad-soft)',
                color: 'var(--tone-bad)',
              }}
            >
              {rulesDiffError}
            </div>
          )}
          {!rulesDiffLoading && rulesDiff && <SideBySideDiffView diff={rulesDiff} />}
        </div>
      </SlideDrawer>
    </div>
  );
};
