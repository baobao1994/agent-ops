import type { ShellCommandRecord, TimelineStep, TouchedFile } from '../types/contracts.js';

type FileOp = 'read' | 'write' | 'edit' | 'delete';

const OP_ORDER: readonly FileOp[] = ['read', 'write', 'edit', 'delete'];

const READ_TOOLS = new Set(['read_file', 'view_file', 'fast_read_slices', 'read', 'cat']);
const WRITE_TOOLS = new Set(['write_file', 'write_to_file', 'write', 'create_file']);
const EDIT_TOOLS = new Set([
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'fast_apply_edits',
  'edit',
  'apply_patch',
  'patch',
]);
const DELETE_TOOLS = new Set(['delete_file', 'remove_file', 'rm']);
const SHELL_TOOLS = new Set([
  'run_command',
  'bash',
  'shell',
  'exec_command',
  'fast_run_checks',
  'terminal',
]);

function normalizeToolName(rawName: string): string {
  const lower = (rawName || '').trim().toLowerCase();
  if (!lower) return '';
  // Match MCP / namespaced tool suffixes (e.g. mcp__agy-fast__fast_apply_edits -> fast_apply_edits)
  const parts = lower.split(/[.:/]|__/);
  return parts[parts.length - 1] || lower;
}

function classifyFileOperation(rawName: string): FileOp | null {
  const full = (rawName || '').trim().toLowerCase();
  const short = normalizeToolName(rawName);
  for (const candidate of [short, full]) {
    if (READ_TOOLS.has(candidate)) return 'read';
    if (WRITE_TOOLS.has(candidate)) return 'write';
    if (EDIT_TOOLS.has(candidate)) return 'edit';
    if (DELETE_TOOLS.has(candidate)) return 'delete';
  }
  if (short.endsWith('read_slices')) return 'read';
  if (short.endsWith('apply_edits')) return 'edit';
  return null;
}

function isShellTool(rawName: string): boolean {
  const full = (rawName || '').trim().toLowerCase();
  const short = normalizeToolName(rawName);
  return (
    SHELL_TOOLS.has(short) ||
    SHELL_TOOLS.has(full) ||
    short.endsWith('run_checks') ||
    short.endsWith('run_command')
  );
}

export function unwrapJsonEncodedString(raw: string): string {
  let current = raw.trim();
  for (let i = 0; i < 2; i++) {
    if (current.length >= 2 && current.startsWith('"') && current.endsWith('"')) {
      try {
        const parsed = JSON.parse(current);
        if (typeof parsed === 'string') {
          current = parsed.trim();
          continue;
        }
      } catch {
        break;
      }
    }
    break;
  }
  return current;
}

function normalizeFilePath(raw: string): string {
  let cleaned = unwrapJsonEncodedString(raw);
  if (cleaned.startsWith('file://')) {
    try {
      cleaned = decodeURIComponent(cleaned.slice('file://'.length));
    } catch {
      cleaned = cleaned.slice('file://'.length);
    }
  }
  cleaned = cleaned.replace(/\\/g, '/');
  // Collapse redundant slashes while preserving leading slash
  if (cleaned.startsWith('/')) {
    cleaned = '/' + cleaned.slice(1).replace(/\/+/g, '/');
  } else {
    cleaned = cleaned.replace(/\/+/g, '/');
  }
  return cleaned;
}

function extractPathsFromArgs(args: unknown): string[] {
  if (!args) return [];
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return extractPathsFromArgs(JSON.parse(trimmed));
      } catch {
        return [];
      }
    }
    return [];
  }
  if (typeof args !== 'object') return [];
  const obj = args as Record<string, unknown>;
  const results: string[] = [];

  for (const key of ['Path', 'path', 'filePath', 'file_path', 'TargetFile', 'targetFile']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      results.push(val);
    }
  }

  if (Array.isArray(obj.edits)) {
    for (const item of obj.edits) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const p = rec.path ?? rec.Path ?? rec.filePath ?? rec.file_path;
        if (typeof p === 'string' && p.trim()) results.push(p);
      }
    }
  }

  for (const arrKey of ['paths', 'files']) {
    const arr = obj[arrKey];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === 'string' && item.trim()) {
          results.push(item);
        } else if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          const p = rec.path ?? rec.Path ?? rec.filePath ?? rec.file_path;
          if (typeof p === 'string' && p.trim()) results.push(p);
        }
      }
    }
  }

  return results;
}

export function extractTouchedFiles(steps: TimelineStep[]): TouchedFile[] {
  const agg = new Map<
    string,
    { path: string; ops: Set<FileOp>; count: number; lastStepIndex: number }
  >();

  for (const step of steps) {
    if (!step.toolCalls || step.toolCalls.length === 0) continue;
    for (const tc of step.toolCalls) {
      const op = classifyFileOperation(tc.name);
      if (!op) continue;
      const paths = extractPathsFromArgs(tc.args);
      for (const rawPath of paths) {
        const norm = normalizeFilePath(rawPath);
        if (!norm || norm.length > 512) continue;
        let entry = agg.get(norm);
        if (!entry) {
          entry = {
            path: norm,
            ops: new Set<FileOp>(),
            count: 0,
            lastStepIndex: step.index,
          };
          agg.set(norm, entry);
        }
        entry.ops.add(op);
        entry.count += 1;
        if (step.index > entry.lastStepIndex) {
          entry.lastStepIndex = step.index;
        }
      }
    }
  }

  const out: TouchedFile[] = [];
  for (const entry of agg.values()) {
    const operations = OP_ORDER.filter((op) => entry.ops.has(op));
    out.push({
      path: entry.path,
      operations,
      count: entry.count,
      lastStepIndex: entry.lastStepIndex,
    });
  }

  out.sort((a, b) => b.count - a.count || b.lastStepIndex - a.lastStepIndex);
  return out;
}

function extractCommandsFromArgs(args: unknown): string[] {
  if (!args) return [];
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return extractCommandsFromArgs(JSON.parse(trimmed));
      } catch {
        const unwrapped = unwrapJsonEncodedString(trimmed);
        return unwrapped ? [unwrapped] : [];
      }
    }
    const unwrapped = unwrapJsonEncodedString(trimmed);
    return unwrapped ? [unwrapped] : [];
  }
  if (typeof args !== 'object') return [];
  const obj = args as Record<string, unknown>;
  const results: string[] = [];

  for (const key of ['CommandLine', 'command', 'cmd']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      const unwrapped = unwrapJsonEncodedString(val);
      if (unwrapped) results.push(unwrapped);
    }
  }

  if (Array.isArray(obj.commands)) {
    for (const item of obj.commands) {
      if (typeof item === 'string' && item.trim()) {
        const unwrapped = unwrapJsonEncodedString(item);
        if (unwrapped) results.push(unwrapped);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const cmd = rec.command ?? rec.CommandLine ?? rec.cmd;
        if (typeof cmd === 'string' && cmd.trim()) {
          const unwrapped = unwrapJsonEncodedString(cmd);
          if (unwrapped) results.push(unwrapped);
        }
      }
    }
  }

  return results;
}

export function extractShellCommands(steps: TimelineStep[]): ShellCommandRecord[] {
  const out: ShellCommandRecord[] = [];
  for (const step of steps) {
    if (!step.toolCalls || step.toolCalls.length === 0) continue;
    for (const tc of step.toolCalls) {
      if (!isShellTool(tc.name)) continue;
      const cmds = extractCommandsFromArgs(tc.args);
      const exitCode = typeof tc.exitCode === 'number' ? tc.exitCode : null;
      const isError =
        tc.status === 'failed' ||
        Boolean(tc.error) ||
        (exitCode !== null && exitCode !== 0);
      for (const command of cmds) {
        out.push({
          command,
          exitCode,
          isError,
          stepIndex: step.index,
          timestamp: step.timestamp ?? null,
        });
      }
    }
  }
  return out;
}
