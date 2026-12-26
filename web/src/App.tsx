import React, { useCallback, useEffect, useState } from 'react';
import type {
  ArchaeologyFilterPreset,
  InspectorPreset,
  NavSection,
  SkillsFilterPreset,
  VaultPreset,
} from './types/contracts';
import { api, useIndexStream } from './lib/api';
import { useTheme } from './lib/theme';
import { formatNumber } from './lib/format';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { ToastProvider, useToast } from './components/common/Primitives';
import { NavRail } from './components/layout/NavRail';
import { TopCommandBar } from './components/layout/TopCommandBar';
import { CommandPalette } from './components/layout/CommandPalette';
import { CockpitPage } from './pages/CockpitPage';
import { ArchaeologyPage } from './pages/ArchaeologyPage';
import { SkillsMatrixPage } from './pages/SkillsMatrixPage';
import { InspectorPage } from './pages/InspectorPage';
import { VaultPage } from './pages/VaultPage';

const ControlTowerShell: React.FC = () => {
  const [theme, toggleTheme] = useTheme();
  const toast = useToast();
  const indexStream = useIndexStream();

  const [section, setSection] = useState<NavSection>('cockpit');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [triggeringSync, setTriggeringSync] = useState(false);

  const [archaeologyPreset, setArchaeologyPreset] = useState<ArchaeologyFilterPreset | null>(null);
  const [skillsPreset, setSkillsPreset] = useState<SkillsFilterPreset | null>(null);
  const [inspectorPreset, setInspectorPreset] = useState<InspectorPreset | null>(null);
  const [vaultPreset, setVaultPreset] = useState<VaultPreset | null>(null);

  const [skillsAlertCount, setSkillsAlertCount] = useState(0);
  const [mcpAlertCount, setMcpAlertCount] = useState(0);
  const [totalSessionsCount, setTotalSessionsCount] = useState<number | null>(null);

  const refreshHealthSummary = useCallback(() => {
    api
      .getCockpitOverview({ days: 90 })
      .then((res) => {
        setSkillsAlertCount((res.assetHealth.driftedSkills ?? 0) + (res.assetHealth.brokenSymlinks ?? 0));
        setMcpAlertCount(res.assetHealth.mcpAlerts ?? 0);
        setTotalSessionsCount(res.kpis.totalSessions ?? 0);
      })
      .catch(() => {
        // 静默容错，交由页面自身展示状态
      });
  }, []);

  // 初始化与每次索引完成时刷新资产告警徽点与会话数
  useEffect(() => {
    refreshHealthSummary();
  }, [refreshHealthSummary, indexStream.completedTick]);

  // 全局 ⌘K / Ctrl+K 唤起聚合秒搜
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleTriggerSync = async () => {
    if (triggeringSync || indexStream.status?.state === 'running') return;
    setTriggeringSync(true);
    try {
      await api.triggerIndexSync({ full: false });
      toast.push('已触发增量索引同步，实时进度见右上角', 'info');
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '触发同步失败', 'bad');
    } finally {
      window.setTimeout(() => setTriggeringSync(false), 600);
    }
  };

  const openArchaeologyWith = useCallback((preset: ArchaeologyFilterPreset) => {
    setArchaeologyPreset(preset);
    setSection('archaeology');
  }, []);

  const openSessionInArchaeology = useCallback((sessionId: string) => {
    setArchaeologyPreset({ openSessionId: sessionId });
    setSection('archaeology');
  }, []);

  const openSkillsWith = useCallback((preset: SkillsFilterPreset) => {
    setSkillsPreset(preset);
    setSection('skills');
  }, []);

  const openInspectorWith = useCallback((preset: InspectorPreset) => {
    setInspectorPreset(preset);
    setSection('inspector');
  }, []);

  const openVaultWith = useCallback((preset: VaultPreset) => {
    setVaultPreset(preset);
    setSection('vault');
  }, []);

  const handleCockpitHealth = useCallback(
    (summary: { skillsAlerts: number; mcpAlerts: number; totalSessions: number }) => {
      setSkillsAlertCount(summary.skillsAlerts);
      setMcpAlertCount(summary.mcpAlerts);
      setTotalSessionsCount(summary.totalSessions);
    },
    []
  );

  const metaCountLabel =
    section === 'cockpit' || section === 'archaeology'
      ? totalSessionsCount != null
        ? `${formatNumber(totalSessionsCount)} SESSIONS`
        : undefined
      : section === 'skills'
        ? skillsAlertCount > 0
          ? `${skillsAlertCount} ALERTS`
          : 'SYNCED'
        : section === 'inspector'
          ? mcpAlertCount > 0
            ? `${mcpAlertCount} ALERTS`
            : 'HEALTHY'
          : undefined;

  return (
    <div className="h-[100dvh] w-screen flex flex-col md:flex-row overflow-hidden bg-dot-grid" style={{ color: 'var(--text-primary)' }}>
      {/* 桌面端 60px 左侧窄图标主航道 / 移动端底部 5 键原生导航栏 */}
      <NavRail
        active={section}
        onSelect={setSection}
        theme={theme}
        onToggleTheme={toggleTheme}
        connected={indexStream.connected}
        syncing={indexStream.status?.state === 'running' || triggeringSync}
        skillsAlertCount={skillsAlertCount}
        mcpAlertCount={mcpAlertCount}
      />

      {/* 主画布 */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        <TopCommandBar
          activeSection={section}
          indexStream={indexStream}
          onOpenPalette={() => setPaletteOpen(true)}
          onTriggerSync={() => void handleTriggerSync()}
          triggeringSync={triggeringSync}
          metaCountLabel={metaCountLabel}
          theme={theme}
          onToggleTheme={toggleTheme}
        />

        <main className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          <ErrorBoundary key={section}>
            {section === 'cockpit' && (
              <CockpitPage
                completedTick={indexStream.completedTick}
                onOpenArchaeology={openArchaeologyWith}
                onOpenSkills={openSkillsWith}
                onOpenInspector={openInspectorWith}
                onOpenVault={openVaultWith}
                onHealthLoaded={handleCockpitHealth}
              />
            )}

            {section === 'archaeology' && (
              <ArchaeologyPage
                preset={archaeologyPreset}
                onConsumePreset={() => setArchaeologyPreset(null)}
                completedTick={indexStream.completedTick}
                onStarChanged={refreshHealthSummary}
              />
            )}

            {section === 'skills' && (
              <SkillsMatrixPage
                preset={skillsPreset}
                onConsumePreset={() => setSkillsPreset(null)}
                onAssetChanged={refreshHealthSummary}
              />
            )}

            {section === 'inspector' && (
              <InspectorPage
                preset={inspectorPreset}
                onConsumePreset={() => setInspectorPreset(null)}
              />
            )}

            {section === 'vault' && (
              <VaultPage
                preset={vaultPreset}
                onConsumePreset={() => setVaultPreset(null)}
                onOpenSession={openSessionInArchaeology}
              />
            )}
          </ErrorBoundary>
        </main>
      </div>

      {/* 全局 ⌘K 聚合秒搜弹窗 */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onOpenSession={openSessionInArchaeology}
        onOpenSkill={(skillName) => openSkillsWith({ openSkillName: skillName })}
        onOpenVaultCard={(cardId) => openVaultWith({ tab: 'cards', openCardId: cardId })}
        onOpenMcpServer={(serverName) => openInspectorWith({ tab: 'mcp', highlightServer: serverName })}
      />
    </div>
  );
};

export function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <ControlTowerShell />
      </ToastProvider>
    </ErrorBoundary>
  );
}

export default App;
