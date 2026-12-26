import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): State {
    const message = error instanceof Error ? error.message : String(error ?? '未知渲染异常');
    return { hasError: true, message };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[AgentOps ErrorBoundary]', error, info);
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen bg-dot-grid flex items-center justify-center p-6">
        <div className="tower-card max-w-lg w-full p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
              style={{ background: 'var(--tone-bad-soft)', color: 'var(--tone-bad)' }}
            >
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <div className="font-telemetry text-[11px] uppercase tracking-[0.16em]" style={{ color: 'var(--tone-bad)' }}>
                SYSTEM // RENDER FAULT
              </div>
              <h2 className="font-display-serif text-lg font-semibold mt-0.5">控制塔视图遇到意外错误</h2>
            </div>
          </div>
          <pre
            className="tower-inset p-3 text-xs font-telemetry overflow-x-auto whitespace-pre-wrap break-all"
            style={{ color: 'var(--text-secondary)' }}
          >
            {this.state.message}
          </pre>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors"
              style={{ background: 'var(--signal)', color: '#0c0b0a' }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              重新加载视图
            </button>
          </div>
        </div>
      </div>
    );
  }
}
