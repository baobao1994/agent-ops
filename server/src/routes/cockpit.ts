import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CockpitService } from '../services/cockpit.js';
import { SOURCE_TOOLS, type SourceTool } from '../types/contracts.js';
import { AppError } from '../utils/security.js';

const overviewQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).optional(),
  source: z.enum(SOURCE_TOOLS as unknown as [string, ...string[]]).optional(),
  project: z.string().max(1024).optional(),
});

export interface CockpitRouteDeps {
  cockpit: CockpitService;
}

export function registerCockpitRoutes(app: FastifyInstance, deps: CockpitRouteDeps): void {
  app.get('/api/cockpit/overview', async (request) => {
    const parsed = overviewQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Invalid cockpit query parameters.',
        parsed.error.issues,
      );
    }

    return deps.cockpit.getOverview({
      days: parsed.data.days ?? 90,
      source: parsed.data.source as SourceTool | undefined,
      project: parsed.data.project,
    });
  });
}
