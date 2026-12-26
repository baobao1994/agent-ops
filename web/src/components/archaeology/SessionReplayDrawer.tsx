import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FolderCheck,
  FolderX,
  GitBranch,
  Link2,
  Play,
  RefreshCw,
  Sparkles,
  Star,
  Terminal,
  User,
  Bot,
  Wrench,
  X,
} from 'lucide-react';
import type {
  SessionDetailResponse,
  SessionResumeGuide,
  SubagentNode,
  TimelineStep,
  TimelineToolCall,
} from '../../types/contracts';
import { api, isAbortError } from '../../lib/api';
import {
  cleanSessionTitle,
  cleanShellCommand,
  formatDateTime,
  formatDurationMs,
  formatPercent,
  formatTokens,
  shortenPath,
  triggerTextDownload,
} from '../../lib/format';
import { SOURCE_META } from '../../lib/theme';
import {
  EmptyState,
  SkeletonBlock,
  SlideDrawer,
  SourceBadge,
  TelemetryEyebrow,
  useToast,
} from '../common/Primitives';
import { SafeMarkdown } from '../common/SafeMarkdown';

type DrawerTab = 'timeline' | 'files' | 'shell' | 'tree' | 'resume';

interface SessionReplayDrawerProps {
  sessionId: string | null;
  onClose: () => void;
  onSwitchSession: (nextId: string) => void;
  onStarChanged?: (sessionId: string, starred: boolean) => void;
}

const OP_STYLE: Record<'read' | 'write' | 'edit' | 'delete', { label: string; color: string; bg: string }> = {
  read: { label: 'READ', color: 'var(--tone-info)', bg: 'var(--tone-info-soft)' },
  write: { label: 'WRITE', color: 'var(--tone-good)', bg: 'var(--tone-good-soft)' },
  edit: { label: 'EDIT', color: 'var(--tone-warn)', bg: 'var(--tone-warn-soft)' },
  delete: { label: 'DEL', color: 'var(--tone-bad)', bg: 'var(--tone-bad-soft)' },
};

function formatJsonSafe(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value ?? '');
  }
}

/* ─── Tool Call 折叠卡片 ─── */
const ToolCallCard: React.FC<{ call: TimelineToolCall }> = ({ call }) => {
  const isError =
    call.status === 'failed' ||
    Boolean(call.error) ||
    (call.exitCode != null && call.exitCode !== 0);
  const [open, setOpen] = useState(isError);

  return (
    <div
      className="rounded-md border overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-inset)',
        borderColor: isError ? 'rgba(224, 93, 77, 0.45)' : 'var(--border-hairline)',
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-elevated)] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          )}
          <Wrench className="w-3.5 h-3.5 shrink-0" style={{ color: isError ? 'var(--tone-bad)' : 'var(--tone-teal)' }} />
          <span className="font-telemetry text-[11.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
            {call.name}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {call.exitCode != null && (
            <span
              className="font-telemetry text-[9.5px] px-1.5 py-0.5 rounded"
              style={{
                backgroundColor: call.exitCode === 0 ? 'var(--tone-good-soft)' : 'var(--tone-bad-soft)',
                color: call.exitCode === 0 ? 'var(--tone-good)' : 'var(--tone-bad)',
              }}
            >
              exit {call.exitCode}
            </span>
          )}
          <span
            className="font-telemetry text-[9.5px] uppercase px-1.5 py-0.5 rounded"
            style={{
              backgroundColor: isError
                ? 'var(--tone-bad-soft)'
                : call.status === 'running'
                  ? 'var(--signal-soft)'
                  : 'var(--tone-good-soft)',
              color: isError
                ? 'var(--tone-bad)'
                : call.status === 'running'
                  ? 'var(--signal)'
                  : 'var(--tone-good)',
            }}
          >
            {call.status}
          </span>
        </div>
      </button>

      {open && (
        <div className="border-t p-3 space-y-2.5" style={{ borderColor: 'var(--border-hairline)' }}>
          {call.args !== undefined && call.args !== null && (
            <div>
              <div className="font-telemetry text-[9.5px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>
                INPUT ARGS
              </div>
              <pre
                className="p-2.5 rounded border text-[11px] font-telemetry overflow-x-auto max-h-52 whitespace-pre-wrap break-all"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                {formatJsonSafe(call.args)}
              </pre>
            </div>
          )}

          {call.error && (
            <div
              className="p-2.5 rounded border text-[11px] font-telemetry whitespace-pre-wrap break-all"
              style={{
                backgroundColor: 'var(--tone-bad-soft)',
                borderColor: 'var(--tone-bad)',
                color: 'var(--tone-bad)',
              }}
            >
              {call.error}
            </div>
          )}

          {call.output && (
            <div>
              <div className="font-telemetry text-[9.5px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>
                OUTPUT
              </div>
              <pre
                className="p-2.5 rounded border text-[11px] font-telemetry overflow-x-auto max-h-72 whitespace-pre-wrap break-words"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              >
                {call.output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* ─── 单步时间线项 ─── */
const StepBlock: React.FC<{ step: TimelineStep }> = ({ step }) => {
  const [thinkOpen, setThinkOpen] = useState(false);

  const usageTotal = step.usage
    ? step.usage.input + step.usage.cacheRead + step.usage.output + step.usage.reasoning
    : 0;

  if (step.kind === 'thinking' && !step.text && !step.toolCalls?.length) {
    return (
      <div
        className="rounded-md border overflow-hidden"
        style={{ backgroundColor: 'var(--bg-inset)', borderColor: 'var(--border-hairline)' }}
      >
        <button
          type="button"
          onClick={() => setThinkOpen((v) => !v)}
          className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-elevated)]"
        >
          <span className="flex items-center gap-2 font-telemetry text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            {thinkOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <Brain className="w-3.5 h-3.5" style={{ color: 'var(--signal)' }} />
            思考链 #{step.index + 1}
          </span>
          {step.usage?.reasoning ? (
            <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {formatTokens(step.usage.reasoning)} tok
            </span>
          ) : null}
        </button>
        {thinkOpen && step.thinking && (
          <div
            className="px-3.5 py-2.5 border-t text-xs leading-relaxed whitespace-pre-wrap break-words max-h-96 overflow-y-auto"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
          >
            {step.thinking}
          </div>
        )}
      </div>
    );
  }

  const isUser = step.kind === 'user';
  const isErr = step.kind === 'error';
  const isSys = step.kind === 'system';

  const leftBarColor = isUser
    ? 'var(--signal)'
    : isErr
      ? 'var(--tone-bad)'
      : isSys
        ? 'var(--text-muted)'
        : 'var(--tone-teal)';

  const RoleIcon = isUser ? User : isErr ? AlertTriangle : Bot;

  return (
    <div
      className="rounded-md border p-3.5 space-y-2.5"
      style={{
        backgroundColor: isUser ? 'var(--bg-elevated)' : isErr ? 'var(--tone-bad-soft)' : 'var(--bg-surface)',
        borderColor: isErr ? 'rgba(224, 93, 77, 0.45)' : 'var(--border-hairline)',
        borderLeftWidth: '3px',
        borderLeftColor: leftBarColor,
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RoleIcon className="w-3.5 h-3.5" style={{ color: leftBarColor }} />
          <span className="font-telemetry text-[10.5px] uppercase tracking-wider font-semibold" style={{ color: leftBarColor }}>
            {step.kind}
          </span>
          <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
            #{step.index + 1}
          </span>
          {step.model && (
            <span
              className="font-telemetry text-[9.5px] px-1.5 py-0.5 rounded"
              style={{ backgroundColor: 'var(--bg-inset)', color: 'var(--text-secondary)', border: '1px solid var(--border-hairline)' }}
            >
              {step.model}
            </span>
          )}
          {step.truncated && (
            <span
              className="font-telemetry text-[9.5px] px-1.5 py-0.5 rounded"
              style={{ backgroundColor: 'var(--tone-warn-soft)', color: 'var(--tone-warn)' }}
            >
              已截断
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 font-telemetry text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
          {usageTotal > 0 && step.usage && (
            <span
              className="px-1.5 py-0.5 rounded"
              style={{ backgroundColor: 'var(--bg-inset)', border: '1px solid var(--border-hairline)' }}
            >
              In {formatTokens(step.usage.input)}
              {step.usage.cacheRead > 0 && (
                <span style={{ color: 'var(--tone-teal)' }}> · Ca {formatTokens(step.usage.cacheRead)}</span>
              )}
              {' · '}Out {formatTokens(step.usage.output)}
            </span>
          )}
          {step.timestamp && <span>{formatDateTime(step.timestamp).slice(5)}</span>}
        </div>
      </div>

      {/* 内嵌思考链折叠块 */}
      {step.thinking && (
        <div className="rounded border overflow-hidden" style={{ backgroundColor: 'var(--bg-inset)', borderColor: 'var(--border-hairline)' }}>
          <button
            type="button"
            onClick={() => setThinkOpen((v) => !v)}
            className="w-full px-2.5 py-1.5 flex items-center gap-1.5 font-telemetry text-[10.5px] hover:bg-[var(--bg-elevated)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            {thinkOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            <Brain className="w-3 h-3" style={{ color: 'var(--signal)' }} />
            思考过程 ({formatTokens(step.thinking.length)} 字符)
          </button>
          {thinkOpen && (
            <div
              className="px-3 py-2 border-t text-xs leading-relaxed whitespace-pre-wrap break-words max-h-80 overflow-y-auto"
              style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
            >
              {step.thinking}
            </div>
          )}
        </div>
      )}

      {/* 正文 */}
      {step.text && (
        <div style={{ color: 'var(--text-primary)' }}>
          {isUser ? (
            <div className="text-[13px] leading-relaxed whitespace-pre-wrap break-words">{step.text}</div>
          ) : (
            <SafeMarkdown content={step.text} />
          )}
        </div>
      )}

      {/* 工具调用卡片 */}
      {step.toolCalls && step.toolCalls.length > 0 && (
        <div className="space-y-2 pt-1">
          {step.toolCalls.map((call, idx) => (
            <ToolCallCard key={call.callId || idx} call={call} />
          ))}
        </div>
      )}
    </div>
  );
};

/* ─── 递归编排树节点 ─── */
const TreeNodeView: React.FC<{
  node: SubagentNode;
  depth: number;
  onPick: (id: string) => void;
}> = ({ node, depth, onPick }) => {
  const meta = SOURCE_META[node.source];
  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => onPick(node.sessionId)}
        className="w-full text-left flex items-center justify-between gap-2 px-3 py-2 rounded-md border transition-colors hover:border-[var(--border-accent)]"
        style={{
          marginLeft: `${Math.min(depth * 22, 110)}px`,
          width: `calc(100% - ${Math.min(depth * 22, 110)}px)`,
          backgroundColor: node.isCurrent ? 'var(--signal-soft)' : 'var(--bg-inset)',
          borderColor: node.isCurrent ? 'var(--border-accent)' : 'var(--border-hairline)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {depth > 0 && (
            <span className="font-telemetry text-xs shrink-0" style={{ color: 'var(--text-muted)' }}>
              └─
            </span>
          )}
          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: meta?.cssVar ?? 'var(--signal)' }} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                {cleanSessionTitle(node.title, node.rawId)}
              </span>
              {node.isCurrent && (
                <span
                  className="font-telemetry text-[9px] px-1 py-0.5 rounded shrink-0"
                  style={{ backgroundColor: 'var(--signal)', color: 'var(--bg-canvas)' }}
                >
                  当前
                </span>
              )}
            </div>
            <div className="font-telemetry text-[10px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {node.role ? `${node.role} · ` : ''}
              {node.model || node.provider || node.source}
            </div>
          </div>
        </div>
        <span className="font-telemetry text-[10px] shrink-0" style={{ color: 'var(--text-secondary)' }}>
          {node.status || formatDateTime(node.updatedAt).slice(5)}
        </span>
      </button>

      {node.children.map((child) => (
        <TreeNodeView key={child.sessionId} node={child} depth={depth + 1} onPick={onPick} />
      ))}
    </div>
  );
};

/* ─── 主抽屉组件 ─── */
export const SessionReplayDrawer: React.FC<SessionReplayDrawerProps> = ({
  sessionId,
  onClose,
  onSwitchSession,
  onStarChanged,
}) => {
  const toast = useToast();
  const [detail, setDetail] = useState<SessionDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<DrawerTab>('timeline');
  const [copiedCmdIdx, setCopiedCmdIdx] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'markdown' | 'skill_draft' | null>(null);
  const [starred, setStarred] = useState(false);

  // 恢复会话指南按需加载状态
  const [resumeData, setResumeData] = useState<SessionResumeGuide | null>(null);
  const [resumeLoading, setResumeLoading] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [promptExpanded, setPromptExpanded] = useState(true);

  const resumeSeqRef = useRef(0);
  const resumeAbortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // 沉淀为经验卡表单
  const [vaultOpen, setVaultOpen] = useState(false);
  const [vaultTitle, setVaultTitle] = useState('');
  const [vaultTags, setVaultTags] = useState('');
  const [vaultMarkdown, setVaultMarkdown] = useState('');
  const [vaultCommands, setVaultCommands] = useState('');
  const [vaultFiles, setVaultFiles] = useState('');
  const [vaultSaving, setVaultSaving] = useState(false);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadDetail = useCallback(async (id: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = ++reqSeqRef.current;

    setLoading(true);
    setError(null);
    setVaultOpen(false);
    setTab('timeline');
    resumeAbortRef.current?.abort();
    setResumeData(null);
    setResumeError(null);
    setResumeLoading(false);
    setPromptExpanded(true);
    setCopiedKey(null);
    try {
      const res = await api.getSessionDetail(id, { signal: ac.signal });
      if (seq !== reqSeqRef.current) return;
      setDetail(res);
      setStarred(res.session.starred);
      if (res.resume) {
        setResumeData(res.resume);
      }
    } catch (err) {
      if (isAbortError(err) || seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载会话回放失败');
      setDetail(null);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!sessionId) {
      abortRef.current?.abort();
      resumeAbortRef.current?.abort();
      setDetail(null);
      setResumeData(null);
      setResumeError(null);
      setResumeLoading(false);
      return;
    }
    void loadDetail(sessionId);
    return () => {
      abortRef.current?.abort();
      resumeAbortRef.current?.abort();
    };
  }, [sessionId, loadDetail]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current != null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const loadResume = useCallback(async (id: string) => {
    resumeAbortRef.current?.abort();
    const ac = new AbortController();
    resumeAbortRef.current = ac;
    const seq = ++resumeSeqRef.current;

    setResumeLoading(true);
    setResumeError(null);
    try {
      const res = await api.getSessionResume(id, { signal: ac.signal });
      if (seq !== resumeSeqRef.current) return;
      setResumeData(res);
    } catch (err) {
      if (isAbortError(err) || seq !== resumeSeqRef.current) return;
      setResumeError(err instanceof Error ? err.message : '获取会话恢复指南失败');
    } finally {
      if (seq === resumeSeqRef.current) setResumeLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'resume' || !detail) return;
    if (detail.resume) {
      setResumeData(detail.resume);
      return;
    }
    if (resumeData?.sessionId === detail.session.id || resumeLoading || resumeError) return;
    void loadResume(detail.session.id);
  }, [tab, detail, resumeData, resumeLoading, resumeError, loadResume]);

  const handleToggleStar = async () => {
    if (!detail) return;
    const next = !starred;
    setStarred(next);
    try {
      await api.starSession(detail.session.id, { starred: next });
      onStarChanged?.(detail.session.id, next);
      toast.push(next ? '已加入收藏会话' : '已取消收藏', 'good');
    } catch (err) {
      setStarred(!next);
      toast.push(err instanceof Error ? err.message : '星标更新失败', 'bad');
    }
  };

  const handleExport = async (format: 'markdown' | 'skill_draft') => {
    if (!detail) return;
    setExporting(format);
    try {
      const res = await api.exportSession(detail.session.id, {
        format,
        includeThinking: false,
        includeToolOutput: format === 'markdown',
      });
      triggerTextDownload(res.filename, res.content);
      toast.push(
        format === 'markdown' ? `已导出 ${res.filename}` : `已另存 Skill 草稿 ${res.filename}`,
        'good'
      );
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '导出失败', 'bad');
    } finally {
      setExporting(null);
    }
  };

  const openVaultForm = () => {
    if (!detail) return;
    const s = detail.session;
    const cleanedTitle = cleanSessionTitle(s.title, `经验沉淀 · ${s.projectName || s.source}`);
    setVaultTitle(cleanedTitle);
    setVaultTags([s.source, s.projectName].filter(Boolean).join(', '));
    const snippetLines = detail.steps
      .filter((st) => st.kind === 'assistant' && st.text)
      .slice(-2)
      .map((st) => (st.text ?? '').slice(0, 600))
      .join('\n\n---\n\n');
    setVaultMarkdown(
      snippetLines || `来源会话：${cleanedTitle}\n\n工作区：${s.projectPath}\n\n（请补充可复用结论与踩坑要点）`
    );
    setVaultCommands(detail.shellCommands.slice(0, 12).map((c) => cleanShellCommand(c.command)).join('\n'));
    setVaultFiles(detail.touchedFiles.slice(0, 15).map((f) => f.path).join('\n'));
    setVaultOpen(true);
  };

  const handleSaveVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !vaultTitle.trim()) return;
    setVaultSaving(true);
    try {
      await api.createVaultCard({
        title: vaultTitle.trim(),
        tags: vaultTags
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean),
        sourceSessionId: detail.session.id,
        markdown: vaultMarkdown,
        commands: vaultCommands
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
        files: vaultFiles
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
      });
      setVaultOpen(false);
      toast.push('已沉淀为 Vault 经验卡', 'good');
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '保存经验卡失败', 'bad');
    } finally {
      setVaultSaving(false);
    }
  };

  const copyCommand = async (cmd: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmdIdx(idx);
      window.setTimeout(() => setCopiedCmdIdx(null), 1500);
    } catch {
      toast.push('剪贴板写入失败', 'bad');
    }
  };

  const copyWithKey = async (text: string, key: string, successMsg?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
      if (successMsg) toast.push(successMsg, 'good');
    } catch {
      toast.push('剪贴板写入失败', 'bad');
    }
  };

  const activeResume = detail?.resume ?? (resumeData?.sessionId === detail?.session.id ? resumeData : null);

  const sortedResumeCommands = useMemo(() => {
    if (!activeResume?.commands) return [];
    return [...activeResume.commands].sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));
  }, [activeResume]);

  const groupedFiles = useMemo(() => {
    const groups: Record<'write' | 'edit' | 'delete' | 'read', NonNullable<SessionDetailResponse['touchedFiles']>> = {
      write: [],
      edit: [],
      delete: [],
      read: [],
    };
    if (!detail) return groups;
    for (const f of detail.touchedFiles) {
      const ops = f.operations;
      if (ops.includes('delete')) groups.delete.push(f);
      else if (ops.includes('write')) groups.write.push(f);
      else if (ops.includes('edit')) groups.edit.push(f);
      else groups.read.push(f);
    }
    return groups;
  }, [detail]);

  const linkedNativeId = detail?.linkedNativeSummary?.sessionId ?? detail?.session.linkedNativeSessionId ?? null;
  const estimatedTokens = detail?.session.estimatedTokens ?? { input: 0, output: 0, total: 0 };
  const showEstimatedTokens =
    !!detail && detail.session.tokens.total === 0 && estimatedTokens.total > 0;

  const headerActions = detail ? (
    <div className="flex items-center gap-1.5 flex-wrap">
      <button
        type="button"
        onClick={() => setTab('resume')}
        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-[11px] font-semibold transition-colors"
        style={{
          backgroundColor: tab === 'resume' ? 'var(--signal)' : 'var(--signal-soft)',
          borderColor: 'var(--border-accent)',
          color: tab === 'resume' ? 'var(--bg-canvas)' : 'var(--signal)',
        }}
      >
        <Play className="w-3 h-3 fill-current" />
        <span>恢复会话</span>
      </button>

      <button
        type="button"
        onClick={() => void handleToggleStar()}
        title={starred ? '取消星标' : '星标收藏'}
        className="p-1.5 rounded-md border transition-colors"
        style={{
          borderColor: starred ? 'var(--border-accent)' : 'var(--border-hairline)',
          backgroundColor: starred ? 'var(--signal-soft)' : 'var(--bg-elevated)',
          color: starred ? 'var(--signal)' : 'var(--text-secondary)',
        }}
      >
        <Star className="w-3.5 h-3.5" fill={starred ? 'currentColor' : 'none'} />
      </button>

      <button
        type="button"
        onClick={openVaultForm}
        title="沉淀经验卡"
        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border text-[11px] font-medium transition-colors"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        <BookmarkPlus className="w-3.5 h-3.5" style={{ color: 'var(--signal)' }} />
        <span className="hidden sm:inline">沉淀经验卡</span>
      </button>

      <button
        type="button"
        disabled={exporting !== null}
        onClick={() => void handleExport('markdown')}
        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border text-[11px] transition-colors disabled:opacity-50"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
        title="导出 Markdown"
      >
        <Download className="w-3.5 h-3.5" />
        <span className="hidden md:inline">MD</span>
      </button>

      <button
        type="button"
        disabled={exporting !== null}
        onClick={() => void handleExport('skill_draft')}
        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border text-[11px] transition-colors disabled:opacity-50"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
        title="另存为 Skill 草稿"
      >
        <Sparkles className="w-3.5 h-3.5" />
        <span className="hidden md:inline">Skill</span>
      </button>
    </div>
  ) : null;

  return (
    <SlideDrawer
      open={Boolean(sessionId)}
      onClose={onClose}
      allowExpand
      eyebrow={detail ? `SESSION REPLAY // ${detail.session.source.toUpperCase()} · ${detail.replayMeta.loadedFrom}` : 'SESSION REPLAY'}
      title={detail ? cleanSessionTitle(detail.session.title) : '会话解剖回放'}
      headerActions={headerActions}
    >
      {loading && (
        <div className="p-5 space-y-3">
          <SkeletonBlock className="h-16 w-full" />
          <SkeletonBlock className="h-24 w-full" />
          <SkeletonBlock className="h-28 w-full" />
        </div>
      )}

      {error && !loading && (
        <EmptyState
          icon={<AlertTriangle className="w-5 h-5" />}
          title="会话回放加载失败"
          description={error}
          action={
            sessionId && (
              <button
                type="button"
                onClick={() => void loadDetail(sessionId)}
                className="px-3 py-1.5 rounded-md text-xs font-medium"
                style={{ backgroundColor: 'var(--signal)', color: 'var(--bg-canvas)' }}
              >
                重试
              </button>
            )
          }
        />
      )}

      {detail && !loading && (
        <div className="flex flex-col min-h-full">
          {/* 元信息摘要栏 */}
          <div
            className="px-3.5 sm:px-5 py-3 border-b space-y-2"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-inset)' }}
          >
            <div className="flex flex-wrap items-center gap-2 text-[11px] min-w-0">
              <SourceBadge source={detail.session.source} />
              <span className="font-telemetry" style={{ color: 'var(--text-secondary)' }}>
                {detail.session.primaryModel || 'unknown'}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>·</span>
              <span className="font-telemetry truncate max-w-full sm:max-w-[300px]" style={{ color: 'var(--text-secondary)' }}>
                {shortenPath(detail.session.projectPath, 3)}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>·</span>
              <span className="font-telemetry" style={{ color: 'var(--text-muted)' }}>
                {formatDateTime(detail.session.updatedAt)} · 加载 {formatDurationMs(detail.replayMeta.loadTimeMs)}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 font-telemetry text-[10.5px] tabular-nums">
                {detail.session.tokens.total > 0 ? (
                  <>
                    <span className="px-2 py-0.5 rounded border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                      Total <strong style={{ color: 'var(--text-primary)' }}>{formatTokens(detail.session.tokens.total)}</strong>
                    </span>
                    <span className="px-2 py-0.5 rounded border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)', color: 'var(--tone-teal)' }}>
                      Cache {formatPercent(detail.session.tokens.cacheHitRate, 1)}
                    </span>
                  </>
                ) : showEstimatedTokens ? (
                  <>
                    <span
                      className="px-2 py-0.5 rounded border"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                      title="本地无官方用量，按文本字符估算（非账单，不计入精确 Token 账本）"
                    >
                      估算 <strong>≈ {formatTokens(estimatedTokens.total)}</strong>{' '}
                      <span style={{ color: 'var(--text-secondary)' }}>
                        （输入≈{formatTokens(estimatedTokens.input)} · 输出≈{formatTokens(estimatedTokens.output)}）
                      </span>
                    </span>
                    <span
                      className="px-2 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--tone-warn-soft)', color: 'var(--tone-warn)' }}
                    >
                      非账单 · 本地无官方用量
                    </span>
                  </>
                ) : (
                  <>
                    <span className="px-2 py-0.5 rounded border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                      Total <strong style={{ color: 'var(--text-primary)' }}>{formatTokens(detail.session.tokens.total)}</strong>
                    </span>
                    <span className="px-2 py-0.5 rounded border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)', color: 'var(--tone-teal)' }}>
                      Cache {formatPercent(detail.session.tokens.cacheHitRate, 1)}
                    </span>
                  </>
                )}
                <span className="px-2 py-0.5 rounded border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}>
                  {detail.replayMeta.totalSteps} 步
                </span>
                {detail.replayMeta.truncatedSteps > 0 && (
                  <span className="px-2 py-0.5 rounded" style={{ backgroundColor: 'var(--tone-warn-soft)', color: 'var(--tone-warn)' }}>
                    {detail.replayMeta.truncatedSteps} 步已截断
                  </span>
                )}
              </div>

              {linkedNativeId && (
                <button
                  type="button"
                  onClick={() => onSwitchSession(linkedNativeId)}
                  className="inline-flex items-center gap-1.5 font-telemetry text-[10.5px] px-2.5 py-1 rounded-md border hover:opacity-90"
                  style={{
                    backgroundColor: 'var(--tone-teal-soft)',
                    borderColor: 'var(--tone-teal)',
                    color: 'var(--tone-teal)',
                  }}
                >
                  <Link2 className="w-3 h-3" />
                  跳原生 Token 账单
                  {detail.linkedNativeSummary && (
                    <span>({formatTokens(detail.linkedNativeSummary.tokens.total)})</span>
                  )}
                </button>
              )}
            </div>
          </div>

          {/* 内置：沉淀为经验卡表单 */}
          {vaultOpen && (
            <form
              onSubmit={(e) => void handleSaveVault(e)}
              className="mx-5 mt-4 p-4 rounded-lg border space-y-3 animate-reveal"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-accent)',
              }}
            >
              <div className="flex items-center justify-between">
                <TelemetryEyebrow accent>SAVE TO EXPERIENCE VAULT</TelemetryEyebrow>
                <button
                  type="button"
                  onClick={() => setVaultOpen(false)}
                  className="p-1 rounded hover:bg-[var(--bg-surface)]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    卡片标题
                  </span>
                  <input
                    required
                    value={vaultTitle}
                    onChange={(e) => setVaultTitle(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border text-xs outline-none focus:border-[var(--signal)]"
                    style={{
                      backgroundColor: 'var(--bg-inset)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    标签 (逗号或空格分隔)
                  </span>
                  <input
                    value={vaultTags}
                    onChange={(e) => setVaultTags(e.target.value)}
                    placeholder="docker, nginx, bugfix"
                    className="w-full px-2.5 py-1.5 rounded border text-xs outline-none focus:border-[var(--signal)]"
                    style={{
                      backgroundColor: 'var(--bg-inset)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                  Markdown 经验摘录
                </span>
                <textarea
                  rows={4}
                  value={vaultMarkdown}
                  onChange={(e) => setVaultMarkdown(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border text-xs font-telemetry outline-none focus:border-[var(--signal)]"
                  style={{
                    backgroundColor: 'var(--bg-inset)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    提取命令（每行一条）
                  </span>
                  <textarea
                    rows={3}
                    value={vaultCommands}
                    onChange={(e) => setVaultCommands(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border text-[11px] font-telemetry outline-none focus:border-[var(--signal)]"
                    style={{
                      backgroundColor: 'var(--bg-inset)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    触达文件（每行一个路径）
                  </span>
                  <textarea
                    rows={3}
                    value={vaultFiles}
                    onChange={(e) => setVaultFiles(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border text-[11px] font-telemetry outline-none focus:border-[var(--signal)]"
                    style={{
                      backgroundColor: 'var(--bg-inset)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setVaultOpen(false)}
                  className="px-3 py-1.5 rounded-md border text-xs"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={vaultSaving}
                  className="px-3.5 py-1.5 rounded-md text-xs font-medium disabled:opacity-50"
                  style={{ backgroundColor: 'var(--signal)', color: 'var(--bg-canvas)' }}
                >
                  {vaultSaving ? '保存中…' : '确认沉淀'}
                </button>
              </div>
            </form>
          )}

          {/* 5 切页导航 */}
          <div
            className="px-3.5 sm:px-5 pt-2.5 sm:pt-3 border-b flex items-center gap-1 shrink-0 overflow-x-auto no-scrollbar whitespace-nowrap"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {(
              [
                { id: 'timeline', label: `时间线 (${detail.steps.length})` },
                { id: 'files', label: `触达文件 (${detail.touchedFiles.length})` },
                { id: 'shell', label: `Shell 命令 (${detail.shellCommands.length})` },
                { id: 'tree', label: `编排树${detail.subagentTree ? '' : ' (0)'}` },
                { id: 'resume', label: '恢复会话' },
              ] as Array<{ id: DrawerTab; label: string }>
            ).map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className="shrink-0 inline-flex items-center gap-1 px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap"
                  style={{
                    borderColor: active ? 'var(--signal)' : 'transparent',
                    color: active ? 'var(--signal)' : t.id === 'resume' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {t.id === 'resume' && <Play className="w-3 h-3" style={{ color: active ? 'var(--signal)' : 'var(--signal)' }} />}
                  {t.label}
                </button>
              );
            })}
          </div>

          {/* Tab 内容区 */}
          <div className="p-3.5 sm:p-5 flex-1 min-w-0">
            {tab === 'timeline' && (
              <div className="space-y-3">
                {detail.steps.length === 0 ? (
                  <EmptyState title="暂无时间线步骤" description="该会话文件未包含可解析的消息步骤。" />
                ) : (
                  detail.steps.map((step) => <StepBlock key={step.index} step={step} />)
                )}
              </div>
            )}

            {tab === 'files' && (
              <div className="space-y-4">
                {detail.touchedFiles.length === 0 ? (
                  <EmptyState icon={<FileCode2 className="w-5 h-5" />} title="未检测到文件触达记录" />
                ) : (
                  (['write', 'edit', 'delete', 'read'] as const).map((groupKey) => {
                    const list = groupedFiles[groupKey];
                    if (list.length === 0) return null;
                    const st = OP_STYLE[groupKey];
                    return (
                      <div key={groupKey} className="space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span
                            className="font-telemetry text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ backgroundColor: st.bg, color: st.color }}
                          >
                            {st.label}
                          </span>
                          <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {list.length} 个文件
                          </span>
                        </div>
                        <div className="space-y-1">
                          {list.map((f) => (
                            <div
                              key={`${groupKey}-${f.path}`}
                              className="px-3 py-2 rounded-md border flex items-center justify-between gap-2"
                              style={{ backgroundColor: 'var(--bg-inset)', borderColor: 'var(--border-hairline)' }}
                            >
                              <span className="font-telemetry text-xs break-all" style={{ color: 'var(--text-primary)' }}>
                                {f.path}
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0 font-telemetry text-[10px]">
                                {f.operations.map((op) => (
                                  <span
                                    key={op}
                                    className="px-1 py-0.5 rounded"
                                    style={{ backgroundColor: OP_STYLE[op].bg, color: OP_STYLE[op].color }}
                                  >
                                    {OP_STYLE[op].label}
                                  </span>
                                ))}
                                <span style={{ color: 'var(--text-muted)' }}>×{f.count}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {tab === 'shell' && (
              <div className="space-y-2">
                {detail.shellCommands.length === 0 ? (
                  <EmptyState icon={<Terminal className="w-5 h-5" />} title="未检测到 Shell 命令记录" />
                ) : (
                  detail.shellCommands.map((rec, idx) => {
                    const cleanCmd = cleanShellCommand(rec.command);
                    return (
                    <div
                      key={`${rec.stepIndex}-${idx}`}
                      className="rounded-md border p-3 flex items-start justify-between gap-3"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: rec.isError || (rec.exitCode != null && rec.exitCode !== 0)
                          ? 'rgba(224, 93, 77, 0.45)'
                          : 'var(--border-hairline)',
                      }}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <pre className="font-telemetry text-xs whitespace-pre-wrap break-all" style={{ color: 'var(--text-primary)' }}>
                          <span style={{ color: 'var(--signal)' }}>$ </span>
                          {cleanCmd}
                        </pre>
                        <div className="flex items-center gap-2 font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          <span>Step #{rec.stepIndex + 1}</span>
                          {rec.exitCode != null && (
                            <span
                              className="px-1.5 py-0.5 rounded"
                              style={{
                                backgroundColor: rec.exitCode === 0 ? 'var(--tone-good-soft)' : 'var(--tone-bad-soft)',
                                color: rec.exitCode === 0 ? 'var(--tone-good)' : 'var(--tone-bad)',
                              }}
                            >
                              exit {rec.exitCode}
                            </span>
                          )}
                          {rec.isError && rec.exitCode == null && (
                            <span className="px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--tone-bad-soft)', color: 'var(--tone-bad)' }}>
                              ERROR
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyCommand(cleanCmd, idx)}
                        className="shrink-0 p-1.5 rounded border hover:border-[var(--border-accent)]"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-hairline)',
                          color: copiedCmdIdx === idx ? 'var(--tone-good)' : 'var(--text-secondary)',
                        }}
                        title="复制命令"
                      >
                        {copiedCmdIdx === idx ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    );
                  })
                )}
              </div>
            )}

            {tab === 'tree' && (
              <div>
                {!detail.subagentTree ? (
                  <EmptyState
                    icon={<GitBranch className="w-5 h-5" />}
                    title="无子代理编排树"
                    description="该会话为独立执行线程，未关联父级或 Subagent 子会话。"
                  />
                ) : (
                  <div className="space-y-2">
                    <TelemetryEyebrow>CLICK ANY NODE TO SWITCH REPLAY</TelemetryEyebrow>
                    <TreeNodeView
                      node={detail.subagentTree}
                      depth={0}
                      onPick={(nextId) => {
                        if (nextId !== detail.session.id) onSwitchSession(nextId);
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {tab === 'resume' && (
              <div className="space-y-4 min-w-0">
                {resumeLoading && !activeResume && (
                  <div className="space-y-3">
                    <SkeletonBlock className="h-24 w-full" />
                    <SkeletonBlock className="h-32 w-full" />
                    <SkeletonBlock className="h-44 w-full" />
                  </div>
                )}

                {resumeError && !activeResume && !resumeLoading && (
                  <EmptyState
                    icon={<AlertTriangle className="w-5 h-5" />}
                    title="无法生成会话恢复指南"
                    description={resumeError}
                    action={
                      <button
                        type="button"
                        onClick={() => void loadResume(detail.session.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium"
                        style={{ backgroundColor: 'var(--signal)', color: 'var(--bg-canvas)' }}
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        重试
                      </button>
                    }
                  />
                )}

                {activeResume && (
                  <>
                    {/* 顶部元信息条 */}
                    <section
                      className="rounded-lg border p-3.5 space-y-2.5 min-w-0"
                      style={{
                        backgroundColor: 'var(--bg-inset)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <SourceBadge source={activeResume.source} />
                          <button
                            type="button"
                            onClick={() => void copyWithKey(activeResume.rawId, 'rawId', '已复制原始会话 ID')}
                            title="点击复制 rawId"
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-telemetry text-[11px] max-w-full transition-colors hover:border-[var(--border-accent)]"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: copiedKey === 'rawId' ? 'var(--tone-good)' : 'var(--border-hairline)',
                              color: copiedKey === 'rawId' ? 'var(--tone-good)' : 'var(--text-primary)',
                            }}
                          >
                            <span className="truncate max-w-[190px] sm:max-w-[320px]">{activeResume.rawId}</span>
                            {copiedKey === 'rawId' ? (
                              <Check className="w-3 h-3 shrink-0" />
                            ) : (
                              <Copy className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                            )}
                          </button>
                        </div>

                        {activeResume.paseoAgentId && (
                          <div
                            className="inline-flex flex-wrap items-center gap-1.5 px-2 py-1 rounded-md border font-telemetry text-[10px] max-w-full"
                            style={{
                              backgroundColor: 'var(--tone-teal-soft)',
                              borderColor: 'var(--tone-teal)',
                              color: 'var(--tone-teal)',
                            }}
                          >
                            <Link2 className="w-3 h-3 shrink-0" />
                            <span className="font-semibold shrink-0">已关联 Paseo Agent</span>
                            {activeResume.paseoAgentTitle && (
                              <span className="truncate max-w-[180px]" style={{ color: 'var(--text-primary)' }}>
                                {activeResume.paseoAgentTitle}
                              </span>
                            )}
                            {activeResume.paseoAgentStatus && (
                              <span
                                className="px-1.5 py-0.5 rounded uppercase text-[9px] shrink-0"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  color: 'var(--tone-teal)',
                                }}
                              >
                                {activeResume.paseoAgentStatus}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-telemetry text-[10px] font-medium shrink-0"
                          style={{
                            backgroundColor: activeResume.cwdExists ? 'var(--tone-good-soft)' : 'var(--tone-warn-soft)',
                            color: activeResume.cwdExists ? 'var(--tone-good)' : 'var(--tone-warn)',
                          }}
                        >
                          {activeResume.cwdExists ? (
                            <FolderCheck className="w-3 h-3" />
                          ) : (
                            <FolderX className="w-3 h-3" />
                          )}
                          {activeResume.cwdExists ? '目录就绪' : '目录缺失'}
                        </span>
                        <span
                          className="font-telemetry text-[11px] break-all min-w-0"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {activeResume.cwd || '（未记录工作目录）'}
                        </span>
                      </div>
                    </section>

                    {/* 终端 / 工具恢复命令列表 */}
                    <section className="space-y-2.5 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <TelemetryEyebrow accent>RESUME COMMANDS // ONE-CLICK LAUNCH</TelemetryEyebrow>
                        <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {sortedResumeCommands.length} 种方式
                        </span>
                      </div>

                      {sortedResumeCommands.length === 0 ? (
                        <EmptyState
                          icon={<Terminal className="w-5 h-5" />}
                          title="暂无可用恢复命令"
                          description="可直接复制下方的跨工具接力 Prompt 在任意工具中续聊。"
                        />
                      ) : (
                        <div className="space-y-2.5">
                          {sortedResumeCommands.map((opt) => {
                            const isCopied = copiedKey === `cmd:${opt.id}`;
                            const isRecommended = Boolean(opt.recommended);
                            return (
                              <div
                                key={opt.id}
                                className="rounded-lg border p-3.5 space-y-2.5 min-w-0 transition-colors"
                                style={{
                                  backgroundColor: isRecommended ? 'var(--bg-elevated)' : 'var(--bg-surface)',
                                  borderColor: isRecommended ? 'var(--border-accent)' : 'var(--border-hairline)',
                                  boxShadow: isRecommended ? 'inset 0 1px 0 rgba(255,255,255,0.05)' : undefined,
                                }}
                              >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                                        {opt.label}
                                      </span>
                                      {isRecommended && (
                                        <span
                                          className="font-telemetry text-[9.5px] px-1.5 py-0.5 rounded font-semibold uppercase tracking-wider shrink-0"
                                          style={{
                                            backgroundColor: 'var(--signal)',
                                            color: 'var(--bg-canvas)',
                                          }}
                                        >
                                          推荐
                                        </span>
                                      )}
                                      {opt.tool === 'shell' ? (
                                        <span
                                          className="inline-flex items-center gap-1 font-telemetry text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] border shrink-0"
                                          style={{
                                            borderColor: 'var(--border-hairline)',
                                            backgroundColor: 'var(--bg-inset)',
                                            color: 'var(--text-secondary)',
                                          }}
                                        >
                                          <Terminal className="w-2.5 h-2.5" />
                                          SHELL
                                        </span>
                                      ) : (
                                        <SourceBadge source={opt.tool} compact />
                                      )}
                                    </div>
                                    {opt.description && (
                                      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                                        {opt.description}
                                      </p>
                                    )}
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => void copyWithKey(opt.command, `cmd:${opt.id}`, '已复制恢复命令')}
                                    className="shrink-0 inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border text-[11px] font-medium transition-colors"
                                    style={{
                                      backgroundColor: isCopied
                                        ? 'var(--tone-good-soft)'
                                        : isRecommended
                                          ? 'var(--signal-soft)'
                                          : 'var(--bg-elevated)',
                                      borderColor: isCopied
                                        ? 'var(--tone-good)'
                                        : isRecommended
                                          ? 'var(--border-accent)'
                                          : 'var(--border-strong)',
                                      color: isCopied
                                        ? 'var(--tone-good)'
                                        : isRecommended
                                          ? 'var(--signal)'
                                          : 'var(--text-primary)',
                                    }}
                                  >
                                    {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                                    <span>{isCopied ? '已复制' : '复制命令'}</span>
                                  </button>
                                </div>

                                <pre
                                  className="p-2.5 rounded-md border font-telemetry text-[11.5px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all"
                                  style={{
                                    backgroundColor: 'var(--bg-canvas)',
                                    borderColor: 'var(--border-hairline)',
                                    color: 'var(--text-primary)',
                                  }}
                                >
                                  <span style={{ color: 'var(--signal)' }}>$ </span>
                                  {opt.command}
                                </pre>

                                {opt.caveat && (
                                  <div
                                    className="flex items-start gap-2 px-2.5 py-2 rounded-md border text-[11px] leading-relaxed"
                                    style={{
                                      backgroundColor: 'var(--tone-warn-soft)',
                                      borderColor: 'var(--tone-warn)',
                                      color: 'var(--tone-warn)',
                                    }}
                                  >
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                    <span className="min-w-0 break-words">{opt.caveat}</span>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    {/* 跨工具无缝接力 Prompt 卡片 */}
                    <section
                      className="rounded-lg border p-3.5 space-y-3 min-w-0"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-accent)',
                      }}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <TelemetryEyebrow accent>CROSS-TOOL HANDOFF PROMPT</TelemetryEyebrow>
                          <h4 className="font-display-serif text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                            跨工具无缝接力上下文
                          </h4>
                          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            换工具或在手机 Paseo 续聊时，直接粘贴下方上下文即可无缝接棒
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void copyWithKey(activeResume.handoffPrompt, 'prompt', '已复制接力 Prompt')}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border text-xs font-semibold transition-colors"
                            style={{
                              backgroundColor: copiedKey === 'prompt' ? 'var(--tone-good)' : 'var(--signal)',
                              borderColor: copiedKey === 'prompt' ? 'var(--tone-good)' : 'var(--signal)',
                              color: 'var(--bg-canvas)',
                            }}
                          >
                            {copiedKey === 'prompt' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedKey === 'prompt' ? '已复制' : '复制接力 Prompt'}</span>
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                        <span className="font-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {activeResume.handoffPrompt.length} 字符
                        </span>
                        <button
                          type="button"
                          onClick={() => setPromptExpanded((v) => !v)}
                          className="inline-flex items-center gap-1 font-telemetry text-[10.5px] px-2 py-0.5 rounded hover:bg-[var(--bg-elevated)]"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {promptExpanded ? (
                            <>
                              <ChevronDown className="w-3.5 h-3.5" />
                              折叠预览
                            </>
                          ) : (
                            <>
                              <ChevronRight className="w-3.5 h-3.5" />
                              展开预览
                            </>
                          )}
                        </button>
                      </div>

                      {promptExpanded && (
                        <pre
                          className="p-3 rounded-md border font-telemetry text-[11px] leading-relaxed max-h-[240px] overflow-y-auto overflow-x-auto whitespace-pre-wrap break-words"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {activeResume.handoffPrompt}
                        </pre>
                      )}
                    </section>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </SlideDrawer>
  );
};
