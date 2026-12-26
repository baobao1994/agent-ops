import { buildApp } from './app.js';

async function main(): Promise<void> {
  const ctx = await buildApp({
    autoSyncOnStart: false,
    logger: true,
  });

  // Listen first for zero-blocking cold start, then trigger startup incremental index on next tick
  await ctx.app.listen({
    host: ctx.env.host,
    port: ctx.env.port,
  });

  setImmediate(() => {
    const { promise } = ctx.indexer.triggerSync({ trigger: 'startup' });
    void promise.catch((err) => {
      ctx.app.log.error(err, '[agent-ops] Startup background sync failed');
    });
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    ctx.app.log.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await ctx.close();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

main().catch((err) => {
  console.error('[agent-ops] Fatal startup error:', err);
  process.exit(1);
});
