import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ServerEnvConfig } from '../config/env.js';
import type { AgentOpsPaths } from '../config/paths.js';
import type { IndexerService } from '../services/indexer.js';
import { SOURCE_TOOLS, type HealthResponse } from '../types/contracts.js';
import { AppError } from '../utils/security.js';

const syncBodySchema = z
  .object({
    full: z.boolean().optional(),
    sources: z.array(z.enum(SOURCE_TOOLS as unknown as [string, ...string[]])).optional(),
  })
  .optional();

export interface HealthRouteDeps {
  indexer: IndexerService;
  paths: AgentOpsPaths;
  env: ServerEnvConfig;
  startedAtMs?: number;
}

export function registerHealthRoutes(app: FastifyInstance, deps: HealthRouteDeps): void {
  const bootTimeMs = deps.startedAtMs ?? Date.now();

  app.get('/api/health', async (): Promise<HealthResponse> => {
    return {
      status: 'ok',
      version: deps.env.version,
      realHome: deps.paths.realHome,
      dataDir: deps.paths.dataDir,
      detectedGeminiRoots: deps.paths.geminiRoots,
      uptimeSec: Math.max(0, Math.round((Date.now() - bootTimeMs) / 1000)),
      index: deps.indexer.getStatus(),
    };
  });

  app.get('/api/index/status', async () => {
    return deps.indexer.getStatus();
  });

  app.post('/api/index/sync', async (request, reply) => {
    const parsed = syncBodySchema.safeParse(request.body ?? undefined);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid sync request body.', parsed.error.issues);
    }

    const result = deps.indexer.triggerSync({
      full: parsed.data?.full,
      sources: parsed.data?.sources as HealthResponse['index']['sources'] extends Record<infer K, unknown>
        ? K[]
        : never,
      trigger: 'manual',
    });

    reply.code(202);
    return {
      jobId: result.jobId,
      status: result.status,
    };
  });

  app.get('/api/index/stream', async (request, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (eventName: string, data: unknown): void => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    writeEvent('snapshot', deps.indexer.getStatus());

    const unsubscribe = deps.indexer.subscribe((ev) => {
      writeEvent(ev.type, ev.data);
    });

    const heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) return;
      res.write(': ping\n\n');
    }, 20_000);

    const cleanup = (): void => {
      clearInterval(heartbeat);
      unsubscribe();
    };

    request.raw.on('close', cleanup);
    request.raw.on('error', cleanup);
    res.on('close', cleanup);
  });
}
