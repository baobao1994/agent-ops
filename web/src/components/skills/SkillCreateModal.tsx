import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, X } from 'lucide-react';
import { api } from '../../lib/api';
import { ALL_SKILL_ROOTS, SKILL_ROOT_META } from '../../lib/theme';
import type { SkillRootId } from '../../types/contracts';
import { TelemetryEyebrow, useToast } from '../common/Primitives';
import { SafeMarkdown } from '../common/SafeMarkdown';

export interface SkillCreateModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (name: string) => void;
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9-_]{1,63}$/;

const DEFAULT_TEMPLATE = `## 适用场景
- 描述该 Skill 的核心触发条件与目标任务。

## 执行步骤
1. 先确认输入与目标环境。
2. 按约束执行核心操作。
3. 验证输出结果并给出简短结论。

## 注意事项
- 关键红线与避坑提示。
`;

export const SkillCreateModal: React.FC<SkillCreateModalProps> = ({
  open,
  onClose,
  onCreated,
}) => {
  const toast = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState(DEFAULT_TEMPLATE);
  const [canonicalRoot, setCanonicalRoot] = useState<SkillRootId>('agents');
  const [targetRoots, setTargetRoots] = useState<SkillRootId[]>(['agents', 'gemini', 'claude']);
  const [mode, setMode] = useState<'copy' | 'symlink'>('copy');
  const [previewMode, setPreviewMode] = useState<'edit' | 'preview'>('edit');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const trimmedName = name.trim();
  const slugValid = trimmedName === '' || SLUG_REGEX.test(trimmedName);
  const canSubmit =
    SLUG_REGEX.test(trimmedName) &&
    description.trim().length > 0 &&
    targetRoots.length > 0 &&
    !submitting;

  const toggleTarget = (r: SkillRootId) => {
    setTargetRoots((prev) =>
      prev.includes(r) ? prev.filter((item) => item !== r) : [...prev, r]
    );
  };

  const handleCanonicalChange = (r: SkillRootId) => {
    setCanonicalRoot(r);
    setTargetRoots((prev) => (prev.includes(r) ? prev : [...prev, r]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await api.createSkill({
        name: trimmedName,
        description: description.trim(),
        body,
        targetRoots,
        mode,
        canonicalRoot,
      });
      toast.push(`已创建 Skill: ${trimmedName}`, 'good');
      setName('');
      setDescription('');
      setBody(DEFAULT_TEMPLATE);
      setPreviewMode('edit');
      onCreated(trimmedName);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : '创建 Skill 失败', 'bad');
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3">
      <div
        className="fixed inset-0"
        style={{ backgroundColor: 'rgba(0, 0, 0, 0.58)', backdropFilter: 'blur(2px)' }}
        onClick={() => !submitting && onClose()}
      />
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        className="relative z-10 tower-card w-full max-w-2xl max-h-[85dvh] flex flex-col overflow-hidden animate-reveal"
        style={{ borderColor: 'var(--border-strong)' }}
      >
        <header
          className="px-4 sm:px-5 py-3.5 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-rail)' }}
        >
          <div>
            <TelemetryEyebrow accent>CREATE // NEW SKILL</TelemetryEyebrow>
            <h2 className="font-display-serif text-base font-semibold mt-0.5">
              新建多端 Skill
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="p-1.5 rounded-md border hover:opacity-80"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 min-h-0 p-4 sm:p-5 overflow-y-auto space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                Skill 名称 (slug) *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如 release-check"
                className="w-full px-3 py-2 rounded-md border text-xs font-telemetry focus:outline-none"
                style={{
                  borderColor: slugValid ? 'var(--border-strong)' : 'var(--tone-bad)',
                  backgroundColor: 'var(--bg-inset)',
                  color: 'var(--text-primary)',
                }}
              />
              {!slugValid && (
                <div className="text-[11px] mt-1" style={{ color: 'var(--tone-bad)' }}>
                  仅支持小写字母/数字开头，含 - 或 _，长度 2~64
                </div>
              )}
            </div>

            <div>
              <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
                基准端 (canonicalRoot)
              </label>
              <select
                value={canonicalRoot}
                onChange={(e) => handleCanonicalChange(e.target.value as SkillRootId)}
                className="w-full px-3 py-2 rounded-md border text-xs font-telemetry"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-inset)',
                  color: 'var(--text-primary)',
                }}
              >
                {ALL_SKILL_ROOTS.map((r) => (
                  <option key={r} value={r}>
                    {SKILL_ROOT_META[r].label} ({r})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block font-telemetry text-[10px] uppercase mb-1" style={{ color: 'var(--text-muted)' }}>
              描述 (frontmatter description) *
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="一句话说明何时触发此 Skill 以及它解决什么问题"
              className="w-full px-3 py-2 rounded-md border text-xs focus:outline-none"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-inset)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {/* 目标端与分发模式 */}
          <div className="tower-inset p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                目标分发端 ({targetRoots.length}/5)
              </span>
              <div
                className="inline-flex rounded p-0.5 border"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
              >
                <button
                  type="button"
                  onClick={() => setMode('copy')}
                  className="px-2.5 py-0.5 rounded text-[11px] font-telemetry"
                  style={{
                    backgroundColor: mode === 'copy' ? 'var(--bg-elevated)' : 'transparent',
                    color: mode === 'copy' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  copy
                </button>
                <button
                  type="button"
                  onClick={() => setMode('symlink')}
                  className="px-2.5 py-0.5 rounded text-[11px] font-telemetry"
                  style={{
                    backgroundColor: mode === 'symlink' ? 'var(--bg-elevated)' : 'transparent',
                    color: mode === 'symlink' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  symlink
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {ALL_SKILL_ROOTS.map((r) => {
                const checked = targetRoots.includes(r);
                const isBase = r === canonicalRoot;
                return (
                  <label
                    key={r}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer transition-colors"
                    style={{
                      borderColor: checked ? 'var(--border-accent)' : 'var(--border-hairline)',
                      backgroundColor: checked ? 'var(--signal-soft)' : 'var(--bg-surface)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTarget(r)}
                      className="accent-[var(--signal)]"
                    />
                    <span>{SKILL_ROOT_META[r].label}</span>
                    {isBase && (
                      <span className="font-telemetry text-[9px]" style={{ color: 'var(--signal)' }}>
                        BASE
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
            {mode === 'symlink' && (
              <div className="text-[11px]" style={{ color: 'var(--tone-teal)' }}>
                symlink 模式将在 {SKILL_ROOT_META[canonicalRoot].label} 端创建实体目录，其它选中端建立符号链接指向它。
              </div>
            )}
          </div>

          {/* SKILL.md 正文 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="font-telemetry text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                SKILL.md 正文模板
              </label>
              <div
                className="inline-flex rounded p-0.5 border"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-inset)' }}
              >
                <button
                  type="button"
                  onClick={() => setPreviewMode('edit')}
                  className="px-2 py-0.5 rounded text-[11px]"
                  style={{
                    backgroundColor: previewMode === 'edit' ? 'var(--bg-elevated)' : 'transparent',
                    color: previewMode === 'edit' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  编辑
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode('preview')}
                  className="px-2 py-0.5 rounded text-[11px]"
                  style={{
                    backgroundColor: previewMode === 'preview' ? 'var(--bg-elevated)' : 'transparent',
                    color: previewMode === 'preview' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  预览
                </button>
              </div>
            </div>

            {previewMode === 'edit' ? (
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={9}
                spellCheck={false}
                className="w-full p-3 rounded-md border font-telemetry text-xs leading-relaxed resize-y focus:outline-none"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-inset)',
                  color: 'var(--text-primary)',
                }}
              />
            ) : (
              <div
                className="min-h-[190px] max-h-[260px] overflow-y-auto p-3.5 rounded-md border"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-inset)',
                }}
              >
                <SafeMarkdown content={body || '*暂无正文*'} />
              </div>
            )}
          </div>
        </div>

        <footer
          className="px-4 sm:px-5 py-3 pb-safe border-t flex items-center justify-end gap-2 shrink-0"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-rail)' }}
        >
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-md border text-xs"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
            }}
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md text-xs font-medium transition-opacity disabled:opacity-45"
            style={{
              backgroundColor: 'var(--signal)',
              color: 'var(--bg-canvas)',
            }}
          >
            <Plus className="w-3.5 h-3.5" />
            {submitting ? '创建中…' : '创建并分发'}
          </button>
        </footer>
      </form>
    </div>,
    document.body
  );
};
