import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AgentOpsAppContext } from '../app.js';
import { initSchema } from '../db/schema.js';
import type {
  CockpitOverviewResponse,
  SessionDetailResponse,
  SessionListResponse,
} from '../types/contracts.js';

function writeFileEnsure(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function writeTraeDb(dbPath: string, memento: unknown): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
  const stmt = db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)');
  stmt.run('memento/icube-ai-agent-storage', JSON.stringify(memento));
  db.close();
}

describe('WorkBuddy / Trae / 豆包 / Cursor 会话与 token 采集', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ops-sources-test-'));
  const fakeHome = path.join(rootDir, 'home');
  const fakeDataDir = path.join(rootDir, 'data');
  const now = Date.now();
  const recent = now - 3600_000;
  const older = now - 7200_000;
  const workbuddySessionId = '11111111-1111-4111-8111-111111111111';
  const traeSessionId = 'trae-sess-1';
  let ctx: AgentOpsAppContext;

  beforeAll(async () => {
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(fakeDataDir, { recursive: true });

    // ── WorkBuddy：1 个 jsonl，含 ai-title、用户消息包裹、reasoning、工具调用与 usage ──
    const wbProject = path.join(fakeHome, '.workbuddy', 'projects', 'Users-demo-wb');
    const wbFile = path.join(wbProject, `${workbuddySessionId}.jsonl`);
    const wbBase = {
      sessionId: workbuddySessionId,
      cwd: '/Users/demo/wb-project',
    };
    const wbLines = [
      JSON.stringify({
        type: 'session-meta',
        timestamp: String(older),
        ...wbBase,
      }),
      JSON.stringify({
        type: 'ai-title',
        timestamp: String(older + 10),
        aiTitle: '演示 WorkBuddy 会话',
        ...wbBase,
      }),
      JSON.stringify({
        type: 'message',
        role: 'user',
        timestamp: String(older + 20),
        content: [
          {
            type: 'input_text',
            text: '<system-reminder data-role="user-context">noise context</system-reminder><user_query>帮我排查缓存穿透</user_query>',
          },
        ],
        ...wbBase,
      }),
      JSON.stringify({
        type: 'reasoning',
        timestamp: String(older + 30),
        content: '[]',
        rawContent: [{ type: 'reasoning_text', text: '先看缓存层实现' }],
        ...wbBase,
      }),
      JSON.stringify({
        type: 'function_call',
        timestamp: String(older + 40),
        name: 'Bash',
        callId: 'call_1',
        arguments: JSON.stringify({ command: 'pnpm test' }),
        message: {
          usage: {
            input_tokens: 1000,
            output_tokens: 100,
            total_tokens: 1100,
            cache_read_input_tokens: 400,
          },
        },
        providerData: {
          model: 'deepseek-v4.1-flash',
          usage: {
            requests: 1,
            inputTokens: 1000,
            outputTokens: 100,
            totalTokens: 1100,
            inputTokensDetails: [{ cached_tokens: 400 }],
            outputTokensDetails: [{ reasoning_tokens: 20 }],
          },
        },
        ...wbBase,
      }),
      JSON.stringify({
        type: 'function_call_result',
        timestamp: String(older + 50),
        callId: 'call_1',
        name: 'Bash',
        status: 'completed',
        output: { type: 'text', text: "Command 'pnpm test' exited with code 0. stdout: all good" },
        ...wbBase,
      }),
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        timestamp: String(older + 60),
        content: [{ type: 'output_text', text: '缓存穿透排查完成。' }],
        message: {
          usage: {
            input_tokens: 500,
            output_tokens: 50,
            total_tokens: 550,
            cache_read_input_tokens: 100,
          },
        },
        providerData: {
          model: 'deepseek-v4.1-flash',
          usage: {
            inputTokens: 500,
            outputTokens: 50,
            totalTokens: 550,
            inputTokensDetails: [{ cached_tokens: 100 }],
          },
        },
        ...wbBase,
      }),
      // 中断重试场景：message.usage 全 0，真实用量只在 providerData.rawUsage
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        timestamp: String(older + 70),
        content: [{ type: 'output_text', text: '补充：重试后的结论。' }],
        message: {
          usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, cache_read_input_tokens: 0 },
        },
        providerData: {
          model: 'deepseek-v4.1-flash',
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            inputTokensDetails: [{ cached_tokens: 0 }],
            outputTokensDetails: [{ reasoning_tokens: 0 }],
          },
          rawUsage: {
            prompt_tokens: 1000,
            completion_tokens: 30,
            prompt_tokens_details: { cached_tokens: 400 },
            completion_tokens_details: { reasoning_tokens: 10 },
          },
        },
        ...wbBase,
      }),
    ];
    writeFileEnsure(wbFile, `${wbLines.join('\n')}\n`);

    // ── Trae：workspaceStorage/*/state.vscdb，含 1 个真实会话 + 1 个空占位 ──
    const traeWsDir = path.join(
      fakeHome,
      'Library',
      'Application Support',
      'Trae CN',
      'User',
      'workspaceStorage',
      'ws0001',
    );
    writeFileEnsure(
      path.join(traeWsDir, 'workspace.json'),
      JSON.stringify({ folder: 'file:///Users/demo/TraeProj' }),
    );
    const traeGuideline = JSON.stringify({
      planItems: [
        {
          toolCallId: 'trae-tc-1',
          toolName: 'view_files',
          thought: '查看项目配置',
          reasoningContent: '',
          params: JSON.stringify({ path: 'project.pbxproj' }),
          result: 'ok',
          status: 'running',
        },
      ],
    });
    writeTraeDb(path.join(traeWsDir, 'state.vscdb'), {
      currentSessionId: traeSessionId,
      list: [
        {
          type: 'builder',
          sessionId: traeSessionId,
          title: '修复 Trae 里的 Swift 配置',
          name: '修复 Trae 里的 Swift 配置',
          createdAt: older,
          updatedAt: older + 5000,
          messages: [
            {
              role: 'user',
              timestamp: older + 100,
              content: '修复 Swift 版本配置',
              parsedQuery: ['修复 Swift 版本配置'],
              modelInfo: { config_name: 'Doubao_1_6', display_model_name: 'Doubao-Seed-1.6' },
            },
            {
              role: 'assistant',
              agentMessageType: 'task',
              timestamp: older + 200,
              content: '',
              modelInfo: { config_name: 'Doubao_1_6', display_model_name: 'Doubao-Seed-1.6' },
              agentTaskContent: {
                proposal: '',
                proposalReasoningContent: '检查项目配置',
                guideline: traeGuideline,
              },
              tokenUsage: { input: 1000, output: 200 },
            },
          ],
        },
        // 无 tokenUsage（本地常见情况）：token 记 0，但按文本字符估算输入/输出
        {
          type: 'builder',
          sessionId: 'trae-sess-est',
          title: '没有官方用量的 Trae 会话',
          createdAt: older + 1000,
          updatedAt: older + 3000,
          messages: [
            {
              role: 'user',
              timestamp: older + 1100,
              content: '帮我把这个页面的按钮居中',
              modelInfo: { config_name: 'Doubao_1_6', display_model_name: 'Doubao-Seed-1.6' },
            },
            {
              role: 'assistant',
              timestamp: older + 1200,
              content: '已调整按钮样式与对齐方式。',
              modelInfo: { config_name: 'Doubao_1_6', display_model_name: 'Doubao-Seed-1.6' },
            },
          ],
        },
        { sessionId: 'trae-empty-placeholder', messages: [] },
      ],
    });

    // ── 豆包：1 个主 Agent + 1 个 Organizer 子 Agent ──
    const doubaoSessionDir = path.join(
      fakeHome,
      'Library',
      'Application Support',
      'Doubao',
      'Default',
      '.doubao',
      'agent_mode',
      'workspace',
      '.sessions',
      'db-sess-1',
    );
    const createdIso = new Date(older).toISOString();
    const mainDir = path.join(doubaoSessionDir, 'agents', 'm_abc', 'system');
    writeFileEnsure(
      path.join(mainDir, 'assignment.md'),
      `# Assignment\n- Agent ID: m_abc\n- Role: main\n- Assigned by: user\n- Created: ${createdIso}\n\n## [${createdIso}] 需求\n帮我做一个桌面时钟\n`,
    );
    writeFileEnsure(
      path.join(mainDir, 'trajectory.jsonl'),
      [
        JSON.stringify({ role: 'user', content: '帮我做一个桌面时钟' }),
        JSON.stringify({
          role: 'assistant',
          tool_calls: [
            { id: 'db-call-1', type: 'function', function: { name: 'Bash', arguments: { command: 'ls -la' } } },
          ],
        }),
        JSON.stringify({
          role: 'tool',
          tool_call_id: 'db-call-1',
          content: "Command 'ls -la' exited with code 0. stdout: ok",
        }),
        JSON.stringify({ role: 'assistant', content: '已经完成桌面时钟。' }),
      ].join('\n') + '\n',
    );
    const orgDir = path.join(doubaoSessionDir, 'agents', 'o_xyz', 'system');
    writeFileEnsure(
      path.join(orgDir, 'assignment.md'),
      `# Assignment\n- Agent ID: o_xyz\n- Role: organizer\n- Assigned by: m_abc\n- Created: ${createdIso}\n\n## [${createdIso}] 需求\n整理桌面时钟需求\n`,
    );
    writeFileEnsure(
      path.join(orgDir, 'trajectory.jsonl'),
      [
        JSON.stringify({ role: 'user', content: '整理桌面时钟需求' }),
        JSON.stringify({ role: 'assistant', content: '需求已整理。' }),
      ].join('\n') + '\n',
    );

    // ── Cursor：agent-transcripts JSONL（无 usage 时记 0，这里带 usage 验证口径）──
    const cursorFile = path.join(
      fakeHome,
      '.cursor',
      'projects',
      'demo',
      'agent-transcripts',
      'cur-sess-1.jsonl',
    );
    writeFileEnsure(
      cursorFile,
      [
        JSON.stringify({
          role: 'user',
          message: { content: [{ type: 'text', text: 'Cursor 里重构路由' }] },
        }),
        JSON.stringify({
          role: 'assistant',
          message: {
            model: 'claude-4.5-sonnet',
            content: [
              { type: 'thinking', thinking: '思考一下' },
              { type: 'text', text: '已完成重构' },
              {
                type: 'tool_use',
                id: 'tu1',
                name: 'edit_file',
                input: { path: '/Users/demo/app/router.ts' },
              },
            ],
            usage: { input_tokens: 200, output_tokens: 40, cache_read_input_tokens: 50 },
          },
        }),
        JSON.stringify({
          role: 'user',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok', is_error: false }],
          },
        }),
      ].join('\n') + '\n',
    );

    const fakeDist = path.join(rootDir, 'web-dist');
    fs.mkdirSync(fakeDist, { recursive: true });
    fs.writeFileSync(path.join(fakeDist, 'index.html'), '<!doctype html><html><body>SPA</body></html>');

    ctx = await buildApp({
      homeDir: fakeHome,
      dataDir: fakeDataDir,
      webDistDir: fakeDist,
      autoSyncOnStart: false,
    });
    const sync = ctx.indexer.triggerSync({ trigger: 'manual', full: true });
    await sync.promise;
  });

  afterAll(async () => {
    await ctx.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('索引 4 个新数据源的会话、子 Agent 与 token 统计', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/cockpit/overview?days=90' });
    expect(res.statusCode).toBe(200);
    const cockpit = res.json<CockpitOverviewResponse>();
    expect(cockpit.bySource.length).toBe(10);
    // 1 WorkBuddy + 2 Trae + 2 豆包（主+子）+ 1 Cursor = 6
    expect(cockpit.kpis.totalSessions).toBe(6);

    const bySource = new Map(cockpit.bySource.map((s) => [s.source, s]));
    const wb = bySource.get('workbuddy')!;
    expect(wb.sessions).toBe(1);
    // WorkBuddy: 两条 message.usage + 一条 rawUsage 回退
    // input=(1000-400)+(500-100)+(1000-400)=1600, cacheRead=400+100+400=900,
    // output=(100-20)+50+(30-10)=150, reasoning=20+0+10=30 → total 2680
    expect(wb.tokens.input).toBe(1600);
    expect(wb.tokens.cacheRead).toBe(900);
    expect(wb.tokens.output).toBe(150);
    expect(wb.tokens.reasoning).toBe(30);
    expect(wb.tokens.total).toBe(2680);
    expect(wb.estimatedTokens.total).toBe(0);

    const trae = bySource.get('trae')!;
    expect(trae.sessions).toBe(2);
    expect(trae.tokens.input).toBe(1000);
    expect(trae.tokens.output).toBe(200);
    expect(trae.tokens.total).toBe(1200);
    // 有真实 tokenUsage 的会话不产生估算；无 usage 的会话只有估算、不污染精确账本
    expect(trae.estimatedTokens.input).toBeGreaterThan(0);
    expect(trae.estimatedTokens.output).toBeGreaterThan(0);
    expect(trae.estimatedTokens.total).toBe(trae.estimatedTokens.input + trae.estimatedTokens.output);

    const doubao = bySource.get('doubao')!;
    expect(doubao.sessions).toBe(2);
    expect(doubao.tokens.total).toBe(0);
    expect(doubao.estimatedTokens.total).toBeGreaterThan(0);

    const cursor = bySource.get('cursor')!;
    expect(cursor.sessions).toBe(1);
    expect(cursor.tokens.total).toBe(290);
    expect(cursor.estimatedTokens.total).toBe(0);

    // 精确账本 KPI 不受估算值污染：2680(WorkBuddy) + 1200(Trae) + 290(Cursor)
    expect(cockpit.kpis.tokens.total).toBe(4170);
  });

  it('回放 WorkBuddy：清洗 system-reminder、还原工具调用与 thinking', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`workbuddy:${workbuddySessionId}`)}`,
    });
    expect(res.statusCode).toBe(200);
    const detail = res.json<SessionDetailResponse>();
    expect(detail.session.title).toBe('演示 WorkBuddy 会话');
    expect(detail.session.preview).toContain('帮我排查缓存穿透');
    expect(detail.session.preview).not.toContain('system-reminder');
    expect(detail.session.primaryModel).toBe('deepseek-v4.1-flash');
    expect(detail.session.tokens.total).toBe(2680);
    expect(detail.session.toolCallCount).toBe(1);
    expect(detail.session.hasThinking).toBe(true);
    expect(detail.steps.some((s) => s.kind === 'thinking' && s.thinking?.includes('先看缓存层'))).toBe(true);
    expect(detail.steps.some((s) => s.toolCalls?.some((tc) => tc.name === 'Bash' && tc.output?.includes('all good')))).toBe(true);
    expect(detail.shellCommands.some((c) => c.command === 'pnpm test' && c.exitCode === 0)).toBe(true);
  });

  it('回放 Trae / Cursor：工具计划、思考与触达文件', async () => {
    const traeRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent(`trae:${traeSessionId}`)}`,
    });
    expect(traeRes.statusCode).toBe(200);
    const traeDetail = traeRes.json<SessionDetailResponse>();
    expect(traeDetail.session.projectPath).toBe('/Users/demo/TraeProj');
    expect(traeDetail.session.primaryModel).toBe('Doubao-Seed-1.6');
    expect(traeDetail.session.toolCallCount).toBe(1);
    expect(traeDetail.session.hasThinking).toBe(true);
    expect(traeDetail.session.tokens.total).toBe(1200);
    expect(traeDetail.steps.some((s) => s.toolCalls?.some((tc) => tc.name === 'view_files'))).toBe(true);

    const cursorRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent('cursor:cur-sess-1')}`,
    });
    expect(cursorRes.statusCode).toBe(200);
    const cursorDetail = cursorRes.json<SessionDetailResponse>();
    expect(cursorDetail.session.title).toBe('Cursor 里重构路由');
    expect(cursorDetail.session.tokens.total).toBe(290);
    expect(cursorDetail.touchedFiles.some((f) => f.path.endsWith('router.ts'))).toBe(true);
    expect(cursorDetail.steps.some((s) => s.kind === 'assistant' && s.thinking?.includes('思考一下'))).toBe(true);
  });

  it('豆包主/子 Agent 建父子关系，且 token 记 0 不双算', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent('doubao:db-sess-1')}`,
    });
    expect(res.statusCode).toBe(200);
    const detail = res.json<SessionDetailResponse>();
    expect(detail.session.title).toBe('帮我做一个桌面时钟');
    expect(detail.session.tokens.total).toBe(0);
    expect(detail.session.estimatedTokens.total).toBeGreaterThan(0);
    expect(detail.session.estimatedTokens.input).toBeGreaterThan(0);
    expect(detail.session.estimatedTokens.output).toBeGreaterThan(0);
    expect(detail.session.messageCount).toBe(3);
    expect(detail.session.toolCallCount).toBe(1);
    expect(detail.subagentTree?.children.some((c) => c.rawId === 'db-sess-1:o_xyz')).toBe(true);
    expect(detail.steps.some((s) => s.kind === 'tool' && s.toolCalls?.some((tc) => tc.name === 'Bash'))).toBe(true);

    const childRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent('doubao:db-sess-1:o_xyz')}`,
    });
    expect(childRes.statusCode).toBe(200);
    expect(childRes.json<SessionDetailResponse>().session.agentRole).toBe('organizer');
    expect(childRes.json<SessionDetailResponse>().session.estimatedTokens.total).toBeGreaterThan(0);
  });

  it('无 tokenUsage 的 Trae 会话只有估算值，精确 token 保持 0', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent('trae:trae-sess-est')}`,
    });
    expect(res.statusCode).toBe(200);
    const detail = res.json<SessionDetailResponse>();
    expect(detail.session.tokens.total).toBe(0);
    expect(detail.session.estimatedTokens.input).toBeGreaterThan(0);
    expect(detail.session.estimatedTokens.output).toBeGreaterThan(0);
    expect(detail.session.estimatedTokens.total).toBe(
      detail.session.estimatedTokens.input + detail.session.estimatedTokens.output,
    );

    // 有真实 tokenUsage 的 Trae 会话不叠加估算
    const exactRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/sessions/${encodeURIComponent('trae:trae-sess-1')}`,
    });
    expect(exactRes.statusCode).toBe(200);
    expect(exactRes.json<SessionDetailResponse>().session.estimatedTokens.total).toBe(0);

    // 会话列表同样带 estimatedTokens 字段
    const listRes = await ctx.app.inject({ method: 'GET', url: '/api/sessions?source=trae&pageSize=20' });
    const list = listRes.json<SessionListResponse>();
    const estItem = list.items.find((i) => i.id === 'trae:trae-sess-est')!;
    expect(estItem.tokens.total).toBe(0);
    expect(estItem.estimatedTokens.total).toBeGreaterThan(0);
  });

  it('新数据源支持 FTS 检索与增量同步跳过', async () => {
    for (const [q, expectedId] of [
      ['缓存穿透', `workbuddy:${workbuddySessionId}`],
      ['Swift', `trae:${traeSessionId}`],
      ['桌面时钟', 'doubao:db-sess-1'],
      ['重构路由', 'cursor:cur-sess-1'],
    ] as const) {
      const res = await ctx.app.inject({
        method: 'GET',
        url: `/api/sessions?q=${encodeURIComponent(q)}`,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json<SessionListResponse>();
      expect(body.items.some((i) => i.id === expectedId), `query "${q}"`).toBe(true);
    }

    const resync = ctx.indexer.triggerSync({ trigger: 'manual', full: false });
    const status = await resync.promise;
    expect(status.totalSessions).toBe(6);
    expect(status.sources.workbuddy.skipped).toBe(1);
    expect(status.sources.trae.skipped).toBe(2);
    expect(status.sources.doubao.skipped).toBe(2);
    expect(status.sources.cursor.skipped).toBe(1);
  });
});

describe('schema v2 迁移：老库补估算列并回填 Trae/豆包', () => {
  it('为旧 sessions 表补 est_tokens 列，并清掉 trae/doubao 水位', () => {
    const db = new DatabaseSync(':memory:');
    initSchema(db);
    // 模拟 v1 老库：没有估算列
    db.exec('ALTER TABLE sessions DROP COLUMN est_tokens_input');
    db.exec('ALTER TABLE sessions DROP COLUMN est_tokens_output');
    const insertWm = db.prepare(
      'INSERT INTO source_watermarks (source, source_key, mtime_ms, size_bytes, watermark_seq, session_id, indexed_at) VALUES (?, ?, 1, 1, 0, NULL, 1)',
    );
    insertWm.run('trae', 'trae-key');
    insertWm.run('doubao', 'doubao-key');
    insertWm.run('workbuddy', 'wb-key');

    initSchema(db);

    const cols = (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('est_tokens_input');
    expect(cols).toContain('est_tokens_output');
    const remaining = (
      db.prepare('SELECT source FROM source_watermarks ORDER BY source').all() as Array<{ source: string }>
    ).map((r) => r.source);
    expect(remaining).toEqual(['workbuddy']);
    const version = db.prepare("SELECT value FROM meta_kv WHERE key = 'schema_version'").get() as
      | { value: string }
      | undefined;
    expect(version?.value).toBe('2');
    db.close();
  });
});