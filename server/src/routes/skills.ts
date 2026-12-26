import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BackupsService } from '../services/backups.js';
import type { SkillsService } from '../services/skills.js';
import { SKILL_ROOT_IDS } from '../types/contracts.js';
import { AppError } from '../utils/security.js';

const skillRootSchema = z.enum(SKILL_ROOT_IDS as unknown as [string, ...string[]] as [
  'agents',
  'gemini',
  'claude',
  'opencode',
  'dsh',
]);

const nameParamsSchema = z.object({
  name: z.string().min(1),
});

const backupParamsSchema = z.object({
  backupId: z.string().min(1),
});

const diffQuerySchema = z.object({
  left: skillRootSchema,
  right: skillRootSchema,
  file: z.string().optional(),
});

const syncBodySchema = z.object({
  sourceRoot: skillRootSchema,
  targetRoots: z.array(skillRootSchema).min(1),
  mode: z.enum(['copy', 'symlink']),
});

const editFileBodySchema = z.object({
  root: skillRootSchema,
  filePath: z.string().min(1),
  content: z.string(),
});

const createSkillBodySchema = z.object({
  name: z.string().min(1),
  description: z.string().default(''),
  body: z.string().default(''),
  targetRoots: z.array(skillRootSchema).min(1),
  mode: z.enum(['copy', 'symlink']).default('copy'),
  canonicalRoot: skillRootSchema.optional(),
});

const deleteQuerySchema = z.object({
  root: skillRootSchema,
});

const listBackupsQuerySchema = z.object({
  skill: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

function parseOrThrow<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ');
    throw new AppError(400, 'VALIDATION_ERROR', message || 'Validation failed.', result.error.issues);
  }
  return result.data;
}

export interface SkillsRoutesDeps {
  skills: SkillsService;
  backups: BackupsService;
}

export function registerSkillsRoutes(app: FastifyInstance, deps: SkillsRoutesDeps): void {
  const { skills, backups } = deps;

  app.get('/api/skills/matrix', async () => {
    return skills.scanMatrix();
  });

  app.get('/api/skills/:name', async (request) => {
    const params = parseOrThrow(nameParamsSchema, request.params);
    return skills.getSkillDetail(params.name);
  });

  app.get('/api/skills/:name/diff', async (request) => {
    const params = parseOrThrow(nameParamsSchema, request.params);
    const query = parseOrThrow(diffQuerySchema, request.query);
    return skills.diffSkillFile(params.name, query.left, query.right, query.file ?? 'SKILL.md');
  });

  app.post('/api/skills/:name/sync', async (request) => {
    const params = parseOrThrow(nameParamsSchema, request.params);
    const body = parseOrThrow(syncBodySchema, request.body);
    return skills.syncSkill(params.name, body);
  });

  app.put('/api/skills/:name/file', async (request) => {
    const params = parseOrThrow(nameParamsSchema, request.params);
    const body = parseOrThrow(editFileBodySchema, request.body);
    return skills.editSkillFile(params.name, body);
  });

  app.post('/api/skills', async (request, reply) => {
    const body = parseOrThrow(createSkillBodySchema, request.body);
    const result = await skills.createSkill(body);
    return reply.code(201).send(result);
  });

  app.delete('/api/skills/:name', async (request) => {
    const params = parseOrThrow(nameParamsSchema, request.params);
    const query = parseOrThrow(deleteQuerySchema, request.query);
    return skills.deleteSkill(params.name, query.root);
  });

  app.get('/api/backups', async (request) => {
    const query = parseOrThrow(listBackupsQuerySchema, request.query);
    return { items: backups.listBackups({ skill: query.skill, limit: query.limit }) };
  });

  app.post('/api/backups/:backupId/rollback', async (request) => {
    const params = parseOrThrow(backupParamsSchema, request.params);
    return backups.rollback(params.backupId);
  });
}
