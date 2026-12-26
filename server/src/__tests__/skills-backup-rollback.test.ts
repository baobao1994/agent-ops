import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AgentOpsAppContext } from '../app.js';
import type {
  BackupRecord,
  DiffResponse,
  SkillDetailResponse,
  SkillMatrixResponse,
  SkillSyncResponse,
} from '../types/contracts.js';
import { createTestFixture, type TestFixtureContext } from './fixtures.js';

describe('5-Root Skills Matrix, Diff, Sync, Edit, Create, Delete, Backup & Rollback', () => {
  let fixture: TestFixtureContext;
  let ctx: AgentOpsAppContext;

  beforeAll(async () => {
    fixture = createTestFixture();
    ctx = await buildApp({
      homeDir: fixture.fakeHome,
      dataDir: fixture.fakeDataDir,
      autoSyncOnStart: false,
    });
  });

  afterAll(async () => {
    await ctx.close();
    fixture.cleanup();
  });

  it('classifies all 6 skill cell states accurately', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/skills/matrix' });
    expect(res.statusCode).toBe(200);
    const matrix = res.json<SkillMatrixResponse>();
    expect(matrix.summary.totalSkills).toBe(3);

    const alpha = matrix.rows.find((r) => r.name === 'alpha-skill')!;
    expect(alpha.cells.agents.status).toBe('synced');
    expect(alpha.cells.gemini.status).toBe('synced');
    expect(alpha.cells.claude.status).toBe('symlink');
    expect(alpha.cells.opencode.status).toBe('missing');
    expect(alpha.cells.dsh.status).toBe('broken');
    expect(alpha.overallStatus).toBe('broken');
    // presentCount only counts valid roots (excluding missing & broken)
    expect(alpha.presentCount).toBe(3);

    const beta = matrix.rows.find((r) => r.name === 'beta-drift')!;
    expect(beta.cells.agents.status).toBe('synced');
    expect(beta.cells.claude.status).toBe('drifted');
    expect(beta.overallStatus).toBe('drifted');

    const gamma = matrix.rows.find((r) => r.name === 'gamma-orphan')!;
    expect(gamma.cells.agents.status).toBe('orphan');
    expect(gamma.overallStatus).toBe('orphan');
  });

  it('computes detail and Myers Diff between drifted skill roots', async () => {
    const detailRes = await ctx.app.inject({ method: 'GET', url: '/api/skills/beta-drift' });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json<SkillDetailResponse>();
    expect(detail.details.agents.frontmatter.name).toBe('beta-drift');
    expect(detail.details.agents.files.some((f) => f.path === 'SKILL.md')).toBe(true);

    const diffRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/skills/beta-drift/diff?left=agents&right=claude&file=SKILL.md',
    });
    expect(diffRes.statusCode).toBe(200);
    const diff = diffRes.json<DiffResponse>();
    expect(diff.identical).toBe(false);
    expect(diff.additions).toBeGreaterThan(0);
    expect(diff.deletions).toBeGreaterThan(0);
  });

  it('syncs a drifted skill with backup and rolls back to exact previous content', async () => {
    const claudeSkillFile = path.join(fixture.fakeHome, '.claude', 'skills', 'beta-drift', 'SKILL.md');
    const beforeContent = fs.readFileSync(claudeSkillFile, 'utf8');
    expect(beforeContent).toContain('Line B modified');

    // Sync from agents -> claude (copy) & opencode (symlink)
    const syncRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/skills/beta-drift/sync',
      payload: {
        sourceRoot: 'agents',
        targetRoots: ['claude'],
        mode: 'copy',
      },
    });
    expect(syncRes.statusCode).toBe(200);
    const syncData = syncRes.json<SkillSyncResponse>();
    expect(syncData.results[0].ok).toBe(true);
    const backupId = syncData.results[0].backupId!;
    expect(backupId).toMatch(/^bk_/);
    expect(syncData.updatedRow.cells.claude.status).toBe('synced');
    expect(fs.readFileSync(claudeSkillFile, 'utf8')).not.toContain('Line B modified');

    // Rollback restores original drifted content and records safety snapshot with REAL current hash
    const syncedHashBeforeRollback = syncData.updatedRow.cells.claude.contentHash;
    const rbRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/backups/${backupId}/rollback`,
    });
    expect(rbRes.statusCode).toBe(200);
    const rbData = rbRes.json<{ restoredBackup: BackupRecord; safetyBackupId: string }>();
    expect(rbData.safetyBackupId).toMatch(/^bk_/);
    expect(rbData.restoredBackup.restoredAt).not.toBeNull();
    expect(fs.readFileSync(claudeSkillFile, 'utf8')).toBe(beforeContent);

    const backupsList = ctx.backups.listBackups({ skill: 'beta-drift', limit: 10 });
    const safetyRecord = backupsList.find((b) => b.id === rbData.safetyBackupId);
    expect(safetyRecord?.previousHash).toBe(syncedHashBeforeRollback);
    expect(safetyRecord?.previousHash).not.toBe(rbData.restoredBackup.previousHash);
  });

  it('creates, edits, deletes (including broken symlink), and rolls back none/symlink states', async () => {
    // Create new skill across agents (copy) and opencode (symlink)
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/skills',
      payload: {
        name: 'delta-new',
        description: 'Created by test wizard',
        body: '# Delta\n\nInitial instructions.',
        targetRoots: ['agents', 'opencode'],
        mode: 'symlink',
        canonicalRoot: 'agents',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json<{ backupIds: Record<string, string> }>();
    expect(created.backupIds.agents).toMatch(/^bk_/);

    // Duplicate creation must return 409 CONFLICT
    const dupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/skills',
      payload: {
        name: 'delta-new',
        description: 'dup',
        body: 'dup',
        targetRoots: ['agents'],
        mode: 'copy',
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().error.code).toBe('CONFLICT');

    // Online edit SKILL.md
    const editRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/skills/delta-new/file',
      payload: {
        root: 'agents',
        filePath: 'SKILL.md',
        content: '---\nname: delta-new\ndescription: Edited\n---\n\nUpdated body.\n',
      },
    });
    expect(editRes.statusCode).toBe(200);

    // Delete broken symlink on dsh/alpha-skill, then roll back symlink
    const delBrokenRes = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/skills/alpha-skill?root=dsh',
    });
    expect(delBrokenRes.statusCode).toBe(200);
    const delBroken = delBrokenRes.json<{ backupId: string }>();
    const dshLinkPath = path.join(fixture.fakeHome, '.dsh', 'skills', 'alpha-skill');
    expect(() => fs.lstatSync(dshLinkPath)).toThrow();

    const rbLinkRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/backups/${delBroken.backupId}/rollback`,
    });
    expect(rbLinkRes.statusCode).toBe(200);
    expect(fs.lstatSync(dshLinkPath).isSymbolicLink()).toBe(true);

    // Rollback create (hadPrevious: false) removes newly created skill dir
    const rbCreateRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/backups/${created.backupIds.agents}/rollback`,
    });
    expect(rbCreateRes.statusCode).toBe(200);
    expect(fs.existsSync(path.join(fixture.fakeHome, '.agents', 'skills', 'delta-new'))).toBe(false);

    // List backups
    const backupsRes = await ctx.app.inject({ method: 'GET', url: '/api/backups?limit=50' });
    expect(backupsRes.statusCode).toBe(200);
    expect(backupsRes.json<{ items: BackupRecord[] }>().items.length).toBeGreaterThanOrEqual(5);
  });

  it('rejects invalid skill names and path traversal attacks', async () => {
    const badNameRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/skills',
      payload: {
        name: '../evil-skill',
        description: 'bad',
        body: 'bad',
        targetRoots: ['agents'],
        mode: 'copy',
      },
    });
    expect(badNameRes.statusCode).toBe(400);
    expect(badNameRes.json().error.code).toBe('VALIDATION_ERROR');

    const traversalEdit = await ctx.app.inject({
      method: 'PUT',
      url: '/api/skills/alpha-skill/file',
      payload: {
        root: 'agents',
        filePath: '../../.claude.json',
        content: 'pwned',
      },
    });
    expect(traversalEdit.statusCode).toBe(403);
    expect(traversalEdit.json().error.code).toBe('PATH_FORBIDDEN');

    const traversalDiff = await ctx.app.inject({
      method: 'GET',
      url: '/api/skills/alpha-skill/diff?left=agents&right=gemini&file=../../etc/passwd',
    });
    expect(traversalDiff.statusCode).toBe(403);
    expect(traversalDiff.json().error.code).toBe('PATH_FORBIDDEN');
  });

  it('blocks editing a symlinked skill root with 409 CONFLICT and blocks intermediate symlink directory read/write escape with 403 PATH_FORBIDDEN', async () => {
    // 1. Editing claude/alpha-skill (which is a symlink to agents/alpha-skill) must fail with 409
    const agentsSkillMd = path.join(fixture.fakeHome, '.agents', 'skills', 'alpha-skill', 'SKILL.md');
    const agentsBefore = fs.readFileSync(agentsSkillMd, 'utf8');

    const symlinkEditRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/skills/alpha-skill/file',
      payload: {
        root: 'claude',
        filePath: 'SKILL.md',
        content: 'SHOULD NOT OVERWRITE CANONICAL',
      },
    });
    expect(symlinkEditRes.statusCode).toBe(409);
    expect(symlinkEditRes.json().error.code).toBe('CONFLICT');
    expect(fs.readFileSync(agentsSkillMd, 'utf8')).toBe(agentsBefore);

    // 2. Intermediate symlink subdirectory escape read & write
    const outsideDir = path.join(fixture.rootDir, 'outside-secret-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsideSecretFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideSecretFile, 'TOP_SECRET_OUTSIDE_CONTENT', 'utf8');

    const agentsSkillDir = path.join(fixture.fakeHome, '.agents', 'skills', 'alpha-skill');
    const escapeLinkDir = path.join(agentsSkillDir, 'escape-sub');
    fs.symlinkSync(outsideDir, escapeLinkDir);

    const escapeFileLink = path.join(agentsSkillDir, 'escape-file.md');
    fs.symlinkSync(outsideSecretFile, escapeFileLink);

    try {
      // Escape READ via intermediate symlink directory in diff
      const escapeDiffRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/skills/alpha-skill/diff?left=agents&right=gemini&file=escape-sub/secret.txt',
      });
      expect(escapeDiffRes.statusCode).toBe(403);
      expect(escapeDiffRes.json().error.code).toBe('PATH_FORBIDDEN');

      // Escape WRITE into intermediate symlink directory (existing & nested non-existent file)
      const escapeWrite1 = await ctx.app.inject({
        method: 'PUT',
        url: '/api/skills/alpha-skill/file',
        payload: {
          root: 'agents',
          filePath: 'escape-sub/pwned.txt',
          content: 'pwned',
        },
      });
      expect(escapeWrite1.statusCode).toBe(403);
      expect(escapeWrite1.json().error.code).toBe('PATH_FORBIDDEN');
      expect(fs.existsSync(path.join(outsideDir, 'pwned.txt'))).toBe(false);

      const escapeWrite2 = await ctx.app.inject({
        method: 'PUT',
        url: '/api/skills/alpha-skill/file',
        payload: {
          root: 'agents',
          filePath: 'escape-sub/nested/deep.txt',
          content: 'pwned',
        },
      });
      expect(escapeWrite2.statusCode).toBe(403);
      expect(escapeWrite2.json().error.code).toBe('PATH_FORBIDDEN');
      expect(fs.existsSync(path.join(outsideDir, 'nested'))).toBe(false);

      // Escape WRITE through direct external symlink file
      const escapeWrite3 = await ctx.app.inject({
        method: 'PUT',
        url: '/api/skills/alpha-skill/file',
        payload: {
          root: 'agents',
          filePath: 'escape-file.md',
          content: 'pwned-direct',
        },
      });
      expect(escapeWrite3.statusCode).toBe(403);
      expect(escapeWrite3.json().error.code).toBe('PATH_FORBIDDEN');
      expect(fs.readFileSync(outsideSecretFile, 'utf8')).toBe('TOP_SECRET_OUTSIDE_CONTENT');
    } finally {
      fs.rmSync(escapeLinkDir, { force: true });
      fs.rmSync(escapeFileLink, { force: true });
    }
  });
});
