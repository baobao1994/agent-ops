import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AgentOpsAppContext } from '../app.js';
import { buildHandoffPrompt, shellQuote } from '../services/resume.js';
import {
  computeTokenTotals,
  type SessionDetailResponse,
  type SessionResumeGuide,
} from '../types/contracts.js';
import { createTestFixture, type TestFixtureContext } from './fixtures.js';

describe('Session Resume Guide & Handoff Prompt', () => {
  let fixture: TestFixtureContext;
  let ctx: AgentOpsAppContext;

  beforeAll(async () => {
    fixture = createTestFixture();
    ctx = await buildApp({
      homeDir: fixture.fakeHome,
      dataDir: fixture.fakeDataDir,
      autoSyncOnStart: false,
    });
    const sync = ctx.indexer.triggerSync({ trigger: 'manual', full: true });
    await sync.promise;
  });

  afterAll(async () => {
    await ctx.close();
    fixture.cleanup();
  });

  it('escapes spaces, single quotes, and shell metacharacters with POSIX shellQuote', () => {
    expect(shellQuote('/Users/liuxi/my project/it\'s $HOME')).toBe(
      `'/Users/liuxi/my project/it'\\''s $HOME'`,
    );
    expect(shellQuote("sess-'abc'")).toBe(`'sess-'\\''abc'\\'''`);
  });

  it('generates exact resume commands across all 6 sources with bidirectional Paseo linkage', async () => {
    const expectedCwd = path.join(fixture.fakeHome, 'ai', 'demo-project');
    const qCwd = shellQuote(expectedCwd);

    // 1. antigravity (no linked Paseo agent -> includes agy --resume, paseo import, open -R)
    const agyRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`antigravity:${fixture.antigravityConvId}`)}`,
    });
    expect(agyRes.statusCode).toBe(200);
    const agyResume = agyRes.json<SessionDetailResponse>().resume;
    expect(agyResume.source).toBe('antigravity');
    expect(agyResume.cwdExists).toBe(true);
    expect(agyResume.sourceFileExists).toBe(true);
    expect(agyResume.paseoAgentId).toBeNull();
    expect(agyResume.commands[0]).toMatchObject({
      tool: 'antigravity',
      recommended: true,
      command: `cd ${qCwd} && agy --resume ${shellQuote(fixture.antigravityConvId)}`,
    });
    expect(agyResume.commands.some((c) => c.command === `paseo import ${shellQuote(fixture.antigravityConvId)}`)).toBe(true);
    expect(agyResume.commands.some((c) => c.tool === 'shell' && c.command.startsWith('open -R '))).toBe(true);

    // 2. dsh (reverse-linked to paseoParentId -> includes dsh tui --resume, paseo send, open -R)
    const dshRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`dsh:${fixture.dshRawId}`)}/resume`,
    });
    expect(dshRes.statusCode).toBe(200);
    const dshResume = dshRes.json<{ resume: SessionResumeGuide }>().resume;
    expect(dshResume.paseoAgentId).toBe(fixture.paseoParentId);
    expect(dshResume.paseoAgentTitle).toBe('Paseo 编排主会话');
    expect(dshResume.paseoAgentStatus).toBe('idle');
    expect(dshResume.commands[0]).toMatchObject({
      tool: 'dsh',
      recommended: true,
      command: `cd ${qCwd} && dsh tui --resume ${shellQuote(fixture.dshRawId)}`,
    });
    expect(
      dshResume.commands.some(
        (c) => c.tool === 'paseo' && c.command === `paseo send ${shellQuote(fixture.paseoParentId)} '继续上次的工作'`,
      ),
    ).toBe(true);
    expect(dshResume.commands.some((c) => c.tool === 'shell' && c.command.startsWith('open -R '))).toBe(true);

    // 3. opencode (includes opencode -s and opencode -s --fork)
    const ocRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`opencode:${fixture.opencodeParentId}`)}/resume`,
    });
    expect(ocRes.statusCode).toBe(200);
    const ocResume = ocRes.json<{ resume: SessionResumeGuide }>().resume;
    expect(ocResume.commands[0]).toMatchObject({
      tool: 'opencode',
      recommended: true,
      command: `cd ${qCwd} && opencode -s ${shellQuote(fixture.opencodeParentId)}`,
    });
    expect(
      ocResume.commands.some(
        (c) => c.command === `cd ${qCwd} && opencode -s ${shellQuote(fixture.opencodeParentId)} --fork`,
      ),
    ).toBe(true);

    // 4. paseo (includes paseo send / attach / logs AND linked native dsh tui --resume)
    const paseoRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`paseo:${fixture.paseoParentId}`)}/resume`,
    });
    expect(paseoRes.statusCode).toBe(200);
    const paseoResume = paseoRes.json<{ resume: SessionResumeGuide }>().resume;
    expect(paseoResume.paseoAgentId).toBe(fixture.paseoParentId);
    expect(paseoResume.paseoAgentStatus).toBe('idle');
    expect(paseoResume.commands[0]).toMatchObject({
      tool: 'paseo',
      recommended: true,
      command: `paseo send ${shellQuote(fixture.paseoParentId)} '继续上次的工作'`,
    });
    expect(paseoResume.commands.some((c) => c.command === `paseo attach ${shellQuote(fixture.paseoParentId)}`)).toBe(true);
    expect(paseoResume.commands.some((c) => c.command === `paseo logs ${shellQuote(fixture.paseoParentId)}`)).toBe(true);
    expect(
      paseoResume.commands.some(
        (c) => c.tool === 'dsh' && c.command === `cd ${qCwd} && dsh tui --resume ${shellQuote(fixture.dshRawId)}`,
      ),
    ).toBe(true);

    // 5. claude
    const claudeRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`claude:${fixture.claudeSessionId}`)}/resume`,
    });
    expect(claudeRes.statusCode).toBe(200);
    const claudeResume = claudeRes.json<{ resume: SessionResumeGuide }>().resume;
    expect(claudeResume.commands[0]).toMatchObject({
      tool: 'claude',
      recommended: true,
      command: `cd ${qCwd} && claude --resume ${shellQuote(fixture.claudeSessionId)}`,
    });

    // 6. codex
    const codexRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`codex:${fixture.codexSessionId}`)}/resume`,
    });
    expect(codexRes.statusCode).toBe(200);
    const codexResume = codexRes.json<{ resume: SessionResumeGuide }>().resume;
    expect(codexResume.commands[0]).toMatchObject({
      tool: 'codex',
      recommended: true,
      command: `cd ${qCwd} && codex resume ${shellQuote(fixture.codexSessionId)}`,
    });

    // 7. 404 for unknown session id
    const notFound = await ctx.app.inject({
      method: 'GET',
      url: '/api/sessions/dsh%3Adoes-not-exist/resume',
    });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');
  });

  it('adds missing-directory caveat and POSIX-quotes tricky cwd paths, plus supports Antigravity->Paseo reverse link', async () => {
    const trickyCwd = "/tmp/nonexistent dir/it's-missing";
    const agyId = `antigravity:${fixture.antigravityConvId}`;

    // Temporarily update project_path to a non-existent path with spaces & single quote
    // and insert a linked Paseo agent pointing to antigravityConvId
    const origRow = ctx.db
      .prepare('SELECT project_path FROM sessions WHERE id = ?')
      .get(agyId) as { project_path: string };

    ctx.db
      .prepare('UPDATE sessions SET project_path = ? WHERE id = ?')
      .run(trickyCwd, agyId);
    ctx.db
      .prepare(
        `INSERT INTO sessions (
          id, source, raw_id, title, preview, project_path, project_name,
          primary_model, primary_provider, started_at, updated_at, day_key,
          native_session_id, source_file, indexed_at
        ) VALUES (?, 'paseo', ?, ?, '', ?, 'missing', '', 'antigravity', ?, ?, '2026-12-26', ?, '', ?)`,
      )
      .run(
        'paseo:paseo-agy-link-1',
        'paseo-agy-link-1',
        'Paseo AGY 联动会话',
        trickyCwd,
        Date.now(),
        Date.now(),
        fixture.antigravityConvId,
        Date.now(),
      );

    try {
      const res = await ctx.app.inject({
        method: 'GET',
        url: `/api/sessions/${encodeURIComponent(agyId)}/resume`,
      });
      expect(res.statusCode).toBe(200);
      const resume = res.json<{ resume: SessionResumeGuide }>().resume;
      expect(resume.cwdExists).toBe(false);
      expect(resume.commands[0].command).toBe(
        `cd '/tmp/nonexistent dir/it'\\''s-missing' && agy --resume ${shellQuote(fixture.antigravityConvId)}`,
      );
      expect(resume.commands[0].caveat).toContain('原工作目录当前不存在');
      expect(resume.paseoAgentId).toBe('paseo-agy-link-1');
      expect(
        resume.commands.some((c) => c.command === `paseo send 'paseo-agy-link-1' '继续上次的工作'`),
      ).toBe(true);
      expect(
        resume.commands.some((c) => c.command === `paseo attach 'paseo-agy-link-1'`),
      ).toBe(true);
      // Should NOT include paseo import when already linked to Paseo
      expect(resume.commands.some((c) => c.command.startsWith('paseo import '))).toBe(false);
    } finally {
      ctx.db
        .prepare('UPDATE sessions SET project_path = ? WHERE id = ?')
        .run(origRow.project_path, agyId);
      ctx.db.prepare('DELETE FROM sessions WHERE id = ?').run('paseo:paseo-agy-link-1');
    }
  });

  it('builds complete, secret-sanitized handoffPrompt with bounded files and commands', () => {
    const prompt = buildHandoffPrompt({
      session: {
        id: 'dsh:s1',
        source: 'dsh',
        rawId: 's1',
        title: '鉴权网关排障 sk-supersecret1234567890abcd',
        preview: '',
        snippetHtml: null,
        projectPath: '/Users/liuxi/ai/demo',
        projectName: 'demo',
        primaryModel: 'deepseek-v4',
        primaryProvider: 'deepseek',
        startedAt: 1000,
        updatedAt: 2000,
        messageCount: 3,
        stepCount: 3,
        toolCallCount: 2,
        toolErrorCount: 0,
        hasThinking: false,
        hasToolError: false,
        tokens: computeTokenTotals({}),
        estimatedTokens: { input: 0, output: 0, total: 0 },
        parentSessionId: null,
        childCount: 0,
        nativeSessionId: null,
        linkedNativeSessionId: null,
        agentRole: null,
        starred: false,
        pinned: false,
      },
      steps: [
        {
          index: 0,
          kind: 'user',
          timestamp: 1000,
          text: '<USER_REQUEST>请修复 Bearer topsecret_token_999 的签名验证</USER_REQUEST><ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>',
        },
        {
          index: 1,
          kind: 'user',
          timestamp: 1500,
          text: '同时补上单测验证 ghp_abc12345678901234567',
        },
        {
          index: 2,
          kind: 'assistant',
          timestamp: 2000,
          text: '已完成核心修复，' + 'A'.repeat(700),
        },
      ],
      touchedFiles: Array.from({ length: 14 }, (_, i) => ({
        path: `/Users/liuxi/ai/demo/src/file-${i}.ts`,
        operations: ['read', 'edit'],
        count: 1,
        lastStepIndex: i,
      })),
      shellCommands: Array.from({ length: 12 }, (_, i) => ({
        command: `curl -H "Authorization: Bearer secret_${i}_abcdef" https://api.test/${i}`,
        exitCode: 0,
        isError: false,
        stepIndex: i,
        timestamp: 1000 + i,
      })),
    });

    expect(prompt).toContain('原会话标题');
    expect(prompt).toContain('dsh / s1');
    expect(prompt).toContain('/Users/liuxi/ai/demo');
    expect(prompt).toContain('初始诉求');
    expect(prompt).toContain('最近追问');
    expect(prompt).toContain('最后一次助手结论摘要');
    expect(prompt).toContain('关键触达文件清单');
    expect(prompt).toContain('关键 Shell 命令清单');
    expect(prompt.trim().endsWith('请基于以上上下文继续推进后续工作。')).toBe(true);

    // Secrets stripped
    expect(prompt).not.toContain('sk-supersecret1234567890abcd');
    expect(prompt).not.toContain('topsecret_token_999');
    expect(prompt).not.toContain('ghp_abc12345678901234567');
    expect(prompt).not.toContain('secret_0_abcdef');
    expect(prompt).not.toContain('<ADDITIONAL_METADATA>');

    // Capped at 10 files & 8 commands
    expect(prompt).toContain('file-9.ts');
    expect(prompt).not.toContain('file-10.ts');
    expect(prompt).toContain('https://api.test/7');
    expect(prompt).not.toContain('https://api.test/8');
  });
});
