import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { loadEnvConfig, type ServerEnvConfig } from './config/env.js';
import { resolveAgentOpsPaths, type AgentOpsPaths } from './config/paths.js';
import { openAgentOpsDb } from './db/connection.js';
import { registerCockpitRoutes } from './routes/cockpit.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerInspectRoutes } from './routes/inspect.js';
import { registerSessionsRoutes } from './routes/sessions.js';
import { registerSkillsRoutes } from './routes/skills.js';
import { registerVaultRoutes } from './routes/vault.js';
import { BackupsService } from './services/backups.js';
import { CockpitService } from './services/cockpit.js';
import { IndexerService } from './services/indexer.js';
import { McpService } from './services/mcp.js';
import { RulesService } from './services/rules.js';
import { SessionsService } from './services/sessions.js';
import { SkillsService } from './services/skills.js';
import { VaultService } from './services/vault.js';
import type {
  ApiErrorBody,
  CockpitOverviewResponse,
  GlobalSearchResponse,
} from './types/contracts.js';
import { AppError, KeyedMutex } from './utils/security.js';

export interface BuildAppOptions {
  homeDir?: string;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  webDistDir?: string;
  autoSyncOnStart?: boolean;
  logger?: boolean;
}

export interface AgentOpsAppContext {
  app: FastifyInstance;
  db: DatabaseSync;
  paths: AgentOpsPaths;
  env: ServerEnvConfig;
  indexer: IndexerService;
  cockpit: CockpitService;
  sessions: SessionsService;
  skills: SkillsService;
  backups: BackupsService;
  mcp: McpService;
  rules: RulesService;
  vault: VaultService;
  close: () => Promise<void>;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<AgentOpsAppContext> {
  const startedAtMs = Date.now();
  const env = loadEnvConfig(options.env ?? process.env);
  if (options.webDistDir) {
    env.webDistDir = path.resolve(options.webDistDir);
  }
  const paths = resolveAgentOpsPaths({
    homeDir: options.homeDir,
    dataDir: options.dataDir,
    env: options.env,
  });

  const db = openAgentOpsDb(paths.dbPath);

  const skillMutex = new KeyedMutex();
  const backups = new BackupsService(db, paths, skillMutex);
  const skills = new SkillsService(paths, backups, skillMutex);
  const mcp = new McpService(paths);
  const rules = new RulesService(paths);
  const vault = new VaultService(db);
  const indexer = new IndexerService(db, paths, env);
  const sessions = new SessionsService(db, paths, env);

  const getAssetHealth = (): CockpitOverviewResponse['assetHealth'] => {
    const matrix = skills.scanMatrix();
    const mcpOverview = mcp.getOverview();
    const rulesOverview = rules.listRules();

    const mcpAlerts = mcpOverview.diagnostics.filter(
      (d) => d.severity === 'error' || d.severity === 'warn',
    ).length;

    return {
      totalSkills: matrix.summary.totalSkills,
      syncedSkills: matrix.summary.healthy,
      driftedSkills: matrix.summary.drifted,
      orphanSkills: matrix.summary.orphan,
      brokenSymlinks: matrix.summary.brokenCells,
      mcpServers: mcpOverview.servers.length,
      mcpAlerts,
      rulesCount: rulesOverview.totalFiles,
      rulesTotalTokens: rulesOverview.totalEstimatedTokens,
    };
  };

  const cockpit = new CockpitService(db, getAssetHealth);

  const searchGlobal = (rawQuery: string): GlobalSearchResponse => {
    const start = performance.now();
    const query = rawQuery.trim();
    const needle = query.toLowerCase();

    const sessionHits = query ? sessions.searchTopForGlobal(query, 8) : [];

    const matrix = skills.scanMatrix();
    const skillHits = (
      needle
        ? matrix.rows.filter(
            (r) =>
              r.name.toLowerCase().includes(needle) ||
              r.description.toLowerCase().includes(needle),
          )
        : matrix.rows
    )
      .slice(0, 6)
      .map((r) => ({
        name: r.name,
        description: r.description,
        overallStatus: r.overallStatus,
        presentCount: r.presentCount,
      }));

    const cardHits = vault
      .listCards({ q: query || undefined })
      .slice(0, 6)
      .map((c) => ({
        id: c.id,
        title: c.title,
        tags: c.tags,
        updatedAt: c.updatedAt,
      }));

    const mcpOverview = mcp.getOverview();
    const mcpHits = (
      needle
        ? mcpOverview.servers.filter(
            (s) =>
              s.name.toLowerCase().includes(needle) ||
              s.tools.some((t) => t.toLowerCase().includes(needle)),
          )
        : mcpOverview.servers
    )
      .slice(0, 6)
      .map((s) => ({
        name: s.name,
        tools: s.tools,
        hasAlert: s.hasAlert,
      }));

    return {
      query,
      queryTimeMs: Number((performance.now() - start).toFixed(2)),
      sessions: sessionHits,
      skills: skillHits,
      vaultCards: cardHits,
      mcpServers: mcpHits,
    };
  };

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 8 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof AppError) {
      const body: ApiErrorBody = {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      };
      return reply.code(err.statusCode).send(body);
    }

    const fastifyErr = err as { statusCode?: number; message?: string };
    if (fastifyErr?.statusCode && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
      const body: ApiErrorBody = {
        error: {
          code: 'BAD_REQUEST',
          message: fastifyErr.message || 'Bad request',
        },
      };
      return reply.code(fastifyErr.statusCode).send(body);
    }

    app.log.error(err);
    const body: ApiErrorBody = {
      error: {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Internal server error',
      },
    };
    return reply.code(500).send(body);
  });

  // Register all API routes
  registerHealthRoutes(app, { indexer, paths, env, startedAtMs });
  registerCockpitRoutes(app, { cockpit });
  registerSessionsRoutes(app, { sessions });
  registerSkillsRoutes(app, { skills, backups });
  registerInspectRoutes(app, { mcp, rules });
  registerVaultRoutes(app, {
    vault,
    getStarredSessions: () => sessions.listStarredSessions(),
    searchGlobal,
  });

  // Production SPA static hosting (graceful fallback when dist does not exist)
  const indexHtmlPath = path.join(env.webDistDir, 'index.html');
  const hasWebDist = fs.existsSync(env.webDistDir) && fs.existsSync(indexHtmlPath);

  if (hasWebDist) {
    await app.register(fastifyStatic, {
      root: env.webDistDir,
      prefix: '/',
      wildcard: false,
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    const urlPath = request.url.split('?')[0] ?? request.url;
    if (urlPath === '/api' || urlPath.startsWith('/api/')) {
      const body: ApiErrorBody = {
        error: {
          code: 'NOT_FOUND',
          message: `Route ${request.method} ${urlPath} not found.`,
        },
      };
      return reply.code(404).send(body);
    }

    if (hasWebDist && (request.method === 'GET' || request.method === 'HEAD')) {
      return reply.sendFile('index.html');
    }

    const body: ApiErrorBody = {
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found.',
      },
    };
    return reply.code(404).send(body);
  });

  let dbClosed = false;
  const closeDbOnce = (): void => {
    if (!dbClosed) {
      dbClosed = true;
      try {
        db.close();
      } catch {
        // ignore double close
      }
    }
  };

  app.addHook('onClose', async () => {
    await indexer.stop();
    closeDbOnce();
  });

  if (options.autoSyncOnStart) {
    setImmediate(() => {
      const { promise } = indexer.triggerSync({ trigger: 'startup' });
      void promise.catch((err) => {
        app.log.error(err, '[agent-ops] Startup sync failed');
      });
    });
  }

  return {
    app,
    db,
    paths,
    env,
    indexer,
    cockpit,
    sessions,
    skills,
    backups,
    mcp,
    rules,
    vault,
    close: async () => {
      await indexer.stop();
      await app.close();
      closeDbOnce();
    },
  };
}
