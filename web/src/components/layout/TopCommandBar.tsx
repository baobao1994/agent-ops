import React from 'react';
import { Moon, RefreshCw, Search, Sun } from 'lucide-react';
import type { NavSection } from '../../types/contracts';
import type { IndexStreamState } from '../../lib/api';
import { formatDurationMs, formatNumber } from '../../lib/format';
import { SOURCE_META, type ThemeMode } from '../../lib/theme';

interface TopCommandBarProps {
  activeSection: NavSection;
  indexStream: IndexStreamState;
  onOpenPalette: () => void;
  onTriggerSync: () => void;
  triggeringSync?: boolean;
  metaCountLabel?: string;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
}

const SECTION_TITLES: Record<NavSection, { code: string; en: string; zh: string }> = {
  cockpit: { code: '01', en: 'COMMAND COCKPIT', zh: '控制塔总览' },
  archaeology: { code: '02', en: 'SESSION ARCHAEOLOGY', zh: '会话考古' },
  skills: { code: '03', en: 'SKILLS MATRIX', zh: 'Skills 资产矩阵' },
  inspector: { code: '04', en: 'MCP & RULES INSPECTOR', zh: 'MCP 与规则体检' },
  vault: { code: '05', en: 'EXPERIENCE VAULT', zh: '经验卡与收藏' },
};

export const TopCommandBar: React.FC<TopCommandBarProps> = ({
  activeSection,
  indexStream,
  onOpenPalette,
  onTriggerSync,
  triggeringSync = false,
  metaCountLabel,
  theme,
  onToggleTheme,
}) => {
  const sec = SECTION_TITLES[activeSection];
  const st = indexStream.status;
  const isRunning = st?.state === 'running' || triggeringSync;

  const activeSourceLabel = indexStream.activeSource
    ? SOURCE_META[indexStream.activeSource]?.short ?? indexStream.activeSource.toUpperCase()
    : null;
  const hasProgressNumbers = indexStream.activeTotal > 0;
  const pct = hasProgressNumbers
    ? Math.min(100, Math.round((indexStream.activeProcessed / indexStream.activeTotal) * 100))
    : 0;

  return (
    <header
      className="h-[52px] shrink-0 px-3 md:px-4 lg:px-6 border-b flex items-center justify-between gap-2 md:gap-3 relative z-20"
      style={{
        backgroundColor: 'var(--bg-rail)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {/* 左区：移动端紧凑 AO 徽标 + 中文短标题 / 桌面端完整英文编号眉标 + 计数 */}
      <div className="flex items-center gap-2 min-w-0 shrink-0 md:hidden">
        <span
          className="w-[26px] h-[26px] rounded-[6px] border flex items-center justify-center shrink-0"
          style={{
            backgroundColor: 'var(--signal-soft)',
            borderColor: 'var(--border-accent)',
          }}
        >
          <span
            className="font-display-serif text-[12px] font-bold leading-none tracking-tight"
            style={{ color: 'var(--signal)' }}
          >
            AO
          </span>
        </span>
        <span
          className="text-[13px] font-semibold tracking-tight whitespace-nowrap"
          style={{ color: 'var(--text-primary)' }}
        >
          {sec.zh}
        </span>
      </div>

      <div className="hidden md:flex items-center gap-2.5 min-w-0 shrink-0">
        <span
          className="font-telemetry text-[10.5px] uppercase tracking-[0.16em] font-semibold"
          style={{ color: 'var(--signal)' }}
        >
          {sec.code} // {sec.en}
        </span>
        <span className="hidden xl:inline text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
          {sec.zh}
        </span>
        {metaCountLabel && (
          <span
            className="hidden sm:inline-flex items-center font-telemetry text-[10px] px-1.5 py-0.5 rounded border tabular-nums"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-muted)',
            }}
          >
            {metaCountLabel}
          </span>
        )}
      </div>

      {/* 中区：⌘K Spotlight 全局秒搜触发栏 */}
      <div className="flex-1 flex justify-end md:justify-center max-w-lg min-w-0 md:px-2">
        <button
          type="button"
          onClick={onOpenPalette}
          aria-label="全局聚合秒搜"
          className="w-auto md:w-full h-8 px-2.5 md:px-3 rounded-md border flex items-center justify-between gap-1.5 md:gap-2 text-xs transition-colors hover:border-[var(--border-accent)]"
          style={{
            backgroundColor: 'var(--bg-inset)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-muted)',
          }}
        >
          <span className="flex items-center gap-1.5 md:gap-2 min-w-0">
            <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--signal)' }} />
            <span className="md:hidden text-[11px] whitespace-nowrap">搜索</span>
            <span className="hidden md:inline truncate">全局聚合秒搜：会话 · Skills · 经验卡 · MCP…</span>
          </span>
          <kbd
            className="font-telemetry text-[10px] px-1.5 py-0.5 rounded border shrink-0 hidden md:inline-block"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          >
            ⌘K
          </kbd>
        </button>
      </div>

      {/* 右区：SSE 实时索引心跳胶囊 + 增量同步按钮 + 移动端主题切换 */}
      <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
        {isRunning ? (
          <div
            className="relative overflow-hidden h-8 px-2 md:px-3 rounded-md border flex items-center gap-1.5 md:gap-2 font-telemetry text-[10.5px] tabular-nums"
            style={{
              backgroundColor: 'var(--signal-soft)',
              borderColor: 'var(--border-accent)',
              color: 'var(--signal)',
            }}
          >
            <span
              className="w-2 h-2 rounded-full animate-pulse-ring shrink-0"
              style={{ backgroundColor: 'var(--signal)' }}
            />
            <span className="md:hidden whitespace-nowrap">
              {hasProgressNumbers ? `${pct}%` : '同步'}
            </span>
            <span className="hidden md:inline whitespace-nowrap">
              {activeSourceLabel ? (
                <>
                  {activeSourceLabel}{' '}
                  {hasProgressNumbers
                    ? `${formatNumber(indexStream.activeProcessed)}/${formatNumber(indexStream.activeTotal)} · ${pct}%`
                    : '同步中'}
                </>
              ) : (
                '索引同步中…'
              )}
            </span>
            {/* 底部微光进度条 */}
            <div
              className="absolute bottom-0 left-0 right-0 h-[2px] overflow-hidden"
              style={{ backgroundColor: 'var(--bg-inset)' }}
            >
              {hasProgressNumbers ? (
                <div
                  className="h-full transition-all duration-300"
                  style={{ width: `${pct}%`, backgroundColor: 'var(--signal)' }}
                />
              ) : (
                <div
                  className="h-full w-1/3 animate-shimmer"
                  style={{ backgroundColor: 'var(--signal)' }}
                />
              )}
            </div>
          </div>
        ) : (
          <div
            className="hidden md:flex items-center gap-2 h-8 px-2.5 rounded-md border font-telemetry text-[10px] tabular-nums"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
            title={st?.lastError ? `上次错误: ${st.lastError}` : '实时 SSE 索引流状态'}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor:
                  st?.state === 'error'
                    ? 'var(--tone-bad)'
                    : indexStream.connected
                      ? 'var(--tone-good)'
                      : 'var(--tone-warn)',
              }}
            />
            <span>
              {st?.state === 'error'
                ? `同步异常${st.lastError ? `: ${st.lastError.slice(0, 24)}` : ''}`
                : st?.totalSessions
                  ? `${formatNumber(st.totalSessions)} 会话`
                  : '待同步'}
            </span>
            {st?.durationMs != null && (
              <span style={{ color: 'var(--text-muted)' }}>· {formatDurationMs(st.durationMs)}</span>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onTriggerSync}
          disabled={isRunning}
          aria-label={isRunning ? '索引同步中' : '增量同步'}
          className="h-8 px-2 md:px-2.5 rounded-md border inline-flex items-center gap-1.5 text-[11px] font-medium transition-colors disabled:opacity-55 hover:border-[var(--border-accent)]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-primary)',
          }}
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${isRunning ? 'animate-spin' : ''}`}
            style={{ color: isRunning ? 'var(--signal)' : 'var(--text-secondary)' }}
          />
          <span className="hidden md:inline">{isRunning ? '同步中' : '增量同步'}</span>
        </button>

        {onToggleTheme && theme && (
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? '切换至宣纸浅色主题' : '切换至墨岩深色主题'}
            className="inline-flex md:hidden h-8 w-8 items-center justify-center rounded-md border transition-colors"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
              color: theme === 'dark' ? 'var(--signal)' : 'var(--text-primary)',
            }}
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        )}
      </div>
    </header>
  );
};
