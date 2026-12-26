import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentOpsPaths } from '../config/paths.js';
import type { BackupRecord, SkillRootId } from '../types/contracts.js';
import { SKILL_ROOT_IDS } from '../types/contracts.js';
import {
  AppError,
  assertStrictChildInsideRoot,
  assertValidSkillName,
  computeDirectoryContentHash,
  KeyedMutex,
} from '../utils/security.js';

const BACKUP_IGNORE_NAMES = new Set(['.git', 'node_modules', '__pycache__', '.DS_Store']);

export interface CreateBackupParams {
  action: BackupRecord['action'];
  skillName: string;
  targetRoot: SkillRootId;
  targetPath: string;
  previousHash?: string | null;
  summary?: string;
}

interface BackupDbRow {
  id: string;
  action: string;
  skill_name: string;
  target_root: string;
  target_path: string;
  had_previous: number;
  previous_kind: string;
  previous_symlink: string | null;
  previous_hash: string | null;
  backup_dir: string;
  summary: string;
  created_at: number;
  restored_at: number | null;
}

function isSkillRootId(value: string): value is SkillRootId {
  return (SKILL_ROOT_IDS as readonly string[]).includes(value);
}

function rowToRecord(row: BackupDbRow): BackupRecord {
  return {
    id: row.id,
    action: row.action as BackupRecord['action'],
    skillName: row.skill_name,
    targetRoot: row.target_root as SkillRootId,
    targetPath: row.target_path,
    hadPrevious: Boolean(row.had_previous),
    previousKind: row.previous_kind as BackupRecord['previousKind'],
    previousSymlink: row.previous_symlink,
    previousHash: row.previous_hash,
    summary: row.summary,
    createdAt: Number(row.created_at),
    restoredAt: row.restored_at === null ? null : Number(row.restored_at),
  };
}

function copyDirectoryRecursive(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (BACKUP_IGNORE_NAMES.has(entry.name)) {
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
      copyDirectoryRecursive(srcPath, destPath);
    } else if (stat.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function atomicReplaceTarget(
  targetPath: string,
  prepareStage: (stagePath: string) => void,
): void {
  const parentDir = path.dirname(targetPath);
  fs.mkdirSync(parentDir, { recursive: true });

  const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const stagePath = path.join(parentDir, `.agent-ops-stage-${suffix}`);
  const oldPath = path.join(parentDir, `.agent-ops-old-${suffix}`);

  let movedOld = false;
  try {
    prepareStage(stagePath);

    let targetExists = false;
    try {
      fs.lstatSync(targetPath);
      targetExists = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    if (targetExists) {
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

export class BackupsService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly paths: AgentOpsPaths,
    private readonly mutex: KeyedMutex = new KeyedMutex(),
  ) {}

  createBackup(params: CreateBackupParams): BackupRecord {
    const validSkillName = assertValidSkillName(params.skillName);
    const rootDef = this.paths.skillRoots[params.targetRoot];
    if (!rootDef) {
      throw new AppError(400, 'VALIDATION_ERROR', `Unknown skill root "${String(params.targetRoot)}".`);
    }
    const safeTargetPath = assertStrictChildInsideRoot(rootDef.path, params.targetPath);

    const id = `bk_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const backupDir = path.join(this.paths.backupsDir, id);
    const createdAt = Date.now();

    let hadPrevious = false;
    let previousKind: BackupRecord['previousKind'] = 'none';
    let previousSymlink: string | null = null;

    try {
      fs.mkdirSync(backupDir, { recursive: true });

      let stat: fs.Stats | null = null;
      try {
        stat = fs.lstatSync(safeTargetPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') {
          throw err;
        }
      }

      if (stat) {
        hadPrevious = true;
        if (stat.isSymbolicLink()) {
          previousKind = 'symlink';
          previousSymlink = fs.readlinkSync(safeTargetPath);
        } else if (stat.isDirectory()) {
          previousKind = 'dir';
          const payloadDir = path.join(backupDir, 'payload');
          copyDirectoryRecursive(safeTargetPath, payloadDir);
        } else {
          throw new AppError(
            500,
            'BACKUP_FAILED',
            `Unsupported target entry type at "${safeTargetPath}" for backup.`,
          );
        }
      }

      const meta = {
        id,
        action: params.action,
        skillName: validSkillName,
        targetRoot: params.targetRoot,
        targetPath: safeTargetPath,
        hadPrevious,
        previousKind,
        previousSymlink,
        previousHash: params.previousHash ?? null,
        summary: params.summary ?? '',
        createdAt,
      };
      fs.writeFileSync(path.join(backupDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');

      this.db
        .prepare(
          `INSERT INTO skill_backups (
            id, action, skill_name, target_root, target_path,
            had_previous, previous_kind, previous_symlink, previous_hash,
            backup_dir, summary, created_at, restored_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          id,
          params.action,
          validSkillName,
          params.targetRoot,
          safeTargetPath,
          hadPrevious ? 1 : 0,
          previousKind,
          previousSymlink,
          params.previousHash ?? null,
          backupDir,
          params.summary ?? '',
          createdAt,
        );

      return {
        id,
        action: params.action,
        skillName: validSkillName,
        targetRoot: params.targetRoot,
        targetPath: safeTargetPath,
        hadPrevious,
        previousKind,
        previousSymlink,
        previousHash: params.previousHash ?? null,
        summary: params.summary ?? '',
        createdAt,
        restoredAt: null,
      };
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new AppError(500, 'BACKUP_FAILED', `Failed to create backup for "${validSkillName}": ${message}`);
    }
  }

  listBackups(params?: { skill?: string; limit?: number }): BackupRecord[] {
    const rawLimit = params?.limit ?? 50;
    const limit = Math.max(1, Math.min(200, Math.floor(Number.isFinite(rawLimit) ? rawLimit : 50)));
    const skill = params?.skill?.trim();

    if (skill) {
      const rows = this.db
        .prepare(
          `SELECT id, action, skill_name, target_root, target_path,
                  had_previous, previous_kind, previous_symlink, previous_hash,
                  backup_dir, summary, created_at, restored_at
           FROM skill_backups
           WHERE skill_name = ?
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(skill, limit) as unknown as BackupDbRow[];
      return rows.map(rowToRecord);
    }

    const rows = this.db
      .prepare(
        `SELECT id, action, skill_name, target_root, target_path,
                had_previous, previous_kind, previous_symlink, previous_hash,
                backup_dir, summary, created_at, restored_at
         FROM skill_backups
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(limit) as unknown as BackupDbRow[];
    return rows.map(rowToRecord);
  }

  async rollback(backupId: string): Promise<{ restoredBackup: BackupRecord; safetyBackupId: string }> {
    const row = this.db
      .prepare(
        `SELECT id, action, skill_name, target_root, target_path,
                had_previous, previous_kind, previous_symlink, previous_hash,
                backup_dir, summary, created_at, restored_at
         FROM skill_backups
         WHERE id = ?`,
      )
      .get(backupId) as unknown as BackupDbRow | undefined;

    if (!row) {
      throw new AppError(404, 'NOT_FOUND', `Backup "${backupId}" not found.`);
    }

    if (!isSkillRootId(row.target_root)) {
      throw new AppError(500, 'ROLLBACK_FAILED', `Backup "${backupId}" has invalid target root "${row.target_root}".`);
    }

    const rootDef = this.paths.skillRoots[row.target_root];
    const safeTargetPath = assertStrictChildInsideRoot(rootDef.path, row.target_path);
    const validSkillName = assertValidSkillName(row.skill_name);

    return this.mutex.run(validSkillName, async () => {
      const hadPrevious = Boolean(row.had_previous);
      const previousKind = row.previous_kind as BackupRecord['previousKind'];

      const payloadDir = path.join(row.backup_dir, 'payload');
      if (hadPrevious && previousKind === 'dir') {
        if (!fs.existsSync(payloadDir)) {
          throw new AppError(
            500,
            'ROLLBACK_FAILED',
            `Backup payload missing at "${payloadDir}" for backup "${backupId}".`,
          );
        }
      }
      if (hadPrevious && previousKind === 'symlink' && !row.previous_symlink) {
        throw new AppError(
          500,
          'ROLLBACK_FAILED',
          `Backup symlink target missing for backup "${backupId}".`,
        );
      }

      const currentHash = computeDirectoryContentHash(safeTargetPath);

      const safetyBackup = this.createBackup({
        action: 'rollback',
        skillName: validSkillName,
        targetRoot: row.target_root as SkillRootId,
        targetPath: safeTargetPath,
        previousHash: currentHash,
        summary: `Safety snapshot before rollback to ${backupId}`,
      });

      try {
        if (!hadPrevious || previousKind === 'none') {
          fs.rmSync(safeTargetPath, { recursive: true, force: true });
        } else if (previousKind === 'symlink') {
          atomicReplaceTarget(safeTargetPath, (stagePath) => {
            fs.symlinkSync(row.previous_symlink!, stagePath);
          });
        } else if (previousKind === 'dir') {
          atomicReplaceTarget(safeTargetPath, (stagePath) => {
            copyDirectoryRecursive(payloadDir, stagePath);
          });
        }

        const restoredAt = Date.now();
        this.db
          .prepare(`UPDATE skill_backups SET restored_at = ? WHERE id = ?`)
          .run(restoredAt, backupId);

        const restoredBackup = rowToRecord({ ...row, restored_at: restoredAt });
        return {
          restoredBackup,
          safetyBackupId: safetyBackup.id,
        };
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        throw new AppError(
          500,
          'ROLLBACK_FAILED',
          `Failed to rollback backup "${backupId}": ${message}`,
        );
      }
    });
  }
}
