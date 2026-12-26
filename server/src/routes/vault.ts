import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { VaultService } from '../services/vault.js';
import type { GlobalSearchResponse, StarredSessionItem } from '../types/contracts.js';
import { AppError } from '../utils/security.js';

const listCardsQuerySchema = z.object({
  q: z.string().optional(),
  tag: z.string().optional(),
});

const cardIdParamsSchema = z.object({
  id: z.string().min(1),
});

const createCardBodySchema = z.object({
  title: z.string().trim().min(1),
  tags: z.array(z.string()).optional(),
  sourceSessionId: z.string().nullable().optional(),
  markdown: z.string().default(''),
  commands: z.array(z.string()).optional(),
  files: z.array(z.string()).optional(),
});

const updateCardBodySchema = z.object({
  title: z.string().trim().min(1).optional(),
  tags: z.array(z.string()).optional(),
  sourceSessionId: z.string().nullable().optional(),
  markdown: z.string().optional(),
  commands: z.array(z.string()).optional(),
  files: z.array(z.string()).optional(),
});

const globalSearchQuerySchema = z.object({
  q: z.string().default(''),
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

export interface VaultRoutesDeps {
  vault: VaultService;
  getStarredSessions: () => StarredSessionItem[];
  searchGlobal: (q: string) => GlobalSearchResponse;
}

export function registerVaultRoutes(app: FastifyInstance, deps: VaultRoutesDeps): void {
  const { vault, getStarredSessions, searchGlobal } = deps;

  app.get('/api/vault/cards', async (request) => {
    const query = parseOrThrow(listCardsQuerySchema, request.query);
    return { items: vault.listCards({ q: query.q, tag: query.tag }) };
  });

  app.post('/api/vault/cards', async (request, reply) => {
    const body = parseOrThrow(createCardBodySchema, request.body);
    const card = vault.createCard(body);
    return reply.code(201).send(card);
  });

  app.put('/api/vault/cards/:id', async (request) => {
    const params = parseOrThrow(cardIdParamsSchema, request.params);
    const body = parseOrThrow(updateCardBodySchema, request.body);
    return vault.updateCard(params.id, body);
  });

  app.delete('/api/vault/cards/:id', async (request) => {
    const params = parseOrThrow(cardIdParamsSchema, request.params);
    return vault.deleteCard(params.id);
  });

  app.get('/api/vault/cards/:id/export', async (request) => {
    const params = parseOrThrow(cardIdParamsSchema, request.params);
    return vault.exportCard(params.id);
  });

  app.get('/api/vault/starred', async () => {
    return { items: getStarredSessions() };
  });

  app.get('/api/search/global', async (request) => {
    const query = parseOrThrow(globalSearchQuerySchema, request.query);
    return searchGlobal(query.q);
  });
}
