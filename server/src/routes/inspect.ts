import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { McpService } from '../services/mcp.js';
import type { RulesService } from '../services/rules.js';
import { AppError } from '../utils/security.js';

const ruleContentQuerySchema = z.object({
  id: z.string().min(1),
});

const ruleDiffQuerySchema = z
  .object({
    leftId: z.string().min(1).optional(),
    rightId: z.string().min(1).optional(),
    left: z.string().min(1).optional(),
    right: z.string().min(1).optional(),
  })
  .refine((v) => Boolean(v.leftId ?? v.left) && Boolean(v.rightId ?? v.right), {
    message: 'Both leftId (or left) and rightId (or right) are required.',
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

export interface InspectRoutesDeps {
  mcp: McpService;
  rules: RulesService;
}

export function registerInspectRoutes(app: FastifyInstance, deps: InspectRoutesDeps): void {
  const { mcp, rules } = deps;

  app.get('/api/mcp/overview', async () => {
    return mcp.getOverview();
  });

  app.get('/api/rules', async () => {
    return rules.listRules();
  });

  app.get('/api/rules/content', async (request) => {
    const query = parseOrThrow(ruleContentQuerySchema, request.query);
    return rules.getRuleContent(query.id);
  });

  app.get('/api/rules/diff', async (request) => {
    const query = parseOrThrow(ruleDiffQuerySchema, request.query);
    const leftId = (query.leftId ?? query.left)!;
    const rightId = (query.rightId ?? query.right)!;
    return rules.diffRules(leftId, rightId);
  });
}
