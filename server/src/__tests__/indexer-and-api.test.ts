import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AgentOpsAppContext } from '../app.js';
import type {
  CockpitOverviewResponse,
  DiffResponse,
  GlobalSearchResponse,
  HealthResponse,
  McpOverviewResponse,
  RuleContentResponse,
  RulesOverviewResponse,
  SessionDetailResponse,
  SessionExportResponse,
  SessionFacetsResponse,
  SessionListResponse,
  VaultCard,
} from '../types/contracts.js';
import { createTestFixture, type TestFixtureContext } from './fixtures.js';

describe('Indexer, Archaeology, Cockpit, MCP, Rules, Vault & Global Search API', () => {
  let fixture: TestFixtureContext;
  let ctx: AgentOpsAppContext;

  beforeAll(async () => {
    fixture = createTestFixture();
    const fakeDist = path.join(fixture.rootDir, 'web-dist');
    fs.mkdirSync(fakeDist, { recursive: true });
    fs.writeFileSync(path.join(fakeDist, 'index.html'), '<!doctype html><html><body>SPA</body></html>');

    ctx = await buildApp({
      homeDir: fixture.fakeHome,
      dataDir: fixture.fakeDataDir,
      webDistDir: fakeDist,
      autoSyncOnStart: false,
    });

    const sync = ctx.indexer.triggerSync({ trigger: 'manual', full: true });
    await sync.promise;
  });

  afterAll(async () => {
    await ctx.close();
    fixture.cleanup();
  });

  it('indexes all 6 sources accurately, deduplicates Antigravity profile brain, and merges newer metadata', async () => {
    const healthRes = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(healthRes.statusCode).toBe(200);
    const health = healthRes.json<HealthResponse>();
    expect(health.status).toBe('ok');
    expect(health.realHome).toBe(fixture.fakeHome);
    expect(health.detectedGeminiRoots.length).toBe(2);
    // 1 DSH + 1 Antigravity (deduped!) + 2 OpenCode + 2 Paseo + 1 Claude + 1 Codex = 8
    expect(health.index.totalSessions).toBe(8);

    // Check Antigravity title came from newer profile conversation_metadata.json
    const agyRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`antigravity:${fixture.antigravityConvId}`)}`,
    });
    expect(agyRes.statusCode).toBe(200);
    const agyDetail = agyRes.json<SessionDetailResponse>();
    expect(agyDetail.session.title).toBe('国密 SM3 网关与缓存穿透排查');
    // Verify transcript_full.jsonl lazy hydration worked on step 2
    const stepTextAll = agyDetail.steps.map((s) => `${s.text ?? ''} ${JSON.stringify(s.toolCalls ?? [])}`).join('\n');
    expect(stepTextAll).toContain('FULL_EXPANDED_SM3_CONTENT_FROM_TRANSCRIPT_FULL');

    // Incremental re-sync skips unchanged items, emits flat SSE payloads, and preserves count
    const capturedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
    const unsub = ctx.indexer.subscribe((ev) => {
      capturedEvents.push({ type: ev.type, data: ev.data as unknown as Record<string, unknown> });
    });
    const resync = ctx.indexer.triggerSync({ trigger: 'manual', full: false });
    const status = await resync.promise;
    unsub();

    expect(status.totalSessions).toBe(8);
    expect(status.sources.dsh.skipped).toBe(1);
    expect(status.sources.antigravity.skipped).toBe(1);

    const sourceDoneEv = capturedEvents.find((e) => e.type === 'source_done');
    expect(sourceDoneEv).toBeDefined();
    expect(typeof sourceDoneEv?.data.source).toBe('string');
    expect(typeof sourceDoneEv?.data.processed).toBe('number');
    expect(typeof sourceDoneEv?.data.total).toBe('number');
    expect(sourceDoneEv?.data.sources).toBeDefined();

    const completeEv = capturedEvents.find((e) => e.type === 'complete');
    expect(completeEv).toBeDefined();
    expect(completeEv?.data.state).toBe('idle');
    expect(typeof completeEv?.data.totalSessions).toBe('number');
    expect(typeof completeEv?.data.processed).toBe('number');
    expect(typeof completeEv?.data.total).toBe('number');
  });

  it('never reads OpenCode credential/account tables or Paseo credential/timeline_text tables', async () => {
    const allSessions = ctx.db.prepare('SELECT * FROM sessions').all();
    const allFts = ctx.db.prepare('SELECT * FROM sessions_fts').all();
    const dump = JSON.stringify({ allSessions, allFts });

    expect(dump).not.toContain(fixture.sentinels.opencodeCredential);
    expect(dump).not.toContain(fixture.sentinels.paseoCredential);
    expect(dump).not.toContain(fixture.sentinels.paseoTimelineText);
  });

  it('supports 1..4 char CJK and English identifier FTS5 search with XSS-safe snippets', async () => {
    for (const [q, expectedId] of [
      ['锁', `claude:${fixture.claudeSessionId}`],
      ['缓存', `dsh:${fixture.dshRawId}`],
      ['国密', `antigravity:${fixture.antigravityConvId}`],
      ['会话考古', `dsh:${fixture.dshRawId}`],
      ['withFileLock', `dsh:${fixture.dshRawId}`],
      ['Fastify', `dsh:${fixture.dshRawId}`],
    ] as const) {
      const res = await ctx.app.inject({
        method: 'GET',
        url: `/api/sessions?q=${encodeURIComponent(q)}`,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json<SessionListResponse>();
      expect(body.total, `query "${q}" should match`).toBeGreaterThanOrEqual(1);
      expect(body.items.some((i) => i.id === expectedId)).toBe(true);
    }

    // Verify XSS escaping in snippetHtml
    const xssRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions?q=${encodeURIComponent('withFileLock')}`,
    });
    const xssBody = xssRes.json<SessionListResponse>();
    const dshHit = xssBody.items.find((i) => i.id === `dsh:${fixture.dshRawId}`);
    expect(dshHit?.snippetHtml).toBeTruthy();
    expect(dshHit?.snippetHtml).toContain('<mark>');
    expect(dshHit?.snippetHtml).not.toContain('<script>');
  });

  it('replays DSH, OpenCode, Paseo sessions with touched files, shell commands, subagent trees & anti-double-count', async () => {
    // DSH replay: deduplicated tool/call, touched files, shell commands with error
    const dshRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`dsh:${fixture.dshRawId}`)}`,
    });
    expect(dshRes.statusCode).toBe(200);
    const dshDetail = dshRes.json<SessionDetailResponse>();
    expect(dshDetail.session.toolCallCount).toBe(2);
    expect(dshDetail.session.toolErrorCount).toBe(1);
    expect(dshDetail.session.hasThinking).toBe(true);
    expect(dshDetail.session.hasToolError).toBe(true);
    expect(dshDetail.touchedFiles.some((f) => f.path.endsWith('src/lock.ts') && f.operations.includes('edit'))).toBe(true);
    expect(dshDetail.shellCommands.some((c) => c.command.includes('pnpm test') && c.isError)).toBe(true);

    // Paseo replay: tokens=0, linkedNativeSessionId -> dsh, subagentTree has parent+child
    const paseoRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`paseo:${fixture.paseoParentId}`)}`,
    });
    expect(paseoRes.statusCode).toBe(200);
    const paseoDetail = paseoRes.json<SessionDetailResponse>();
    expect(paseoDetail.session.tokens.total).toBe(0);
    expect(paseoDetail.session.linkedNativeSessionId).toBe(`dsh:${fixture.dshRawId}`);
    expect(paseoDetail.linkedNativeSummary?.sessionId).toBe(`dsh:${fixture.dshRawId}`);
    expect(paseoDetail.linkedNativeSummary?.tokens.total).toBeGreaterThan(0);
    expect(paseoDetail.subagentTree).not.toBeNull();
    expect(paseoDetail.subagentTree?.children.some((c) => c.rawId === fixture.paseoChildId)).toBe(true);
    expect(paseoDetail.shellCommands.some((c) => c.command === 'pnpm --dir server test')).toBe(true);

    // OpenCode replay: patch files captured in touchedFiles
    const ocRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`opencode:${fixture.opencodeParentId}`)}`,
    });
    expect(ocRes.statusCode).toBe(200);
    const ocDetail = ocRes.json<SessionDetailResponse>();
    expect(ocDetail.touchedFiles.some((f) => f.path.endsWith('src/routes.ts'))).toBe(true);
    expect(ocDetail.subagentTree?.children.some((c) => c.rawId === fixture.opencodeChildId)).toBe(true);

    // Export markdown & skill_draft
    const mdRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/sessions/${encodeURIComponent(`dsh:${fixture.dshRawId}`)}/export`,
      payload: { format: 'markdown', includeThinking: true, includeToolOutput: true },
    });
    expect(mdRes.statusCode).toBe(200);
    const mdBody = mdRes.json<SessionExportResponse>();
    expect(mdBody.content).toContain('<details><summary>Thinking</summary>');
    expect(mdBody.content).toContain('FAIL cache.test.ts');

    const draftRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/sessions/${encodeURIComponent(`dsh:${fixture.dshRawId}`)}/export`,
      payload: { format: 'skill_draft' },
    });
    expect(draftRes.statusCode).toBe(200);
    expect(draftRes.json<SessionExportResponse>().suggestedSkillName).toMatch(
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/,
    );

    // Facets & Starred
    const facetsRes = await ctx.app.inject({ method: 'GET', url: '/api/sessions/facets' });
    expect(facetsRes.statusCode).toBe(200);
    expect(facetsRes.json<SessionFacetsResponse>().sources.length).toBeGreaterThanOrEqual(6);

    const starRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/sessions/${encodeURIComponent(`dsh:${fixture.dshRawId}`)}/star`,
      payload: { starred: true, pinned: true, note: '关键案例' },
    });
    expect(starRes.statusCode).toBe(200);

    const starredListRes = await ctx.app.inject({ method: 'GET', url: '/api/vault/starred' });
    expect(starredListRes.statusCode).toBe(200);
    expect(starredListRes.json<{ items: Array<{ id: string }> }>().items[0]?.id).toBe(
      `dsh:${fixture.dshRawId}`,
    );
  });

  it('returns complete Cockpit overview with 90-day heatmap and assetHealth', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/cockpit/overview?days=90' });
    expect(res.statusCode).toBe(200);
    const data = res.json<CockpitOverviewResponse>();
    expect(data.kpis.totalSessions).toBe(8);
    expect(data.bySource.length).toBe(10);
    expect(data.heatmap.length).toBe(90);
    expect(data.topModels.length).toBeGreaterThan(0);
    expect(data.topProjects.length).toBeGreaterThan(0);
    expect(data.topTools.length).toBeGreaterThan(0);
    expect(data.assetHealth.totalSkills).toBe(3);
    expect(data.assetHealth.mcpAlerts).toBeGreaterThanOrEqual(4);
    expect(data.assetHealth.rulesCount).toBe(4);
  });

  it('sanitizes all MCP secrets and detects all 5 diagnostic codes', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/mcp/overview' });
    expect(res.statusCode).toBe(200);
    const rawText = res.body;
    const data = res.json<McpOverviewResponse>();

    // Zero secret value leakage
    expect(rawText).not.toContain(fixture.sentinels.claudeApiKey);
    expect(rawText).not.toContain(fixture.sentinels.claudeArgToken);
    expect(rawText).not.toContain(fixture.sentinels.claudeUrlSecret);
    expect(rawText).not.toContain(fixture.sentinels.geminiBearer);
    expect(rawText).not.toContain(fixture.sentinels.opencodeEnvSecret);
    expect(rawText).not.toContain('secret999');
    expect(rawText).not.toContain('hide_me');

    const codes = new Set(data.diagnostics.map((d) => d.code));
    expect(codes.has('INVALID_KEY')).toBe(true);
    expect(codes.has('MISSING_COMMAND')).toBe(true);
    expect(codes.has('EMPTY_CONFIG')).toBe(true);
    expect(codes.has('CROSS_TOOL_DRIFT')).toBe(true);
    expect(codes.has('DISABLED')).toBe(true);
  });

  it('estimates Rules token budget and computes Myers Diff between two rule files', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/rules' });
    expect(res.statusCode).toBe(200);
    const data = res.json<RulesOverviewResponse>();
    expect(data.totalFiles).toBe(4);
    expect(data.totalEstimatedTokens).toBeGreaterThan(0);
    expect(data.contextBudget200kPct).toBeGreaterThan(0);

    const [f1, f2] = data.files;
    const contentRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/rules/content?id=${encodeURIComponent(f1.id)}`,
    });
    expect(contentRes.statusCode).toBe(200);
    expect(contentRes.json<RuleContentResponse>().content.length).toBeGreaterThan(0);

    const diffRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/rules/diff?leftId=${encodeURIComponent(f1.id)}&rightId=${encodeURIComponent(f2.id)}`,
    });
    expect(diffRes.statusCode).toBe(200);
    const diff = diffRes.json<DiffResponse>();
    expect(diff.identical).toBe(false);
    expect(diff.additions + diff.deletions).toBeGreaterThan(0);
  });

  it('supports Knowledge Vault CRUD, export, Global ⌘K search, and SPA fallback', async () => {
    // Create card
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/vault/cards',
      payload: {
        title: '缓存穿透排查清单',
        tags: ['cache', 'fastify'],
        sourceSessionId: `dsh:${fixture.dshRawId}`,
        markdown: '先看 cacheHitRate，再检查锁竞争。',
        commands: ['pnpm test --filter cache'],
        files: ['src/lock.ts'],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const card = createRes.json<VaultCard>();
    expect(card.id).toMatch(/^vc_/);

    // Update card
    const updateRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/vault/cards/${card.id}`,
      payload: { title: '缓存穿透排查清单 v2', tags: ['cache', 'sm3'] },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json<VaultCard>().title).toBe('缓存穿透排查清单 v2');

    // List with tag filter
    const listRes = await ctx.app.inject({ method: 'GET', url: '/api/vault/cards?tag=sm3' });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<{ items: VaultCard[] }>().items.length).toBe(1);

    // Export card
    const exportRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/vault/cards/${card.id}/export`,
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.json<{ content: string }>().content).toContain('缓存穿透排查清单 v2');

    // Global ⌘K Search
    const searchRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/search/global?q=${encodeURIComponent('缓存')}`,
    });
    expect(searchRes.statusCode).toBe(200);
    const globalData = searchRes.json<GlobalSearchResponse>();
    expect(globalData.sessions.length).toBeGreaterThanOrEqual(1);
    expect(globalData.vaultCards.length).toBe(1);

    // Delete card
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/vault/cards/${card.id}`,
    });
    expect(delRes.statusCode).toBe(200);

    // SPA fallback vs API 404
    const spaRes = await ctx.app.inject({ method: 'GET', url: '/skills/matrix' });
    expect(spaRes.statusCode).toBe(200);
    expect(spaRes.body).toContain('SPA');

    const api404 = await ctx.app.inject({ method: 'GET', url: '/api/does-not-exist' });
    expect(api404.statusCode).toBe(404);
    expect(api404.json().error.code).toBe('NOT_FOUND');
  });
});
