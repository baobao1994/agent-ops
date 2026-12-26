import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

export interface TestFixtureContext {
  rootDir: string;
  fakeHome: string;
  fakeDataDir: string;
  dshRawId: string;
  antigravityConvId: string;
  opencodeParentId: string;
  opencodeChildId: string;
  paseoParentId: string;
  paseoChildId: string;
  claudeSessionId: string;
  codexSessionId: string;
  sentinels: {
    opencodeCredential: string;
    paseoCredential: string;
    paseoTimelineText: string;
    claudeApiKey: string;
    claudeArgToken: string;
    claudeUrlSecret: string;
    geminiBearer: string;
    opencodeEnvSecret: string;
  };
  cleanup: () => void;
}

function writeFileEnsure(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

export function createTestFixture(): TestFixtureContext {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ops-test-'));
  const fakeHome = path.join(rootDir, 'home');
  const fakeDataDir = path.join(rootDir, 'data');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(fakeDataDir, { recursive: true });

  const now = Date.now();
  const oneHourAgo = now - 3600_000;
  const twoHoursAgo = now - 7200_000;

  const dshRawId = 'dsh-sess-1001';
  const antigravityConvId = 'agy-conv-2001';
  const opencodeParentId = 'ses_oc_parent_3001';
  const opencodeChildId = 'ses_oc_child_3002';
  const paseoParentId = 'paseo-parent-4001';
  const paseoChildId = 'paseo-child-4002';
  const claudeSessionId = 'claude-sess-5001';
  const codexSessionId = 'codex-sess-6001';

  const sentinels = {
    opencodeCredential: 'SECRET_OPENCODE_CREDENTIAL_DO_NOT_READ',
    paseoCredential: 'SECRET_PASEO_CREDENTIAL_DO_NOT_READ',
    paseoTimelineText: 'SHOULD_NOT_SCAN_TIMELINE_TEXT_998877',
    claudeApiKey: 'sk-supersecret1234567890abcdef',
    claudeArgToken: 'arg-secret-token-value-999',
    claudeUrlSecret: 'url-leak-secret-888',
    geminiBearer: 'Bearer gemini_secret_bearer_token_777',
    opencodeEnvSecret: 'opencode-super-secret-env-666',
  };

  // 1. DSH multi-frame zstd session (3 concatenated frames)
  const dshProjectDir = path.join(fakeHome, 'ai', 'demo-project');
  fs.mkdirSync(dshProjectDir, { recursive: true });

  const frame1Lines = [
    JSON.stringify({
      type: 'session',
      version: 4,
      id: dshRawId,
      createdAt: twoHoursAgo,
      cwd: dshProjectDir,
    }),
    JSON.stringify({
      type: 'request/context',
      seq: 1,
      time: twoHoursAgo + 100,
      data: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    }),
    JSON.stringify({
      type: 'session/title',
      seq: 2,
      time: twoHoursAgo + 200,
      data: { title: '会话考古与缓存优化 Fastify' },
    }),
  ].join('\n') + '\n';

  const frame2Lines = [
    JSON.stringify({
      type: 'user/message',
      seq: 3,
      time: twoHoursAgo + 1000,
      data: {
        content: [
          {
            type: 'text',
            text: '请排查 withFileLock 并发锁和缓存命中率问题，包含 <script>alert(1)</script> 测试安全转义。',
          },
        ],
      },
    }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 4,
      time: twoHoursAgo + 2000,
      data: {
        turn: 1,
        step: 1,
        stream: Array.from({ length: 50 }, (_, i) => ({ delta: `chunk-${i}` })),
        usage: {
          inputTokens: 12000,
          cacheReadTokens: 8000,
          cacheWriteTokens: 500,
          outputTokens: 600,
        },
        message: {
          role: 'assistant',
          source: {
            kind: 'model',
            provider: 'deepseek-official',
            model: 'deepseek-v4-flash',
            replayState: { huge: 'should-be-dropped' },
          },
          content: [
            { type: 'reasoning', text: '先检查文件锁实现与缓存统计逻辑。' },
            { type: 'text', text: '我来查看锁实现并执行检查命令。' },
            {
              type: 'tool-call',
              id: 'call_dsh_bash_1',
              name: 'bash',
              arguments: JSON.stringify({ command: 'pnpm test --filter cache' }),
            },
            {
              type: 'tool-call',
              id: 'call_dsh_edit_2',
              name: 'edit_file',
              arguments: { path: path.join(dshProjectDir, 'src/lock.ts') },
            },
          ],
        },
      },
    }),
  ].join('\n') + '\n';

  const frame3Lines = [
    // Duplicate tool/call with same callId -> must be deduplicated
    JSON.stringify({
      type: 'tool/call',
      seq: 5,
      time: twoHoursAgo + 2100,
      data: {
        callId: 'call_dsh_bash_1',
        name: 'bash',
        arguments: JSON.stringify({ command: 'pnpm test --filter cache' }),
      },
    }),
    JSON.stringify({
      type: 'tool/result',
      seq: 6,
      time: twoHoursAgo + 2500,
      data: {
        message: {
          toolCallId: 'call_dsh_bash_1',
          isError: true,
          exitCode: 1,
          content: [{ type: 'text', text: 'FAIL cache.test.ts' }],
        },
      },
    }),
    JSON.stringify({
      type: 'tool/result',
      seq: 7,
      time: twoHoursAgo + 3000,
      data: {
        message: {
          toolCallId: 'call_dsh_edit_2',
          isError: false,
          content: [{ type: 'text', text: 'Updated src/lock.ts' }],
        },
      },
    }),
  ].join('\n') + '\n';

  const multiFrameZstd = Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(frame1Lines, 'utf8')),
    zlib.zstdCompressSync(Buffer.from(frame2Lines, 'utf8')),
    zlib.zstdCompressSync(Buffer.from(frame3Lines, 'utf8')),
  ]);

  const dshFile = path.join(
    fakeHome,
    '.dsh',
    'sessions',
    '--Users-demo-ai-demo-project--',
    dshRawId,
    'session.v4.jsonl.zstd',
  );
  writeFileEnsure(dshFile, multiFrameZstd);

  // 2. Antigravity primary + profile symlink brain + dual metadata merge
  const agyBrainDir = path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain');
  const agyConvLogsDir = path.join(agyBrainDir, antigravityConvId, '.system_generated', 'logs');
  const agyTranscriptLines = [
    JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: new Date(oneHourAgo).toISOString(),
      content: '帮我实现国密 SM3 签名网关校验并修复缓存穿透',
    }),
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: new Date(oneHourAgo + 1000).toISOString(),
      model: 'gemini-2.5-pro',
      input_tokens: 15000,
      cache_read_tokens: 12000,
      output_tokens: 800,
      thinking: '分析 SM3 签名头部和时间戳防重放机制。',
      content: '我先读取签名模块源码。',
      tool_calls: [
        { name: 'read_file', args: { Path: path.join(dshProjectDir, 'src/sm3.ts') } },
      ],
    }),
    JSON.stringify({
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: new Date(oneHourAgo + 2000).toISOString(),
      content: 'truncated preview...',
      truncated_fields: ['content'],
    }),
    JSON.stringify({
      step_index: 3,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'ERROR',
      exit_code: 2,
      created_at: new Date(oneHourAgo + 3000).toISOString(),
      content: 'exit status 2',
      error: 'signature mismatch',
    }),
    JSON.stringify({
      step_index: 4,
      source: 'SYSTEM',
      type: 'CHECKPOINT',
      status: 'DONE',
      created_at: new Date(oneHourAgo + 4000).toISOString(),
      input_tokens: 1000,
      cache_read_tokens: 500,
      output_tokens: 100,
    }),
  ].join('\n') + '\n';

  const agyFullLines = [
    JSON.stringify({
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: new Date(oneHourAgo + 2000).toISOString(),
      content: 'FULL_EXPANDED_SM3_CONTENT_FROM_TRANSCRIPT_FULL',
    }),
  ].join('\n') + '\n';

  writeFileEnsure(path.join(agyConvLogsDir, 'transcript.jsonl'), agyTranscriptLines);
  writeFileEnsure(path.join(agyConvLogsDir, 'transcript_full.jsonl'), agyFullLines);

  // Older metadata in primary ~/.gemini
  writeFileEnsure(
    path.join(fakeHome, '.gemini', 'antigravity-cli', 'cache', 'conversation_metadata.json'),
    JSON.stringify({
      conversations: {
        [antigravityConvId]: {
          summary: {
            ID: antigravityConvId,
            Title: '旧标题应该被覆盖',
            Preview: 'old preview',
            NumSteps: 2,
            UpdatedAt: new Date(oneHourAgo - 5000).toISOString(),
            WorkspaceURIs: [`file://${dshProjectDir}`],
          },
          is_internal: false,
          last_modified_time: new Date(oneHourAgo - 5000).toISOString(),
        },
      },
    }),
  );

  // Newer metadata in Paseo Antigravity profile + symlinked brain dir
  const profileGeminiDir = path.join(
    fakeHome,
    '.paseo',
    'plugin-data',
    'antigravity-accounts',
    'profiles',
    'profile-a',
    'home',
    '.gemini',
  );
  fs.mkdirSync(path.join(profileGeminiDir, 'antigravity-cli', 'cache'), { recursive: true });
  fs.symlinkSync(agyBrainDir, path.join(profileGeminiDir, 'antigravity-cli', 'brain'));
  writeFileEnsure(
    path.join(profileGeminiDir, 'antigravity-cli', 'cache', 'conversation_metadata.json'),
    JSON.stringify({
      conversations: {
        [antigravityConvId]: {
          summary: {
            ID: antigravityConvId,
            Title: '国密 SM3 网关与缓存穿透排查',
            Preview: 'profile newer preview',
            NumSteps: 5,
            UpdatedAt: new Date(oneHourAgo + 5000).toISOString(),
            WorkspaceURIs: [`file://${dshProjectDir}`],
          },
          is_internal: false,
          last_modified_time: new Date(oneHourAgo + 5000).toISOString(),
        },
      },
    }),
  );

  // 3. OpenCode SQLite DB (with whitelist tables + forbidden credential table)
  const opencodeDbPath = path.join(fakeHome, '.local', 'share', 'opencode', 'opencode.db');
  fs.mkdirSync(path.dirname(opencodeDbPath), { recursive: true });
  const ocDb = new DatabaseSync(opencodeDbPath);
  ocDb.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, name TEXT);
    CREATE TABLE session (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      parent_id TEXT,
      directory TEXT,
      title TEXT,
      model TEXT,
      cost REAL,
      tokens_input INTEGER,
      tokens_output INTEGER,
      tokens_reasoning INTEGER,
      tokens_cache_read INTEGER,
      tokens_cache_write INTEGER,
      time_created INTEGER,
      time_updated INTEGER
    );
    CREATE TABLE message (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      time_created INTEGER,
      time_updated INTEGER,
      data TEXT
    );
    CREATE TABLE part (
      id TEXT PRIMARY KEY,
      message_id TEXT,
      session_id TEXT,
      time_created INTEGER,
      time_updated INTEGER,
      data TEXT
    );
    CREATE TABLE credential (id TEXT PRIMARY KEY, secret TEXT);
    CREATE TABLE account (id TEXT PRIMARY KEY, token TEXT);
  `);
  ocDb.prepare('INSERT INTO credential (id, secret) VALUES (?, ?)').run(
    'cred-1',
    sentinels.opencodeCredential,
  );
  ocDb.prepare('INSERT INTO account (id, token) VALUES (?, ?)').run(
    'acc-1',
    sentinels.opencodeCredential,
  );
  ocDb.prepare('INSERT INTO project (id, worktree, name) VALUES (?, ?, ?)').run(
    'proj-1',
    dshProjectDir,
    'demo-project',
  );
  ocDb
    .prepare(
      `INSERT INTO session (id, project_id, parent_id, directory, title, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opencodeParentId,
      'proj-1',
      null,
      dshProjectDir,
      'OpenCode 根会话 Fastify 路由重构',
      0.12,
      5000,
      900,
      200,
      15000,
      300,
      oneHourAgo,
      oneHourAgo + 10_000,
    );
  ocDb
    .prepare(
      `INSERT INTO session (id, project_id, parent_id, directory, title, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opencodeChildId,
      'proj-1',
      opencodeParentId,
      dshProjectDir,
      'OpenCode 子代理单测',
      0.03,
      1000,
      300,
      0,
      2000,
      0,
      oneHourAgo + 3000,
      oneHourAgo + 8000,
    );
  ocDb
    .prepare('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)')
    .run(
      'msg_oc_1',
      opencodeParentId,
      oneHourAgo + 1000,
      oneHourAgo + 1000,
      JSON.stringify({ role: 'user' }),
    );
  ocDb
    .prepare('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)')
    .run(
      'msg_oc_2',
      opencodeParentId,
      oneHourAgo + 2000,
      oneHourAgo + 2500,
      JSON.stringify({
        role: 'assistant',
        providerID: 'anthropic',
        modelID: 'claude-sonnet-4',
        tokens: { input: 5000, output: 900, reasoning: 200, cache: { read: 15000, write: 300 } },
        cost: 0.12,
      }),
    );
  ocDb
    .prepare('INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      'part_1',
      'msg_oc_1',
      opencodeParentId,
      oneHourAgo + 1000,
      oneHourAgo + 1000,
      JSON.stringify({ type: 'text', text: '请重构 Fastify 路由并生成补丁' }),
    );
  ocDb
    .prepare('INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      'part_2',
      'msg_oc_2',
      opencodeParentId,
      oneHourAgo + 2100,
      oneHourAgo + 2100,
      JSON.stringify({ type: 'reasoning', text: '先检查路由插件注册顺序' }),
    );
  ocDb
    .prepare('INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      'part_3',
      'msg_oc_2',
      opencodeParentId,
      oneHourAgo + 2200,
      oneHourAgo + 2200,
      JSON.stringify({
        type: 'tool',
        tool: 'bash',
        callID: 'oc_call_1',
        state: {
          status: 'completed',
          input: { command: 'pnpm typecheck' },
          output: '0 errors',
          metadata: { exit: 0 },
        },
      }),
    );
  ocDb
    .prepare('INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      'part_4',
      'msg_oc_2',
      opencodeParentId,
      oneHourAgo + 2300,
      oneHourAgo + 2300,
      JSON.stringify({
        type: 'patch',
        files: [path.join(dshProjectDir, 'src/routes.ts')],
      }),
    );
  ocDb.close();

  // 4. Paseo agent JSONs + paseo.db (with forbidden tables + timeline_text trap)
  writeFileEnsure(
    path.join(fakeHome, '.paseo', 'agents', 'wks1', `${paseoParentId}.json`),
    JSON.stringify({
      id: paseoParentId,
      provider: 'deepseek-harness-native',
      cwd: dshProjectDir,
      title: 'Paseo 编排主会话',
      createdAt: new Date(twoHoursAgo).toISOString(),
      updatedAt: new Date(now - 60_000).toISOString(),
      lastActivityAt: new Date(now - 60_000).toISOString(),
      lastStatus: 'idle',
      runtimeInfo: { provider: 'deepseek-harness-native', model: 'deepseek-v4-flash' },
      persistence: {
        provider: 'deepseek-harness-native',
        sessionId: `plugin:${JSON.stringify({ data: { sessionId: dshRawId } })}`,
      },
      labels: { 'paseo-team-manager.role': 'commander', 'paseo-team-manager.preset': 'fullstack' },
    }),
  );
  writeFileEnsure(
    path.join(fakeHome, '.paseo', 'agents', 'wks1', `${paseoChildId}.json`),
    JSON.stringify({
      id: paseoChildId,
      provider: 'antigravity',
      cwd: dshProjectDir,
      title: 'Paseo 后端执行子代理',
      createdAt: new Date(oneHourAgo).toISOString(),
      updatedAt: new Date(now - 30_000).toISOString(),
      lastActivityAt: new Date(now - 30_000).toISOString(),
      lastStatus: 'idle',
      runtimeInfo: { provider: 'antigravity', model: 'gemini-2.5-pro' },
      labels: {
        'paseo.parent-agent-id': paseoParentId,
        'paseo-team-manager.role': 'backend',
        'paseo-team-manager.preset': 'fullstack',
      },
    }),
  );

  const paseoDbPath = path.join(fakeHome, '.paseo', 'paseo.db');
  const pDb = new DatabaseSync(paseoDbPath);
  pDb.exec(`
    CREATE TABLE timeline_scopes (
      id INTEGER PRIMARY KEY,
      agent_id TEXT NOT NULL,
      subagent_id TEXT,
      active_count INTEGER NOT NULL DEFAULT 0,
      active_max_seq_end INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE timeline_rows (
      scope_id INTEGER NOT NULL,
      seq_start INTEGER NOT NULL,
      seq_end INTEGER NOT NULL,
      retired_by INTEGER,
      item_type TEXT NOT NULL,
      row TEXT NOT NULL
    );
    CREATE TABLE agent_subscriptions (
      id TEXT PRIMARY KEY,
      subscriber_agent_id TEXT,
      target_agent_id TEXT
    );
    CREATE TABLE timeline_text (
      scope_id INTEGER,
      text TEXT
    );
    CREATE TABLE mcp_server_credentials (id TEXT PRIMARY KEY, secret TEXT);
  `);
  pDb.prepare('INSERT INTO mcp_server_credentials (id, secret) VALUES (?, ?)').run(
    'p-cred',
    sentinels.paseoCredential,
  );
  pDb.prepare('INSERT INTO timeline_text (scope_id, text) VALUES (?, ?)').run(
    1,
    sentinels.paseoTimelineText,
  );
  pDb
    .prepare(
      'INSERT INTO timeline_scopes (id, agent_id, subagent_id, active_count, active_max_seq_end) VALUES (?, ?, ?, ?, ?)',
    )
    .run(1, paseoParentId, null, 3, 3);
  pDb
    .prepare(
      'INSERT INTO timeline_rows (scope_id, seq_start, seq_end, retired_by, item_type, row) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      1,
      1,
      1,
      null,
      'user_message',
      JSON.stringify({
        timestamp: twoHoursAgo + 500,
        provider: 'deepseek-harness-native',
        item: { type: 'user_message', text: '启动后端子代理完成全量测试' },
      }),
    );
  pDb
    .prepare(
      'INSERT INTO timeline_rows (scope_id, seq_start, seq_end, retired_by, item_type, row) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      1,
      2,
      2,
      null,
      'tool_call',
      JSON.stringify({
        timestamp: twoHoursAgo + 1500,
        provider: 'deepseek-harness-native',
        item: {
          type: 'tool_call',
          callId: 'paseo_shell_1',
          name: 'shell',
          status: 'completed',
          detail: {
            type: 'shell',
            command: 'pnpm --dir server test',
            output: 'all passed',
            exitCode: 0,
          },
        },
      }),
    );
  pDb
    .prepare(
      'INSERT INTO timeline_rows (scope_id, seq_start, seq_end, retired_by, item_type, row) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      1,
      3,
      3,
      null,
      'assistant_message',
      JSON.stringify({
        timestamp: twoHoursAgo + 2500,
        provider: 'deepseek-harness-native',
        item: { type: 'assistant_message', text: '已派发后端子代理并确认验证通过。' },
      }),
    );
  pDb.close();

  // 5. Claude Code & Codex JSONL sessions
  const claudeLines = [
    JSON.stringify({
      type: 'user',
      sessionId: claudeSessionId,
      cwd: dshProjectDir,
      timestamp: new Date(oneHourAgo).toISOString(),
      message: { role: 'user', content: 'Claude 测试单字检索 锁' },
    }),
    JSON.stringify({
      type: 'assistant',
      sessionId: claudeSessionId,
      cwd: dshProjectDir,
      timestamp: new Date(oneHourAgo + 1500).toISOString(),
      message: {
        role: 'assistant',
        model: 'claude-3-7-sonnet',
        usage: {
          input_tokens: 2000,
          output_tokens: 400,
          cache_read_input_tokens: 1000,
          cache_creation_input_tokens: 200,
        },
        content: [
          { type: 'thinking', thinking: '检查锁实现' },
          { type: 'text', text: 'Claude 响应完成' },
        ],
      },
    }),
  ].join('\n') + '\n';
  writeFileEnsure(
    path.join(fakeHome, '.claude', 'projects', 'demo-project', `${claudeSessionId}.jsonl`),
    claudeLines,
  );

  const codexLines = [
    JSON.stringify({
      type: 'session_meta',
      timestamp: new Date(oneHourAgo).toISOString(),
      payload: { id: codexSessionId, cwd: dshProjectDir },
    }),
    JSON.stringify({
      type: 'response_item',
      timestamp: new Date(oneHourAgo + 500).toISOString(),
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Codex inspect build pipeline' }],
      },
    }),
    JSON.stringify({
      type: 'event_msg',
      timestamp: new Date(oneHourAgo + 1500).toISOString(),
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 1500,
            cached_input_tokens: 500,
            output_tokens: 300,
            reasoning_output_tokens: 100,
          },
        },
      },
    }),
  ].join('\n') + '\n';
  writeFileEnsure(
    path.join(fakeHome, '.codex', 'sessions', '2026', '12', `${codexSessionId}.jsonl`),
    codexLines,
  );

  // 6. 5-Root Skills Matrix covering all 6 cell states: synced, drifted, symlink, orphan, broken, missing
  const skillRoots = {
    agents: path.join(fakeHome, '.agents', 'skills'),
    gemini: path.join(fakeHome, '.gemini', 'config', 'skills'),
    claude: path.join(fakeHome, '.claude', 'skills'),
    opencode: path.join(fakeHome, '.config', 'opencode', 'skills'),
    dsh: path.join(fakeHome, '.dsh', 'skills'),
  };
  for (const dir of Object.values(skillRoots)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // alpha-skill: agents=synced, gemini=synced, claude=symlink, opencode=missing, dsh=broken
  const alphaSkillMd = `---\nname: alpha-skill\ndescription: Alpha canonical skill\n---\n\n# Alpha\n\nCanonical body line 1\nCanonical body line 2\n`;
  writeFileEnsure(path.join(skillRoots.agents, 'alpha-skill', 'SKILL.md'), alphaSkillMd);
  writeFileEnsure(path.join(skillRoots.agents, 'alpha-skill', 'notes.txt'), 'helper note\n');
  writeFileEnsure(path.join(skillRoots.gemini, 'alpha-skill', 'SKILL.md'), alphaSkillMd);
  writeFileEnsure(path.join(skillRoots.gemini, 'alpha-skill', 'notes.txt'), 'helper note\n');
  fs.symlinkSync(
    path.join(skillRoots.agents, 'alpha-skill'),
    path.join(skillRoots.claude, 'alpha-skill'),
  );
  fs.symlinkSync(
    path.join(fakeHome, 'does-not-exist', 'alpha-skill'),
    path.join(skillRoots.dsh, 'alpha-skill'),
  );

  // beta-drift: agents=synced, gemini=synced, claude=drifted
  const betaV1 = `---\nname: beta-drift\ndescription: Beta skill v1\n---\n\nLine A\nLine B\nLine C\n`;
  const betaV2 = `---\nname: beta-drift\ndescription: Beta skill v2\n---\n\nLine A\nLine B modified\nLine C\nLine D added\n`;
  writeFileEnsure(path.join(skillRoots.agents, 'beta-drift', 'SKILL.md'), betaV1);
  writeFileEnsure(path.join(skillRoots.gemini, 'beta-drift', 'SKILL.md'), betaV1);
  writeFileEnsure(path.join(skillRoots.claude, 'beta-drift', 'SKILL.md'), betaV2);

  // gamma-orphan: only in agents
  writeFileEnsure(
    path.join(skillRoots.agents, 'gamma-orphan', 'SKILL.md'),
    `---\nname: gamma-orphan\ndescription: Only exists in agents\n---\n\nOrphan content.\n`,
  );

  // 7. 4 MCP Configs with secrets & diagnostics
  writeFileEnsure(
    path.join(fakeHome, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        'demo-mcp': {
          command: process.execPath,
          args: ['--token', sentinels.claudeArgToken, `https://api.example.com/mcp?api_key=${sentinels.claudeUrlSecret}`],
          env: { API_KEY: sentinels.claudeApiKey, PUBLIC_FLAG: '1' },
        },
        'missing-bin-mcp': {
          command: '/nonexistent/path/to/mcp-binary-xyz',
          args: [],
        },
      },
    }),
  );

  writeFileEnsure(
    path.join(fakeHome, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        '0': {
          serverUrl: 'https://user:pass@mcp.example.com/sse?token=secret999',
          headers: { '0': sentinels.geminiBearer, Authorization: sentinels.geminiBearer },
          disabled: false,
        },
        'demo-mcp': {
          serverUrl: 'https://different-endpoint.example.com/mcp',
          headers: { 'X-Api-Key': sentinels.geminiBearer },
        },
        'empty-srv': {},
        'disabled-srv': {
          serverUrl: 'https://disabled.example.com/mcp',
          disabled: true,
        },
      },
    }),
  );

  writeFileEnsure(
    path.join(fakeHome, '.config', 'opencode', 'opencode.json'),
    JSON.stringify({
      mcp: {
        'demo-mcp': {
          type: 'remote',
          url: 'https://opencode-endpoint.example.com/mcp?secret=hide_me',
          environment: { OPENCODE_SECRET: sentinels.opencodeEnvSecret },
          enabled: true,
        },
      },
    }),
  );

  writeFileEnsure(
    path.join(fakeHome, '.paseo', 'config.json'),
    JSON.stringify({
      daemon: {
        mcp: { injectIntoAgents: true },
        mcpServer: { enabled: true },
      },
    }),
  );

  // 8. Rules files
  writeFileEnsure(
    path.join(fakeHome, 'AGENTS.md'),
    '# Global Rules\n请严格遵守工程规范与测试隔离。\nAlways run typecheck.\n',
  );
  writeFileEnsure(
    path.join(fakeHome, 'ai', 'AGENTS.md'),
    '# Workspace Rules\n工作区规则：所有临时文件放入项目目录。\nUse Fastify 5 and Node 22.\n',
  );
  writeFileEnsure(
    path.join(fakeHome, '.claude', 'CLAUDE.md'),
    '# Claude Rules\nKeep responses concise and grounded.\n',
  );
  writeFileEnsure(
    path.join(fakeHome, '.gemini', 'config', 'plugins', 'agy-fast', 'rules', 'AGENTS.md'),
    '# Plugin Rules\nBatch search and edits when possible.\n',
  );

  return {
    rootDir,
    fakeHome,
    fakeDataDir,
    dshRawId,
    antigravityConvId,
    opencodeParentId,
    opencodeChildId,
    paseoParentId,
    paseoChildId,
    claudeSessionId,
    codexSessionId,
    sentinels,
    cleanup: () => {
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}
