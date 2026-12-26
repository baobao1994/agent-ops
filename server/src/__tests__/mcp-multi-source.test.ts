import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAgentOpsPaths } from '../config/paths.js';
import { McpService } from '../services/mcp.js';

const SECRETS = {
  dshArgToken: 'SECRET_DSH_ARG_TOKEN_111',
  dshEnv: 'SECRET_DSH_ENV_VALUE_222',
  codexArgToken: 'SECRET_CODEX_ARG_TOKEN_333',
  codexEnv: 'SECRET_CODEX_ENV_VALUE_444',
  codexUrl: 'SECRET_CODEX_URL_TOKEN_555',
  doubaoHeader: 'SECRET_DOUBAO_HEADER_666',
  doubaoQuery: 'SECRET_DOUBAO_QUERY_777',
};

function writeFileEnsure(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

let tempRoot = '';

afterEach(() => {
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = '';
  }
});

describe('MCP multi-source parsing (dsh / codex / cursor / trae / workbuddy / doubao)', () => {
  it('parses all new sources read-only and keeps every secret value out of the response', () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ops-mcp-sources-'));
    const fakeHome = path.join(tempRoot, 'home');
    const fakeData = path.join(tempRoot, 'data');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(fakeData, { recursive: true });

    const appSupport = path.join(fakeHome, 'Library', 'Application Support');

    // dsh: desktop profile has a commented-out mcp entry (must be ignored),
    // diag profile has one active dsh-mcp-client entry.
    writeFileEnsure(
      path.join(fakeHome, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
      [
        '- id: web',
        '  config:',
        '    searchProvider: opencode',
        '',
        '# - insert:',
        "#     - id: mcp-concat",
        "#       name: '@deepseek-ai/dsh-mcp-client'",
        '#       config:',
        '#         serverName: concat',
        '#         transport: stdio',
        '#         command: /bin/echo',
        '#         args:',
        '#           - "commented-out"',
        '',
      ].join('\n'),
    );
    writeFileEnsure(
      path.join(fakeHome, '.dsh', 'profiles', 'diag', 'cordis.patch.yml'),
      [
        '- id: web',
        '  config:',
        '    searchProvider: parallel',
        '',
        '# Concat 视频编辑器：stdio MCP 服务器',
        '- insert:',
        '    - id: mcp-concat',
        "      name: '@deepseek-ai/dsh-mcp-client'",
        '      config:',
        '        serverName: concat',
        '        transport: stdio',
        '        command: ' + process.execPath,
        '        args:',
        '          - "--token"',
        `          - "${SECRETS.dshArgToken}"`,
        '        env:',
        `          CONCAT_TOKEN: "${SECRETS.dshEnv}"`,
        '        toolCallTimeoutMs: 1800000',
        '- id: dsh-image-gen',
        '  disabled: false',
        '',
      ].join('\n'),
    );

    // codex: ~/.codex/config.toml with stdio + remote(disabled) servers
    writeFileEnsure(
      path.join(fakeHome, '.codex', 'config.toml'),
      [
        'model = "gpt-5"',
        '',
        '[mcp_servers.codex-demo]',
        'command = "npx"',
        `args = ["-y", "@modelcontextprotocol/server-filesystem", "--token", "${SECRETS.codexArgToken}"]`,
        `env = { "CODEX_API_KEY" = "${SECRETS.codexEnv}" }`,
        '',
        '[mcp_servers.codex-http]',
        `url = "https://user:pass@codex.example.com/mcp?token=${SECRETS.codexUrl}"`,
        'enabled = false',
        '',
      ].join('\n'),
    );

    // cursor: ~/.cursor/mcp.json
    writeFileEnsure(
      path.join(fakeHome, '.cursor', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'cursor-fs': { command: 'node', args: ['server.js'] },
        },
      }),
    );

    // trae: ~/Library/Application Support/Trae CN/User/mcp.json
    writeFileEnsure(
      path.join(appSupport, 'Trae CN', 'User', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'trae-demo': { command: 'npx', args: ['trae-mcp'] },
        },
      }),
    );

    // workbuddy: ~/.workbuddy/mcp.json
    writeFileEnsure(
      path.join(fakeHome, '.workbuddy', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'mitm-mcp': { command: 'node', args: ['mitm.js'], disabled: true },
        },
      }),
    );

    // doubao: plugin project with plugin.json + mcp.json
    const doubaoPluginDir = path.join(
      appSupport,
      'Doubao',
      'Default',
      '.doubao',
      'agent_mode',
      'workspace',
      'my-plugin',
    );
    writeFileEnsure(
      path.join(doubaoPluginDir, 'plugin.json'),
      JSON.stringify({ name: 'my-plugin', description: 'demo plugin' }),
    );
    writeFileEnsure(
      path.join(doubaoPluginDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          shopping: {
            type: 'streamable-http',
            url: `https://mcp.example.com/shop?api_key=${SECRETS.doubaoQuery}`,
            headers: { Authorization: `Bearer ${SECRETS.doubaoHeader}` },
          },
        },
      }),
    );

    const paths = resolveAgentOpsPaths({ homeDir: fakeHome, dataDir: fakeData });
    const overview = new McpService(paths).getOverview();
    const raw = JSON.stringify(overview);

    // No secret value leaks
    for (const secret of Object.values(SECRETS)) {
      expect(raw).not.toContain(secret);
    }

    // Config file discovery: dsh lists both profile files, doubao finds the plugin project
    const dshFiles = overview.configFiles.filter((f) => f.tool === 'dsh');
    expect(dshFiles.length).toBe(2);
    expect(dshFiles.find((f) => f.path.endsWith(path.join('desktop', 'cordis.patch.yml')))?.serverCount).toBe(0);
    expect(dshFiles.find((f) => f.path.endsWith(path.join('diag', 'cordis.patch.yml')))?.serverCount).toBe(1);
    expect(overview.configFiles.find((f) => f.tool === 'codex')?.exists).toBe(true);
    expect(overview.configFiles.find((f) => f.tool === 'cursor')?.serverCount).toBe(1);
    expect(overview.configFiles.find((f) => f.tool === 'trae')?.serverCount).toBe(1);
    expect(overview.configFiles.find((f) => f.tool === 'workbuddy')?.serverCount).toBe(1);
    expect(overview.configFiles.find((f) => f.tool === 'doubao')?.serverCount).toBe(1);

    const byName = new Map(overview.servers.map((s) => [s.name, s]));

    // dsh entry: serverName from config.serverName, commented entry ignored
    const concat = byName.get('concat');
    expect(concat).toBeTruthy();
    expect(concat!.tools).toEqual(['dsh']);
    expect(concat!.instances.dsh?.transport).toBe('stdio');
    expect(concat!.instances.dsh?.command).toBe(process.execPath);
    expect(concat!.instances.dsh?.args[1]).toBe('***');
    expect(concat!.instances.dsh?.envKeys).toEqual(['CONCAT_TOKEN']);

    // codex entries
    const codexDemo = byName.get('codex-demo');
    expect(codexDemo?.tools).toEqual(['codex']);
    expect(codexDemo?.instances.codex?.transport).toBe('stdio');
    expect(codexDemo?.instances.codex?.command).toBe('npx');
    expect(codexDemo?.instances.codex?.envKeys).toEqual(['CODEX_API_KEY']);
    const codexHttp = byName.get('codex-http');
    expect(codexHttp?.instances.codex?.transport).toBe('http');
    expect(codexHttp?.instances.codex?.disabled).toBe(true);
    expect(codexHttp?.instances.codex?.url).toContain('***');

    // cursor / trae / workbuddy / doubao entries
    expect(byName.get('cursor-fs')?.tools).toEqual(['cursor']);
    expect(byName.get('trae-demo')?.tools).toEqual(['trae']);
    expect(byName.get('mitm-mcp')?.tools).toEqual(['workbuddy']);
    expect(byName.get('mitm-mcp')?.instances.workbuddy?.disabled).toBe(true);
    const shopping = byName.get('shopping');
    expect(shopping?.tools).toEqual(['doubao']);
    expect(shopping?.instances.doubao?.transport).toBe('http');
    expect(shopping?.instances.doubao?.headerKeys).toEqual(['Authorization']);
    expect(shopping?.instances.doubao?.url).toContain('***');
  });
});