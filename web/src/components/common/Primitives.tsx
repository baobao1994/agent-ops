import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Info, Maximize2, Minimize2, X } from 'lucide-react';
import type { SourceTool } from '../../types/contracts';
import { SOURCE_META } from '../../lib/theme';

/* ─── Telemetry Eyebrow ─── */
export const TelemetryEyebrow: React.FC<{
  children: React.ReactNode;
  className?: string;
  accent?: boolean;
}> = ({ children, className = '', accent = false }) => (
  <div
    className={`font-telemetry text-[10px] uppercase tracking-[0.16em] font-medium ${className}`}
    style={{ color: accent ? 'var(--signal)' : 'var(--text-muted)' }}
  >
    {children}
  </div>
);

/* ─── Source Mineral Badge ─── */
export const SourceBadge: React.FC<{
  source: SourceTool;
  compact?: boolean;
  className?: string;
}> = ({ source, compact = false, className = '' }) => {
  const meta = SOURCE_META[source] ?? { label: source, short: source.slice(0, 3).toUpperCase(), cssVar: 'var(--signal)' };
  return (
    <span
      className={`inline-flex items-center gap-1.5 font-telemetry text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] border shrink-0 ${className}`}
      style={{
        borderColor: 'var(--border-hairline)',
        backgroundColor: 'var(--bg-elevated)',
        color: 'var(--text-primary)',
      }}
    >
      <span
        className="w-1.5 h-1.5 rounded-full shrink-0"
        style={{ backgroundColor: meta.cssVar }}
      />
      {compact ? meta.short : meta.label}
    </span>
  );
};

/* ─── Right Slide-Over Drawer ─── */
interface SlideDrawerProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  eyebrow?: string;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  wide?: boolean;
  allowExpand?: boolean;
}

export const SlideDrawer: React.FC<SlideDrawerProps> = ({
  open,
  onClose,
  title,
  eyebrow,
  headerActions,
  children,
  wide = false,
  allowExpand = false,
}) => {
  const [expanded, setExpanded] = useState(wide);

  useEffect(() => {
    setExpanded(wide);
  }, [wide, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const widthClass = expanded
    ? 'w-full md:w-[min(1260px,84vw)]'
    : 'w-full md:w-[min(880px,62vw)]';

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 transition-opacity"
        style={{ backgroundColor: 'rgba(0, 0, 0, 0.52)', backdropFilter: 'blur(2px)' }}
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        className={`relative z-10 h-full max-h-[100dvh] flex flex-col animate-drawer-in md:border-l ${widthClass}`}
        style={{
          maxWidth: '100vw',
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--drawer-shadow)',
        }}
      >
        <header
          className="px-3.5 sm:px-5 py-3 sm:py-3.5 border-b flex flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-rail)' }}
        >
          <div className="min-w-0 flex-1 basis-[180px]">
            {eyebrow && <TelemetryEyebrow accent>{eyebrow}</TelemetryEyebrow>}
            <div className="font-display-serif text-sm sm:text-base font-semibold truncate mt-0.5">
              {title}
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap justify-end shrink-0">
            {headerActions}
            {allowExpand && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                title={expanded ? '收窄抽屉' : '展开至宽幅 Diff 模式 (84vw)'}
                className="hidden md:inline-flex p-1.5 rounded-md border transition-colors hover:opacity-90"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-elevated)' }}
              >
                {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="关闭 (Esc)"
              className="p-1.5 rounded-md border transition-colors hover:opacity-90"
              style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-elevated)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden pb-safe">{children}</div>
      </aside>
    </div>,
    document.body
  );
};

/* ─── Empty State ─── */
export const EmptyState: React.FC<{
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}> = ({ icon, title, description, action }) => (
  <div className="flex flex-col items-center justify-center py-14 px-6 text-center">
    {icon && (
      <div
        className="w-11 h-11 rounded-lg flex items-center justify-center mb-3 border"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-muted)',
        }}
      >
        {icon}
      </div>
    )}
    <div className="font-display-serif text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
      {title}
    </div>
    {description && (
      <p className="text-xs mt-1.5 max-w-md leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        {description}
      </p>
    )}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

/* ─── Confirm Dialog ─── */
export const ConfirmDialog: React.FC<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({
  open,
  title,
  description,
  confirmLabel = '确认执行',
  danger = false,
  busy = false,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-3">
      <div
        className="fixed inset-0"
        style={{ backgroundColor: 'rgba(0, 0, 0, 0.58)', backdropFilter: 'blur(2px)' }}
        onClick={onCancel}
      />
      <div
        className="relative z-10 tower-card max-w-md w-full max-h-[85dvh] overflow-y-auto p-5 space-y-4 animate-reveal"
        style={{ borderColor: danger ? 'var(--tone-bad)' : 'var(--border-strong)' }}
      >
        <div>
          <TelemetryEyebrow accent={!danger}>{danger ? 'DESTRUCTIVE ACTION' : 'CONFIRMATION'}</TelemetryEyebrow>
          <h3 className="font-display-serif text-base font-semibold mt-1">{title}</h3>
          <p className="text-xs mt-2 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {description}
          </p>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-3 py-1.5 rounded-md text-xs border transition-colors"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-elevated)' }}
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="px-3.5 py-1.5 rounded-md text-xs font-medium transition-opacity disabled:opacity-50"
            style={{
              backgroundColor: danger ? 'var(--tone-bad)' : 'var(--signal)',
              color: danger ? '#fff' : '#0c0b0a',
            }}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

/* ─── Skeleton Block ─── */
export const SkeletonBlock: React.FC<{ className?: string }> = ({ className = 'h-6 w-full' }) => (
  <div
    className={`rounded animate-pulse ${className}`}
    style={{ backgroundColor: 'var(--bg-elevated)' }}
  />
);

/* ─── Toast System ─── */
type ToastTone = 'good' | 'bad' | 'info';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastCtx {
  push: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastCtx>({ push: () => {} });

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);

  const push = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setItems((prev) => [...prev.slice(-3), { id, tone, message }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    }, 3600);
  }, []);

  return (
    <ToastContext.Provider value={{ push }}>
      {children}
      <div className="fixed bottom-4 right-4 z-[70] flex flex-col gap-2 pointer-events-none">
        {items.map((t) => {
          const toneColor =
            t.tone === 'good'
              ? 'var(--tone-good)'
              : t.tone === 'bad'
                ? 'var(--tone-bad)'
                : 'var(--signal)';
          const Icon = t.tone === 'good' ? CheckCircle2 : t.tone === 'bad' ? AlertCircle : Info;
          return (
            <div
              key={t.id}
              className="pointer-events-auto tower-card px-3.5 py-2.5 flex items-center gap-2.5 text-xs shadow-lg animate-reveal max-w-sm"
              style={{ borderColor: toneColor }}
            >
              <Icon className="w-4 h-4 shrink-0" style={{ color: toneColor }} />
              <span style={{ color: 'var(--text-primary)' }}>{t.message}</span>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastCtx {
  return useContext(ToastContext);
}
