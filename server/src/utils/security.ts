import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ApiErrorCode } from '../types/contracts.js';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;

  constructor(statusCode: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const SKILL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function assertValidSkillName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || !SKILL_NAME_RE.test(trimmed)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Invalid skill name "${name}". Must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$.`,
    );
  }
  return trimmed;
}

export function assertPathInsideRoot(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    throw new AppError(
      403,
      'PATH_FORBIDDEN',
      `Target path "${targetPath}" escapes allowed root "${resolvedRoot}".`,
    );
  }
  return resolvedTarget;
}

export function assertStrictChildInsideRoot(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (
    resolvedTarget === resolvedRoot ||
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    throw new AppError(
      403,
      'PATH_FORBIDDEN',
      `Target path "${targetPath}" must be a strict child inside "${resolvedRoot}".`,
    );
  }
  return resolvedTarget;
}

export function assertRealPathInsideRoot(baseDir: string, targetPath: string): string {
  const realBase = fs.realpathSync(baseDir);
  const realTarget = fs.realpathSync(targetPath);
  if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
    throw new AppError(
      403,
      'PATH_FORBIDDEN',
      `Resolved real path escapes allowed boundary "${realBase}".`,
    );
  }
  return realTarget;
}

export function assertWritablePathInsideRoot(baseDir: string, targetPath: string): string {
  const safeTarget = assertPathInsideRoot(baseDir, targetPath);
  const realBase = fs.realpathSync(baseDir);

  let existingLstat: fs.Stats | null = null;
  try {
    existingLstat = fs.lstatSync(safeTarget);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  if (existingLstat) {
    if (existingLstat.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(safeTarget);
      } catch {
        throw new AppError(
          403,
          'PATH_FORBIDDEN',
          `Cannot write through broken symlink "${targetPath}".`,
        );
      }
      if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
        throw new AppError(
          403,
          'PATH_FORBIDDEN',
          `Target symlink escapes allowed boundary "${realBase}".`,
        );
      }
    } else {
      assertRealPathInsideRoot(realBase, safeTarget);
    }
  }

  let cursor = path.dirname(safeTarget);
  while (true) {
    if (fs.existsSync(cursor)) {
      const realAncestor = fs.realpathSync(cursor);
      if (realAncestor !== realBase && !realAncestor.startsWith(realBase + path.sep)) {
        throw new AppError(
          403,
          'PATH_FORBIDDEN',
          `Parent directory escapes allowed boundary "${realBase}".`,
        );
      }
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  return safeTarget;
}

const HASH_IGNORE_NAMES = new Set(['.DS_Store', '__pycache__', 'node_modules', '.git', '.venv']);

export function computeDirectoryContentHash(dirPath: string): string | null {
  try {
    const realBase = fs.realpathSync(dirPath);
    const stat = fs.statSync(realBase);
    if (!stat.isDirectory()) return null;

    const files: Array<{ relPath: string; absPath: string }> = [];
    const walk = (curDir: string, curRel: string): void => {
      const entries = fs.readdirSync(curDir, { withFileTypes: true });
      for (const entry of entries) {
        if (HASH_IGNORE_NAMES.has(entry.name) || entry.name.endsWith('.pyc')) continue;
        const abs = path.join(curDir, entry.name);
        const rel = curRel ? `${curRel}/${entry.name}` : entry.name;
        let lstat: fs.Stats;
        try {
          lstat = fs.lstatSync(abs);
        } catch {
          continue;
        }
        if (lstat.isSymbolicLink()) continue;
        if (lstat.isDirectory()) {
          walk(abs, rel);
        } else if (lstat.isFile()) {
          files.push({ relPath: rel, absPath: abs });
        }
      }
    };
    walk(realBase, '');
    files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

    const hasher = crypto.createHash('sha256');
    for (const f of files) {
      hasher.update(Buffer.from(`${f.relPath}\0`, 'utf8'));
      try {
        hasher.update(fs.readFileSync(f.absPath));
      } catch {
        // ignore transiently unreadable file
      }
    }
    return hasher.digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

export function assertSafeRelativeFilePath(baseDir: string, relFilePath: string): string {
  if (!relFilePath || relFilePath.includes('\0') || path.isAbsolute(relFilePath)) {
    throw new AppError(403, 'PATH_FORBIDDEN', `Invalid relative file path "${relFilePath}".`);
  }
  const normalized = path.posix.normalize(relFilePath.replace(/\\/g, '/'));
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new AppError(403, 'PATH_FORBIDDEN', `Path traversal is forbidden: "${relFilePath}".`);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, normalized);
  if (
    resolvedTarget === resolvedBase ||
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    throw new AppError(403, 'PATH_FORBIDDEN', `Target file escapes directory: "${relFilePath}".`);
  }
  return resolvedTarget;
}

/**
 * In-memory keyed mutex that guarantees serial execution per key without creating
 * unhandled rejected promises from `.finally()`.
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.tails.set(key, next);
    const cleanup = (): void => {
      if (this.tails.get(key) === next) {
        this.tails.delete(key);
      }
    };
    void next.then(cleanup, cleanup);
    return next;
  }
}

const SENSITIVE_QUERY_RE = /key|token|secret|auth|pass|sig/i;
const SENSITIVE_FLAG_RE = /^--(token|api[-_]?key|secret|password|auth[-_]?token|access[-_]?token)$/i;
const SENSITIVE_FLAG_EQ_RE =
  /^(--(?:token|api[-_]?key|secret|password|auth[-_]?token|access[-_]?token)=)(.+)$/i;
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /Basic\s+[A-Za-z0-9+/=]{6,}/gi,
  /gh[pou]_[A-Za-z0-9_]{12,}/g,
  /github_pat_[A-Za-z0-9_]{16,}/g,
];

const GENERIC_URI_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const SENSITIVE_ENV_KV_RE =
  /^([A-Za-z_][A-Za-z0-9_.-]*(?:key|token|secret|auth|pass|pwd|sig|cookie)[A-Za-z0-9_.-]*=)(.+)$/i;

export function sanitizeSecretString(input: string): string {
  let out = input;
  for (const re of SECRET_VALUE_PATTERNS) {
    out = out.replace(re, (m) => {
      const lower = m.toLowerCase();
      if (lower.startsWith('bearer ')) return 'Bearer ***';
      if (lower.startsWith('basic ')) return 'Basic ***';
      return '***';
    });
  }
  return out;
}

export function sanitizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username) parsed.username = '***';
    if (parsed.password) parsed.password = '***';
    const keys = Array.from(parsed.searchParams.keys());
    for (const k of keys) {
      if (SENSITIVE_QUERY_RE.test(k)) {
        parsed.searchParams.set(k, '***');
      }
    }
    return sanitizeSecretString(parsed.toString());
  } catch {
    return sanitizeSecretString(
      trimmed.replace(
        /([?&][^=]*(?:key|token|secret|auth|pass|sig)[^=]*=)([^&#]*)/gi,
        '$1***',
      ),
    );
  }
}

export function sanitizeArgList(args: readonly string[]): string[] {
  const result: string[] = [];
  let redactNext = false;
  for (const raw of args) {
    const item = String(raw);
    if (redactNext) {
      result.push('***');
      redactNext = false;
      continue;
    }
    if (SENSITIVE_FLAG_RE.test(item)) {
      result.push(item);
      redactNext = true;
      continue;
    }
    const eqMatch = item.match(SENSITIVE_FLAG_EQ_RE);
    if (eqMatch) {
      result.push(`${eqMatch[1]}***`);
      continue;
    }
    const kvMatch = item.match(SENSITIVE_ENV_KV_RE);
    if (kvMatch) {
      result.push(`${kvMatch[1]}***`);
      continue;
    }
    if (GENERIC_URI_RE.test(item)) {
      result.push(sanitizeUrl(item));
      continue;
    }
    result.push(sanitizeSecretString(item));
  }
  return result;
}

const MAX_TOOL_VALUE_CHARS = 16 * 1024;

export function truncateString(value: string, maxChars = MAX_TOOL_VALUE_CHARS): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n… [truncated ${value.length - maxChars} chars]`;
}

export function sanitizeToolValue(value: unknown, maxChars = MAX_TOOL_VALUE_CHARS, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return truncateString(sanitizeSecretString(value), maxChars);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 6) return '[nested]';
  if (Array.isArray(value)) {
    const limit = 100;
    const mapped = value
      .slice(0, limit)
      .map((item) => sanitizeToolValue(item, maxChars, depth + 1));
    if (value.length > limit) {
      mapped.push(`… [${value.length - limit} more items]`);
    }
    return mapped;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(api[-_]?key|secret|password|passwd|token|authorization|cookie)$/i.test(k)) {
        out[k] = '***';
      } else {
        out[k] = sanitizeToolValue(v, maxChars, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function toEpochMs(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Handle Unix seconds vs ms
    return value > 0 && value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && /^\d+(\.\d+)?$/.test(value.trim())) {
      return toEpochMs(num, fallback);
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function toLocalDayKey(epochMs: number): string {
  const d = new Date(epochMs > 0 ? epochMs : Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function projectNameFromPath(projectPath: string): string {
  const cleaned = projectPath.replace(/\/+$/, '');
  if (!cleaned) return '';
  const base = path.basename(cleaned);
  return base || cleaned;
}

export function isValidHttpUrl(str: string): boolean {
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}
