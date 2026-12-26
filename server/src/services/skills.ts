import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentOpsPaths } from '../config/paths.js';
import type {
  DiffResponse,
  SkillCell,
  SkillDetailResponse,
  SkillFileEntry,
  SkillMatrixResponse,
  SkillMatrixRow,
  SkillRootDetail,
  SkillRootId,
  SkillRootInfo,
  SkillSyncResponse,
} from '../types/contracts.js';
import { SKILL_ROOT_IDS } from '../types/contracts.js';
import { computeMyersDiff } from '../utils/diff.js';
import { parseFrontmatter, serializeFrontmatter } from '../utils/frontmatter.js';
import {
  AppError,
  KeyedMutex,
  assertPathInsideRoot,
  assertRealPathInsideRoot,
  assertSafeRelativeFilePath,
  assertStrictChildInsideRoot,
  assertValidSkillName,
  assertWritablePathInsideRoot,
} from '../utils/security.js';
import type { BackupsService } from './backups.js';

const IGNORED_NAMES = new Set(['.DS_Store', '__pycache__', 'node_modules', '.git', '.venv']);

const ROOT_PRIORITY: readonly SkillRootId[] = SKILL_ROOT_IDS;

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.sh',
  '.zsh',
  '.bash',
  '.css',
  '.scss',
  '.html',
  '.xml',
  '.sql',
  '.csv',
  '.tsv',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.svg',
]);

const TEXT_BASENAMES = new Set(['Makefile', 'Dockerfile', 'LICENSE', 'README', '.gitignore', '.env']);

interface CollectedFile {
  relPath: string;
  absPath: string;
  bytes: number;
  updatedAt: number;
}

interface RawCellScan {
  root: SkillRootId;
  exists: boolean;
  broken: boolean;
  isSymlink: boolean;
  symlinkTarget: string | null;
  resolvedPath: string | null;
  contentHash: string | null;
  fullHash: string | null;
  fileCount: number;
  totalBytes: number;
  updatedAt: number | null;
}

function shouldIgnoreEntry(name: string): boolean {
  return IGNORED_NAMES.has(name) || name.endsWith('.pyc');
}

function isLikelyTextFile(relPath: string, absPath: string): boolean {
  const base = path.posix.basename(relPath);
  const ext = path.posix.extname(relPath).toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext) && !TEXT_BASENAMES.has(base)) {
    return false;
  }
  try {
    const fd = fs.openSync(absPath, 'r');
    try {
      const buf = Buffer.alloc(512);
      const bytesRead = fs.readSync(fd, buf, 0, 512, 0);
      for (let i = 0; i < bytesRead; i++) {
        if (buf[i] === 0) return false;
      }
      return true;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function collectFilesRecursive(baseDir: string, currentRel = '', out: CollectedFile[] = []): CollectedFile[] {
  const currentDir = currentRel ? path.join(baseDir, currentRel) : baseDir;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (shouldIgnoreEntry(entry.name)) {
      continue;
    }
    const relPath = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    const absPath = path.join(currentDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(absPath);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      collectFilesRecursive(baseDir, relPath, out);
    } else if (stat.isFile()) {
      out.push({
        relPath,
        absPath,
        bytes: stat.size,
        updatedAt: Math.round(stat.mtimeMs),
      });
    }
  }
  return out;
}

function comparePosixPath(a: CollectedFile, b: CollectedFile): number {
  if (a.relPath < b.relPath) return -1;
  if (a.relPath > b.relPath) return 1;
  return 0;
}

function copySkillDirectory(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (shouldIgnoreEntry(entry.name)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(srcPath);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      copySkillDirectory(srcPath, destPath);
    } else if (stat.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    } else if (stat.isSymbolicLink()) {
      try {
        const targetStat = fs.statSync(srcPath);
        if (targetStat.isDirectory()) {
          copySkillDirectory(fs.realpathSync(srcPath), destPath);
        } else if (targetStat.isFile()) {
          fs.copyFileSync(fs.realpathSync(srcPath), destPath);
        }
      } catch {
        // skip broken nested symlink
      }
    }
  }
}

function extractDescriptionFromSkillMd(content: string | null): string {
  if (!content) return '';
  const parsed = parseFrontmatter(content);
  const fmDesc = parsed.data.description;
  let text = '';
  if (typeof fmDesc === 'string' && fmDesc.trim()) {
    text = fmDesc.trim();
  } else {
    const paragraphs = parsed.body
      .replace(/\r\n/g, '\n')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const para of paragraphs) {
      const lines = para
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
      if (lines.length > 0) {
        text = lines.join(' ');
        break;
      }
    }
    if (!text && paragraphs.length > 0) {
      text = paragraphs[0].replace(/^#+\s*/, '').trim();
    }
  }
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > 200 ? `${singleLine.slice(0, 199)}…` : singleLine;
}

function statusSortRank(status: SkillMatrixRow['overallStatus']): number {
  switch (status) {
    case 'broken':
      return 0;
    case 'drifted':
      return 1;
    case 'orphan':
      return 2;
    case 'healthy':
      return 3;
  }
}

function priorityIndex(root: SkillRootId): number {
  return ROOT_PRIORITY.indexOf(root);
}

function atomicReplaceSkillTarget(
  targetPath: string,
  prepareStage: (stagePath: string) => void,
): void {
  const parentDir = path.dirname(targetPath);
  fs.mkdirSync(parentDir, { recursive: true });

  const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const stagePath = path.join(parentDir, `.agent-ops-sync-${suffix}`);
  const oldPath = path.join(parentDir, `.agent-ops-prev-${suffix}`);

  let movedOld = false;
  try {
    prepareStage(stagePath);

    let exists = false;
    try {
      fs.lstatSync(targetPath);
      exists = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    if (exists) {
      fs.renameSync(targetPath, oldPath);
      movedOld = true;
    }

    fs.renameSync(stagePath, targetPath);

    if (movedOld) {
      fs.rmSync(oldPath, { recursive: true, force: true });
    }
  } catch (err) {
    fs.rmSync(stagePath, { recursive: true, force: true });
    if (movedOld) {
      try {
        fs.rmSync(targetPath, { recursive: true, force: true });
        fs.renameSync(oldPath, targetPath);
      } catch {
        // best-effort recovery
      }
    }
    throw err;
  }
}

export class SkillsService {
  constructor(
    private readonly paths: AgentOpsPaths,
    private readonly backups: BackupsService,
    private readonly mutex: KeyedMutex = new KeyedMutex(),
  ) {}

  private scanRawCell(root: SkillRootId, skillName: string): RawCellScan {
    const rootDir = this.paths.skillRoots[root].path;
    const entryPath = path.join(rootDir, skillName);
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(entryPath);
    } catch {
      return {
        root,
        exists: false,
        broken: false,
        isSymlink: false,
        symlinkTarget: null,
        resolvedPath: null,
        contentHash: null,
        fullHash: null,
        fileCount: 0,
        totalBytes: 0,
        updatedAt: null,
      };
    }

    const isSymlink = lstat.isSymbolicLink();
    let symlinkTarget: string | null = null;
    let resolvedPath: string | null = null;

    if (isSymlink) {
      try {
        symlinkTarget = fs.readlinkSync(entryPath);
      } catch {
        symlinkTarget = null;
      }
      try {
        const targetStat = fs.statSync(entryPath);
        if (!targetStat.isDirectory()) {
          return {
            root,
            exists: true,
            broken: true,
            isSymlink: true,
            symlinkTarget,
            resolvedPath: null,
            contentHash: null,
            fullHash: null,
            fileCount: 0,
            totalBytes: 0,
            updatedAt: null,
          };
        }
        resolvedPath = fs.realpathSync(entryPath);
      } catch {
        return {
          root,
          exists: true,
          broken: true,
          isSymlink: true,
          symlinkTarget,
          resolvedPath: null,
          contentHash: null,
          fullHash: null,
          fileCount: 0,
          totalBytes: 0,
          updatedAt: null,
        };
      }
    } else if (lstat.isDirectory()) {
      try {
        resolvedPath = fs.realpathSync(entryPath);
      } catch {
        resolvedPath = entryPath;
      }
    } else {
      return {
        root,
        exists: false,
        broken: false,
        isSymlink: false,
        symlinkTarget: null,
        resolvedPath: null,
        contentHash: null,
        fullHash: null,
        fileCount: 0,
        totalBytes: 0,
        updatedAt: null,
      };
    }

    const files = collectFilesRecursive(resolvedPath).sort(comparePosixPath);
    const hasher = crypto.createHash('sha256');
    let totalBytes = 0;
    let latestMtime = Math.round(lstat.mtimeMs);

    for (const file of files) {
      hasher.update(Buffer.from(`${file.relPath}\0`, 'utf8'));
      try {
        hasher.update(fs.readFileSync(file.absPath));
      } catch {
        // ignore transiently unreadable file
      }
      totalBytes += file.bytes;
      if (file.updatedAt > latestMtime) {
        latestMtime = file.updatedAt;
      }
    }

    const fullHash = hasher.digest('hex');
    const contentHash = fullHash.slice(0, 16);

    return {
      root,
      exists: true,
      broken: false,
      isSymlink,
      symlinkTarget,
      resolvedPath,
      contentHash,
      fullHash,
      fileCount: files.length,
      totalBytes,
      updatedAt: latestMtime,
    };
  }

  private buildMatrixRow(name: string, rawCells: Record<SkillRootId, RawCellScan>): SkillMatrixRow {
    const validCells: RawCellScan[] = [];
    let hasBroken = false;
    let existingCount = 0;

    for (const rootId of ROOT_PRIORITY) {
      const scan = rawCells[rootId];
      if (scan.exists) existingCount++;
      if (scan.broken) hasBroken = true;
      if (scan.exists && !scan.broken && scan.fullHash) {
        validCells.push(scan);
      }
    }

    let canonicalFullHash: string | null = null;
    let canonicalRoot: SkillRootId | null = null;

    if (validCells.length > 0) {
      const counts = new Map<string, { count: number; bestRoot: SkillRootId }>();
      for (const cell of validCells) {
        const fh = cell.fullHash!;
        const existing = counts.get(fh);
        if (!existing) {
          counts.set(fh, { count: 1, bestRoot: cell.root });
        } else {
          existing.count += 1;
          if (priorityIndex(cell.root) < priorityIndex(existing.bestRoot)) {
            existing.bestRoot = cell.root;
          }
        }
      }

      let bestCount = -1;
      let bestPriority = Number.MAX_SAFE_INTEGER;
      for (const [fh, info] of counts.entries()) {
        const p = priorityIndex(info.bestRoot);
        if (info.count > bestCount || (info.count === bestCount && p < bestPriority)) {
          bestCount = info.count;
          bestPriority = p;
          canonicalFullHash = fh;
          canonicalRoot = info.bestRoot;
        }
      }
    }

    const cells = {} as Record<SkillRootId, SkillCell>;
    let hasDrifted = false;

    for (const rootId of ROOT_PRIORITY) {
      const scan = rawCells[rootId];
      let status: SkillCell['status'];
      let matchesCanonical = false;

      if (!scan.exists) {
        status = 'missing';
      } else if (scan.broken) {
        status = 'broken';
      } else if (validCells.length === 1) {
        status = 'orphan';
        matchesCanonical = true;
      } else if (scan.fullHash === canonicalFullHash) {
        status = scan.isSymlink ? 'symlink' : 'synced';
        matchesCanonical = true;
      } else {
        status = 'drifted';
        hasDrifted = true;
      }

      cells[rootId] = {
        root: rootId,
        status,
        exists: scan.exists,
        isSymlink: scan.isSymlink,
        symlinkTarget: scan.symlinkTarget,
        resolvedPath: scan.resolvedPath,
        contentHash: scan.contentHash,
        fullHash: scan.fullHash,
        matchesCanonical,
        fileCount: scan.fileCount,
        totalBytes: scan.totalBytes,
        updatedAt: scan.updatedAt,
      };
    }

    let overallStatus: SkillMatrixRow['overallStatus'];
    if (hasBroken) {
      overallStatus = 'broken';
    } else if (hasDrifted) {
      overallStatus = 'drifted';
    } else if (validCells.length === 1) {
      overallStatus = 'orphan';
    } else {
      overallStatus = 'healthy';
    }

    const descRoot = canonicalRoot ?? validCells[0]?.root ?? null;
    let description = '';
    if (descRoot && rawCells[descRoot].resolvedPath) {
      const skillMdPath = path.join(rawCells[descRoot].resolvedPath!, 'SKILL.md');
      try {
        if (fs.existsSync(skillMdPath)) {
          assertRealPathInsideRoot(rawCells[descRoot].resolvedPath!, skillMdPath);
          const mdContent = fs.readFileSync(skillMdPath, 'utf8');
          description = extractDescriptionFromSkillMd(mdContent);
        }
      } catch {
        description = '';
      }
    }

    return {
      name,
      description,
      canonicalRoot,
      canonicalHash: canonicalFullHash ? canonicalFullHash.slice(0, 16) : null,
      overallStatus,
      presentCount: validCells.length,
      cells,
    };
  }

  private scanSingleSkillRow(name: string): SkillMatrixRow | null {
    const rawCells = {} as Record<SkillRootId, RawCellScan>;
    let anyExists = false;
    for (const rootId of ROOT_PRIORITY) {
      const cell = this.scanRawCell(rootId, name);
      if (cell.exists) anyExists = true;
      rawCells[rootId] = cell;
    }
    if (!anyExists) return null;
    return this.buildMatrixRow(name, rawCells);
  }

  scanMatrix(): SkillMatrixResponse {
    const discoveredNames = new Set<string>();
    const roots: SkillRootInfo[] = [];
    const rootMaps = new Map<SkillRootId, Set<string>>();

    for (const rootDef of this.paths.skillRootList) {
      const exists = fs.existsSync(rootDef.path);
      const localNames = new Set<string>();
      if (exists) {
        try {
          const entries = fs.readdirSync(rootDef.path);
          for (const entryName of entries) {
            if (shouldIgnoreEntry(entryName)) {
              continue;
            }
            const entryPath = path.join(rootDef.path, entryName);
            let lstat: fs.Stats;
            try {
              lstat = fs.lstatSync(entryPath);
            } catch {
              continue;
            }
            if (lstat.isDirectory() || lstat.isSymbolicLink()) {
              localNames.add(entryName);
              discoveredNames.add(entryName);
            }
          }
        } catch {
          // ignore unreadable root
        }
      }
      rootMaps.set(rootDef.id, localNames);
      roots.push({
        id: rootDef.id,
        label: rootDef.label,
        path: rootDef.path,
        exists,
        totalSkills: 0,
        brokenCount: 0,
      });
    }

    const rows: SkillMatrixRow[] = [];
    for (const name of Array.from(discoveredNames).sort()) {
      const rawCells = {} as Record<SkillRootId, RawCellScan>;
      let anyExists = false;
      for (const rootId of ROOT_PRIORITY) {
        const hasEntry = rootMaps.get(rootId)?.has(name) ?? false;
        const cell = hasEntry
          ? this.scanRawCell(rootId, name)
          : {
              root: rootId,
              exists: false,
              broken: false,
              isSymlink: false,
              symlinkTarget: null,
              resolvedPath: null,
              contentHash: null,
              fullHash: null,
              fileCount: 0,
              totalBytes: 0,
              updatedAt: null,
            };
        if (cell.exists) anyExists = true;
        rawCells[rootId] = cell;
      }
      if (!anyExists) continue;
      rows.push(this.buildMatrixRow(name, rawCells));
    }

    rows.sort((a, b) => {
      const rankDiff = statusSortRank(a.overallStatus) - statusSortRank(b.overallStatus);
      if (rankDiff !== 0) return rankDiff;
      return a.name.localeCompare(b.name);
    });

    let healthy = 0;
    let drifted = 0;
    let orphan = 0;
    let hasBroken = 0;
    let brokenCells = 0;

    for (const row of rows) {
      if (row.overallStatus === 'healthy') healthy++;
      else if (row.overallStatus === 'drifted') drifted++;
      else if (row.overallStatus === 'orphan') orphan++;
      else if (row.overallStatus === 'broken') hasBroken++;

      for (const rootInfo of roots) {
        const cell = row.cells[rootInfo.id];
        if (cell.exists) rootInfo.totalSkills++;
        if (cell.status === 'broken') {
          rootInfo.brokenCount++;
          brokenCells++;
        }
      }
    }

    return {
      scannedAt: Date.now(),
      roots,
      summary: {
        totalSkills: rows.length,
        healthy,
        drifted,
        orphan,
        hasBroken,
        brokenCells,
      },
      rows,
    };
  }

  getSkillDetail(name: string): SkillDetailResponse {
    const validName = assertValidSkillName(name);
    const row = this.scanSingleSkillRow(validName);
    if (!row) {
      throw new AppError(404, 'NOT_FOUND', `Skill "${validName}" not found in any configured root.`);
    }

    const details = {} as Record<SkillRootId, SkillRootDetail>;
    for (const rootId of ROOT_PRIORITY) {
      const cell = row.cells[rootId];
      let files: SkillFileEntry[] = [];
      let skillMdContent: string | null = null;
      let frontmatter: Record<string, unknown> = {};

      if (cell.exists && cell.status !== 'broken' && cell.resolvedPath) {
        const collected = collectFilesRecursive(cell.resolvedPath).sort(comparePosixPath);
        files = collected.map((f) => ({
          path: f.relPath,
          bytes: f.bytes,
          updatedAt: f.updatedAt,
          isText: isLikelyTextFile(f.relPath, f.absPath),
        }));

        const skillMdPath = path.join(cell.resolvedPath, 'SKILL.md');
        try {
          if (fs.existsSync(skillMdPath)) {
            assertRealPathInsideRoot(cell.resolvedPath, skillMdPath);
            skillMdContent = fs.readFileSync(skillMdPath, 'utf8');
            frontmatter = parseFrontmatter(skillMdContent).data;
          }
        } catch (err) {
          if (err instanceof AppError) throw err;
          skillMdContent = null;
          frontmatter = {};
        }
      }

      details[rootId] = {
        root: rootId,
        cell,
        files,
        skillMdContent,
        frontmatter,
      };
    }

    return {
      name: validName,
      row,
      details,
    };
  }

  diffSkillFile(name: string, left: SkillRootId, right: SkillRootId, file = 'SKILL.md'): DiffResponse {
    const validName = assertValidSkillName(name);
    const normalizedFile = file.replace(/\\/g, '/').trim() || 'SKILL.md';
    // Validate relative file path against a synthetic root first to reject traversal even when missing
    assertSafeRelativeFilePath(path.join(this.paths.skillRoots[left].path, validName), normalizedFile);

    const leftScan = this.scanRawCell(left, validName);
    const rightScan = this.scanRawCell(right, validName);

    const readSide = (scan: RawCellScan): string => {
      if (!scan.exists || scan.broken || !scan.resolvedPath) {
        return '';
      }
      const target = assertSafeRelativeFilePath(scan.resolvedPath, normalizedFile);
      try {
        const realTarget = assertRealPathInsideRoot(scan.resolvedPath, target);
        return fs.readFileSync(realTarget, 'utf8');
      } catch (err) {
        if (err instanceof AppError) throw err;
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return '';
        return '';
      }
    };

    const leftContent = readSide(leftScan);
    const rightContent = readSide(rightScan);
    const diff = computeMyersDiff(leftContent, rightContent);

    return {
      leftLabel: this.paths.skillRoots[left].label,
      rightLabel: this.paths.skillRoots[right].label,
      filePath: normalizedFile,
      identical: diff.identical,
      additions: diff.additions,
      deletions: diff.deletions,
      leftContent,
      rightContent,
      lines: diff.lines,
    };
  }

  async syncSkill(
    name: string,
    params: { sourceRoot: SkillRootId; targetRoots: SkillRootId[]; mode: 'copy' | 'symlink' },
  ): Promise<SkillSyncResponse> {
    const validName = assertValidSkillName(name);

    return this.mutex.run(validName, async () => {
      const sourceRootDef = this.paths.skillRoots[params.sourceRoot];
      const sourcePath = assertPathInsideRoot(sourceRootDef.path, path.join(sourceRootDef.path, validName));
      const sourceScan = this.scanRawCell(params.sourceRoot, validName);

      if (!sourceScan.exists || sourceScan.broken || !sourceScan.resolvedPath) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          `Source skill "${validName}" in "${params.sourceRoot}" is missing or broken.`,
        );
      }

      const sourceRealPath = fs.realpathSync(sourcePath);
      const uniqueTargets = Array.from(new Set(params.targetRoots)).filter((r) => r !== params.sourceRoot);
      const results: SkillSyncResponse['results'] = [];

      for (const targetRoot of uniqueTargets) {
        const targetRootDef = this.paths.skillRoots[targetRoot];
        const targetPath = assertStrictChildInsideRoot(
          targetRootDef.path,
          path.join(targetRootDef.path, validName),
        );
        const prevScan = this.scanRawCell(targetRoot, validName);
        let backupId: string | null = null;

        try {
          const backup = this.backups.createBackup({
            action: 'sync',
            skillName: validName,
            targetRoot,
            targetPath,
            previousHash: prevScan.contentHash,
            summary: `Sync from ${params.sourceRoot} (${params.mode})`,
          });
          backupId = backup.id;

          if (params.mode === 'copy') {
            atomicReplaceSkillTarget(targetPath, (stagePath) => {
              copySkillDirectory(sourceRealPath, stagePath);
            });
          } else {
            atomicReplaceSkillTarget(targetPath, (stagePath) => {
              fs.symlinkSync(sourceRealPath, stagePath);
            });
          }

          results.push({ targetRoot, ok: true, backupId });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          results.push({ targetRoot, ok: false, backupId, error: message });
        }
      }

      const updatedRow = this.scanSingleSkillRow(validName);
      if (!updatedRow) {
        throw new AppError(500, 'INTERNAL_ERROR', `Skill "${validName}" disappeared after sync.`);
      }

      return {
        skillName: validName,
        sourceRoot: params.sourceRoot,
        mode: params.mode,
        results,
        updatedRow,
      };
    });
  }

  async editSkillFile(
    name: string,
    params: { root: SkillRootId; filePath: string; content: string },
  ): Promise<{ backupId: string; updatedRow: SkillMatrixRow }> {
    const validName = assertValidSkillName(name);

    return this.mutex.run(validName, async () => {
      const rootDef = this.paths.skillRoots[params.root];
      const targetDir = assertStrictChildInsideRoot(rootDef.path, path.join(rootDef.path, validName));
      const scan = this.scanRawCell(params.root, validName);

      if (!scan.exists) {
        throw new AppError(404, 'NOT_FOUND', `Skill "${validName}" does not exist in "${params.root}".`);
      }
      if (scan.broken || !scan.resolvedPath) {
        throw new AppError(400, 'BAD_REQUEST', `Skill "${validName}" in "${params.root}" is a broken symlink.`);
      }
      if (scan.isSymlink) {
        throw new AppError(
          409,
          'CONFLICT',
          '该端为软链接共享，请切换到实体基准端编辑，或先以 Copy 模式同步为独立副本后再编辑',
        );
      }

      assertRealPathInsideRoot(rootDef.path, targetDir);
      const effectiveBase = fs.realpathSync(targetDir);
      const safeFilePath = assertSafeRelativeFilePath(effectiveBase, params.filePath);
      assertWritablePathInsideRoot(effectiveBase, safeFilePath);

      const backup = this.backups.createBackup({
        action: 'edit',
        skillName: validName,
        targetRoot: params.root,
        targetPath: targetDir,
        previousHash: scan.contentHash,
        summary: `Edit ${params.filePath} in ${params.root}`,
      });

      fs.mkdirSync(path.dirname(safeFilePath), { recursive: true });
      fs.writeFileSync(safeFilePath, params.content, 'utf8');

      const updatedRow = this.scanSingleSkillRow(validName);
      if (!updatedRow) {
        throw new AppError(500, 'INTERNAL_ERROR', `Skill "${validName}" disappeared after edit.`);
      }

      return {
        backupId: backup.id,
        updatedRow,
      };
    });
  }

  async createSkill(params: {
    name: string;
    description: string;
    body: string;
    targetRoots: SkillRootId[];
    mode: 'copy' | 'symlink';
    canonicalRoot?: SkillRootId;
  }): Promise<{
    name: string;
    primaryRoot: SkillRootId;
    backupIds: Record<string, string>;
    updatedRow: SkillMatrixRow;
  }> {
    const validName = assertValidSkillName(params.name);
    const uniqueRoots = Array.from(new Set(params.targetRoots));
    if (uniqueRoots.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'At least one target root is required.');
    }

    return this.mutex.run(validName, async () => {
      for (const rootId of uniqueRoots) {
        const rootDef = this.paths.skillRoots[rootId];
        const targetPath = assertPathInsideRoot(rootDef.path, path.join(rootDef.path, validName));
        let exists = false;
        try {
          fs.lstatSync(targetPath);
          exists = true;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err;
          }
        }
        if (exists) {
          throw new AppError(
            409,
            'CONFLICT',
            `Skill "${validName}" already exists in root "${rootId}".`,
          );
        }
      }

      const primaryRoot =
        params.canonicalRoot && uniqueRoots.includes(params.canonicalRoot)
          ? params.canonicalRoot
          : uniqueRoots[0];

      const skillMd = serializeFrontmatter(
        {
          name: validName,
          description: params.description.trim(),
        },
        params.body,
      );

      const backupIds: Record<string, string> = {};
      const primaryRootDef = this.paths.skillRoots[primaryRoot];
      const primaryPath = assertPathInsideRoot(primaryRootDef.path, path.join(primaryRootDef.path, validName));

      const primaryBackup = this.backups.createBackup({
        action: 'create',
        skillName: validName,
        targetRoot: primaryRoot,
        targetPath: primaryPath,
        previousHash: null,
        summary: `Create skill in ${primaryRoot}`,
      });
      backupIds[primaryRoot] = primaryBackup.id;

      fs.mkdirSync(primaryPath, { recursive: true });
      fs.writeFileSync(path.join(primaryPath, 'SKILL.md'), skillMd, 'utf8');
      const primaryRealPath = fs.realpathSync(primaryPath);

      for (const targetRoot of uniqueRoots) {
        if (targetRoot === primaryRoot) continue;
        const rootDef = this.paths.skillRoots[targetRoot];
        const targetPath = assertPathInsideRoot(rootDef.path, path.join(rootDef.path, validName));

        const backup = this.backups.createBackup({
          action: 'create',
          skillName: validName,
          targetRoot,
          targetPath,
          previousHash: null,
          summary: `Create skill in ${targetRoot} (${params.mode} from ${primaryRoot})`,
        });
        backupIds[targetRoot] = backup.id;

        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        if (params.mode === 'copy') {
          copySkillDirectory(primaryRealPath, targetPath);
        } else {
          fs.symlinkSync(primaryRealPath, targetPath);
        }
      }

      const updatedRow = this.scanSingleSkillRow(validName);
      if (!updatedRow) {
        throw new AppError(500, 'INTERNAL_ERROR', `Skill "${validName}" failed to scan after creation.`);
      }

      return {
        name: validName,
        primaryRoot,
        backupIds,
        updatedRow,
      };
    });
  }

  async deleteSkill(
    name: string,
    root: SkillRootId,
  ): Promise<{ deleted: true; backupId: string; updatedRow: SkillMatrixRow | null }> {
    const validName = assertValidSkillName(name);

    return this.mutex.run(validName, async () => {
      const rootDef = this.paths.skillRoots[root];
      const targetPath = assertStrictChildInsideRoot(rootDef.path, path.join(rootDef.path, validName));

      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(targetPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new AppError(404, 'NOT_FOUND', `Skill "${validName}" does not exist in root "${root}".`);
        }
        throw err;
      }

      if (!stat.isDirectory() && !stat.isSymbolicLink()) {
        throw new AppError(404, 'NOT_FOUND', `Skill "${validName}" in root "${root}" is not a directory or symlink.`);
      }

      const prevScan = this.scanRawCell(root, validName);
      const backup = this.backups.createBackup({
        action: 'delete',
        skillName: validName,
        targetRoot: root,
        targetPath,
        previousHash: prevScan.contentHash,
        summary: `Delete skill from ${root}`,
      });

      fs.rmSync(targetPath, { recursive: true, force: true });
      const updatedRow = this.scanSingleSkillRow(validName);

      return {
        deleted: true,
        backupId: backup.id,
        updatedRow,
      };
    });
  }
}
