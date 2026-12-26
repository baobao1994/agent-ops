import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SessionsService } from '../services/sessions.js';
import { AppError } from '../utils/security.js';

const boolQuery = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1')
  .optional();

const listSessionsQuerySchema = z.object({
  q: z.string().max(500).optional(),
  source: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  project: z.string().max(1024).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  hasThinking: boolQuery,
  hasToolError: boolQuery,
  starredOnly: boolQuery,
  sort: z.enum(['updated_desc', 'tokens_desc', 'relevance']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const idParamSchema = z.object({
  id: z.string().min(1).max(512),
});

const exportBodySchema = z.object({
  format: z.enum(['markdown', 'skill_draft']),
  includeThinking: z.boolean().optional(),
  includeToolOutput: z.boolean().optional(),
});

const starBodySchema = z.object({
  starred: z.boolean(),
  pinned: z.boolean().optional(),
  note: z.string().max(4000).optional(),
});

export interface SessionsRouteDeps {
  sessions: SessionsService;
}

export function registerSessionsRoutes(app: FastifyInstance, deps: SessionsRouteDeps): void {
  app.get('/api/sessions', async (request) => {
    const parsed = listSessionsQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Invalid sessions query parameters.',
        parsed.error.issues,
      );
    }

    return deps.sessions.listSessions(parsed.data);
  });

  // Register static /facets before /:id
  app.get('/api/sessions/facets', async () => {
    return deps.sessions.getFacets();
  });

  app.get('/api/sessions/:id', async (request) => {
    const parsed = idParamSchema.safeParse(request.params ?? {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid session id.', parsed.error.issues);
    }
    return deps.sessions.getSessionDetail(parsed.data.id);
  });

  app.get('/api/sessions/:id/resume', async (request) => {
    const parsed = idParamSchema.safeParse(request.params ?? {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid session id.', parsed.error.issues);
    }
    return deps.sessions.getSessionResume(parsed.data.id);
  });

  app.post('/api/sessions/:id/export', async (request) => {
    const paramParsed = idParamSchema.safeParse(request.params ?? {});
    if (!paramParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid session id.', paramParsed.error.issues);
    }
    const bodyParsed = exportBodySchema.safeParse(request.body ?? {});
    if (!bodyParsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Invalid export request body.',
        bodyParsed.error.issues,
      );
    }
    return deps.sessions.exportSession(paramParsed.data.id, bodyParsed.data);
  });

  app.post('/api/sessions/:id/star', async (request) => {
    const paramParsed = idParamSchema.safeParse(request.params ?? {});
    if (!paramParsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid session id.', paramParsed.error.issues);
    }
    const bodyParsed = starBodySchema.safeParse(request.body ?? {});
    if (!bodyParsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Invalid star request body.',
        bodyParsed.error.issues,
      );
    }
    return deps.sessions.setStarred(paramParsed.data.id, bodyParsed.data);
  });
}
