import React from 'react';
import {
  Activity,
  History,
  Grid2x2Check,
  ShieldAlert,
  BookmarkCheck,
  Moon,
  Sun,
} from 'lucide-react';
import type { NavSection } from '../../types/contracts';
import type { ThemeMode } from '../../lib/theme';

interface NavRailProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  connected: boolean;
  syncing: boolean;
  skillsAlertCount?: number;
  mcpAlertCount?: number;
}

interface NavItemConfig {
  id: NavSection;
  code: string;
  label: string;
  mobileLabel: string;
  en: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItemConfig[] = [
  { id: 'cockpit', code: '01', label: '控制塔总览', mobileLabel: '总览', en: 'COCKPIT', icon: Activity },
  { id: 'archaeology', code: '02', label: '会话考古', mobileLabel: '考古', en: 'ARCHAEOLOGY', icon: History },
  { id: 'skills', code: '03', label: 'Skills 矩阵', mobileLabel: 'Skills', en: 'SKILLS MATRIX', icon: Grid2x2Check },
  { id: 'inspector', code: '04', label: 'MCP & 规则', mobileLabel: '体检', en: 'INSPECTOR', icon: ShieldAlert },
  { id: 'vault', code: '05', label: '经验库', mobileLabel: '金库', en: 'VAULT', icon: BookmarkCheck },
];

export const NavRail: React.FC<NavRailProps> = ({
  active,
  onSelect,
  theme,
  onToggleTheme,
  connected,
  syncing,
  skillsAlertCount = 0,
  mcpAlertCount = 0,
}) => {
  const getAlertCount = (id: NavSection): number => {
    if (id === 'skills') return skillsAlertCount;
    if (id === 'inspector') return mcpAlertCount;
    return 0;
  };

  return (
    <>
      {/* 桌面端：60px 左侧图标主航道 */}
      <aside
        aria-label="主导航栏"
        className="hidden md:flex md:order-first w-[60px] shrink-0 h-full flex-col items-center py-3 border-r relative z-30 select-none"
        style={{
          backgroundColor: 'var(--bg-rail)',
          borderColor: 'var(--border-hairline)',
        }}
      >
      {/* 顶部 AO 控制塔印章徽标 */}
      <button
        type="button"
        onClick={() => onSelect('cockpit')}
        title="AgentOps Control Tower"
        className="w-10 h-10 rounded-[7px] flex flex-col items-center justify-center border mb-5 transition-transform active:scale-95 relative group"
        style={{
          backgroundColor: 'var(--signal-soft)',
          borderColor: 'var(--border-accent)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08)',
        }}
      >
        <span
          className="font-display-serif text-[15px] font-bold leading-none tracking-tight"
          style={{ color: 'var(--signal)' }}
        >
          AO
        </span>
        <span
          className="font-telemetry text-[7px] leading-none tracking-[0.14em] mt-0.5"
          style={{ color: 'var(--text-muted)' }}
        >
          OPS
        </span>
      </button>

      {/* 5 主航道图标 */}
      <nav className="flex-1 flex flex-col items-center gap-2 w-full">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          const alertCount = getAlertCount(item.id);
          return (
            <div key={item.id} className="relative w-full flex justify-center group">
              {/* 左缘 2px 信号竖条 */}
              <span
                className="absolute left-0 top-1/2 -translate-y-1/2 w-[2px] rounded-r transition-all duration-200"
                style={{
                  height: isActive ? '26px' : '0px',
                  backgroundColor: 'var(--signal)',
                  opacity: isActive ? 1 : 0,
                }}
              />

              <button
                type="button"
                onClick={() => onSelect(item.id)}
                aria-current={isActive ? 'page' : undefined}
                aria-label={`${item.code} ${item.label}`}
                className="relative w-10 h-10 rounded-lg flex items-center justify-center border transition-all duration-150"
                style={{
                  backgroundColor: isActive ? 'var(--signal-soft)' : 'transparent',
                  borderColor: isActive ? 'var(--border-accent)' : 'transparent',
                  color: isActive ? 'var(--signal)' : 'var(--text-secondary)',
                }}
              >
                <Icon className="w-[18px] h-[18px]" />

                {/* 告警徽点 */}
                {alertCount > 0 && (
                  <span
                    className="absolute top-1.5 right-1.5 min-w-[14px] h-[14px] px-0.5 rounded-full font-telemetry text-[8.5px] font-bold flex items-center justify-center leading-none border"
                    style={{
                      backgroundColor: item.id === 'skills' ? 'var(--tone-warn)' : 'var(--tone-bad)',
                      color: '#0c0b0a',
                      borderColor: 'var(--bg-rail)',
                    }}
                  >
                    {alertCount > 9 ? '9+' : alertCount}
                  </span>
                )}
              </button>

              {/* 悬停右侧等宽胶囊提示 */}
              <div
                className="pointer-events-none opacity-0 translate-x-[-4px] group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-150 absolute left-[58px] top-1/2 -translate-y-1/2 whitespace-nowrap px-2.5 py-1.5 rounded-md border shadow-xl z-50 flex items-center gap-2"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <span className="font-telemetry text-[10px] tracking-[0.12em]" style={{ color: 'var(--signal)' }}>
                  {item.code} // {item.en}
                </span>
                <span className="text-[11px]" style={{ color: 'var(--text-primary)' }}>
                  {item.label}
                </span>
                {alertCount > 0 && (
                  <span
                    className="font-telemetry text-[9.5px] px-1 rounded"
                    style={{
                      backgroundColor: 'var(--tone-bad-soft)',
                      color: 'var(--tone-bad)',
                    }}
                  >
                    {alertCount}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </nav>

      {/* 底部：主题一键切换 + SSE 心跳指示灯 */}
      <div className="flex flex-col items-center gap-3 pt-3 border-t w-9" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="relative group">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? '切换至宣纸浅色主题' : '切换至墨岩深色主题'}
            className="w-9 h-9 rounded-lg flex items-center justify-center border transition-colors hover:opacity-90"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
              color: theme === 'dark' ? 'var(--signal)' : 'var(--text-primary)',
            }}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <div
            className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute left-[50px] top-1/2 -translate-y-1/2 whitespace-nowrap px-2 py-1 rounded border text-[10.5px] font-telemetry z-50"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            {theme === 'dark' ? '宣纸档案 · Light' : '墨岩琥珀 · Dark'}
          </div>
        </div>

        <div
          className="relative group flex items-center justify-center w-6 h-6"
          aria-label={connected ? (syncing ? '索引同步中' : 'SSE 心跳已连接') : 'SSE 连接断开'}
        >
          <span
            className={`w-2.5 h-2.5 rounded-full ${syncing ? 'animate-pulse-ring' : ''}`}
            style={{
              backgroundColor: !connected
                ? 'var(--tone-bad)'
                : syncing
                  ? 'var(--signal)'
                  : 'var(--tone-good)',
              boxShadow: !connected
                ? '0 0 8px var(--tone-bad)'
                : syncing
                  ? '0 0 10px var(--signal)'
                  : '0 0 8px var(--tone-good)',
            }}
          />
          <div
            className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute left-[44px] top-1/2 -translate-y-1/2 whitespace-nowrap px-2 py-1 rounded border text-[10px] font-telemetry z-50"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-secondary)',
            }}
          >
            {!connected ? 'SSE DISCONNECTED' : syncing ? 'INDEX SYNCING' : 'HEARTBEAT OK'}
          </div>
        </div>
      </div>
      </aside>

      {/* 移动端：底部 5 键原生导航栏 */}
      <nav
        aria-label="移动端主导航栏"
        className="flex md:hidden order-last w-full shrink-0 border-t pb-safe relative z-30 select-none"
        style={{
          backgroundColor: 'var(--bg-rail)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="grid grid-cols-5 w-full">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.id;
            const alertCount = getAlertCount(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect(item.id)}
                aria-current={isActive ? 'page' : undefined}
                aria-label={`${item.code} ${item.label}`}
                className="relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] px-1 pt-1.5 pb-1 transition-colors active:opacity-80"
                style={{
                  backgroundColor: isActive ? 'var(--signal-soft)' : 'transparent',
                  color: isActive ? 'var(--signal)' : 'var(--text-secondary)',
                }}
              >
                {/* 激活态顶部 2px 信号横条 */}
                <span
                  className="absolute top-0 left-3 right-3 h-[2px] rounded-b transition-all duration-150"
                  style={{
                    backgroundColor: 'var(--signal)',
                    opacity: isActive ? 1 : 0,
                  }}
                />

                <span className="relative flex items-center justify-center">
                  <Icon className="w-[18px] h-[18px]" />
                  {alertCount > 0 && (
                    <span
                      className="absolute -top-1 -right-2 min-w-[14px] h-[14px] px-0.5 rounded-full font-telemetry text-[8px] font-bold flex items-center justify-center leading-none border"
                      style={{
                        backgroundColor: item.id === 'skills' ? 'var(--tone-warn)' : 'var(--tone-bad)',
                        color: '#0c0b0a',
                        borderColor: 'var(--bg-rail)',
                      }}
                    >
                      {alertCount > 9 ? '9+' : alertCount}
                    </span>
                  )}
                </span>

                <span
                  className="text-[10px] leading-tight font-medium tracking-tight"
                  style={{ color: isActive ? 'var(--signal)' : 'var(--text-secondary)' }}
                >
                  {item.mobileLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
};
