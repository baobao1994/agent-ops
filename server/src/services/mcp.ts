import fs from 'node:fs';
import path from 'node:path';
import type { AgentOpsPaths } from '../config/paths.js';
import type {
  McpDiagnostic,
  McpOverviewResponse,
  McpServerInstance,
  McpToolId,
} from '../types/contracts.js';
import { MCP_TOOL_IDS } from '../types/contracts.js';
import { sanitizeArgList, sanitizeUrl } from '../utils/security.js';
import { parseToml } from '../utils/toml-lite.js';
import { parseYamlLite } from '../utils/yaml-lite.js';

const SCRIPT_EXT_RE = /\.(?:js|mjs|cjs|ts|py|sh)$/i;
const NUMERIC_KEY_RE = /^\d+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeReadJson(filePath: string): { exists: boolean; data: unknown } {
  if (!fs.existsSync(filePath)) {
    return { exists: false, data: null };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return { exists: true, data: JSON.parse(raw) };
  } catch {
    return { exists: true, data: null };
  }
}

function extractSortedKeys(raw: unknown): string[] {
  if (!isPlainObject(raw)) return [];
  return Object.keys(raw).sort();
}

function isInvalidKey(key: string): boolean {
  const trimmed = key.trim();
  return trimmed === '' || NUMERIC_KEY_RE.test(trimmed);
}

function normalizeUrlForCompare(url: string | null): string | null {
  if (!url) return null;
  return url.trim().replace(/\/+$/, '');
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function commandExists(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (trimmed.includes('/')) {
    return fs.existsSync(trimmed) && isExecutableFile(trimmed);
  }
  const pathEnv = process.env.PATH ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, trimmed);
    if (isExecutableFile(candidate)) {
      return true;
    }
  }
  return false;
}

function inferTransport(
  raw: Record<string, unknown>,
  command: string | null,
  url: string | null,
): McpServerInstance['transport'] {
  const rawType = typeof raw.type === 'string' ? raw.type.toLowerCase().trim() : '';
  if (rawType === 'remote') return 'remote';
  if (rawType === 'sse') return 'sse';
  if (rawType === 'http' || rawType === 'streamable-http' || rawType === 'streamablehttp') return 'http';
  if (rawType === 'stdio' || rawType === 'local') return 'stdio';
  if (command) return 'stdio';
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.pathname.toLowerCase().includes('/sse')) return 'sse';
    } catch {
      if (url.toLowerCase().includes('/sse')) return 'sse';
    }
    return 'http';
  }
  return 'unknown';
}

function parseGenericServer(
  tool: McpToolId,
  configPath: string,
  raw: unknown,
  scope: 'global' | 'project',
  projectPath?: string,
): McpServerInstance {
  const obj = isPlainObject(raw) ? raw : {};

  let command: string | null = null;
  let args: string[] = [];

  if (Array.isArray(obj.command)) {
    const parts = obj.command.map((v) => String(v));
    command = parts[0]?.trim() ? parts[0].trim() : null;
    args = sanitizeArgList(parts.slice(1));
  } else {
    if (typeof obj.command === 'string' && obj.command.trim()) {
      command = obj.command.trim();
    }
    if (Array.isArray(obj.args)) {
      args = sanitizeArgList(obj.args.map((v) => String(v)));
    }
  }

  const rawUrl =
    typeof obj.url === 'string'
      ? obj.url
      : typeof obj.serverUrl === 'string'
        ? obj.serverUrl
        : null;
  const url = rawUrl && rawUrl.trim() ? sanitizeUrl(rawUrl) : null;

  const envKeys = Array.from(
    new Set([
      ...extractSortedKeys(obj.env),
      ...extractSortedKeys(obj.environment),
    ]),
  ).sort();
  const headerKeys = extractSortedKeys(obj.headers);

  let disabled = false;
  if (obj.disabled === true) {
    disabled = true;
  } else if (obj.enabled === false) {
    disabled = true;
  }

  const transport = inferTransport(obj, command, url);

  const instance: McpServerInstance = {
    tool,
    configPath,
    scope,
    transport,
    command,
    args,
    url,
    envKeys,
    headerKeys,
    disabled,
  };
  if (projectPath) {
    instance.projectPath = projectPath;
  }
  return instance;
}

interface ParsedEntry {
  name: string;
  instance: McpServerInstance;
}

export class McpService {
  constructor(private readonly paths: AgentOpsPaths) {}

  private parseClaude(configPath: string): { exists: boolean; entries: ParsedEntry[] } {
    const { exists, data } = safeReadJson(configPath);
    if (!exists || !isPlainObject(data)) {
      return { exists, entries: [] };
    }
    const entries: ParsedEntry[] = [];

    if (isPlainObject(data.mcpServers)) {
      for (const [name, raw] of Object.entries(data.mcpServers)) {
        entries.push({
          name,
          instance: parseGenericServer('claude', configPath, raw, 'global'),
        });
      }
    }

    if (isPlainObject(data.projects)) {
      for (const [projPath, projRaw] of Object.entries(data.projects)) {
        if (!isPlainObject(projRaw) || !isPlainObject(projRaw.mcpServers)) continue;
        for (const [name, raw] of Object.entries(projRaw.mcpServers)) {
          entries.push({
            name,
            instance: parseGenericServer('claude', configPath, raw, 'project', projPath),
          });
        }
      }
    }

    return { exists, entries };
  }

  private parseGemini(configPath: string): { exists: boolean; entries: ParsedEntry[] } {
    const { exists, data } = safeReadJson(configPath);
    if (!exists || !isPlainObject(data)) {
      return { exists, entries: [] };
    }
    const entries: ParsedEntry[] = [];
    if (isPlainObject(data.mcpServers)) {
      for (const [name, raw] of Object.entries(data.mcpServers)) {
        entries.push({
          name,
          instance: parseGenericServer('gemini', configPath, raw, 'global'),
        });
      }
    }
    return { exists, entries };
  }

  private parseOpencode(configPath: string): { exists: boolean; entries: ParsedEntry[] } {
    const { exists, data } = safeReadJson(configPath);
    if (!exists || !isPlainObject(data)) {
      return { exists, entries: [] };
    }
    const entries: ParsedEntry[] = [];
    if (isPlainObject(data.mcp)) {
      for (const [name, raw] of Object.entries(data.mcp)) {
        entries.push({
          name,
          instance: parseGenericServer('opencode', configPath, raw, 'global'),
        });
      }
    }
    return { exists, entries };
  }

  private parsePaseo(configPath: string): { exists: boolean; entries: ParsedEntry[] } {
    const { exists, data } = safeReadJson(configPath);
    if (!exists || !isPlainObject(data)) {
      return { exists, entries: [] };
    }
    const entries: ParsedEntry[] = [];
    const daemon = isPlainObject(data.daemon) ? data.daemon : null;
    if (!daemon) {
      return { exists, entries };
    }

    const mcpServer = isPlainObject(daemon.mcpServer) ? daemon.mcpServer : null;
    const mcp = isPlainObject(daemon.mcp) ? daemon.mcp : null;

    if (mcpServer || mcp) {
      const enabled = typeof mcpServer?.enabled === 'boolean' ? mcpServer.enabled : true;
      entries.push({
        name: 'paseo-builtin-mcp',
        instance: {
          tool: 'paseo',
          configPath,
          scope: 'global',
          transport: 'builtin',
          command: null,
          args: [],
          url: null,
          envKeys: [],
          headerKeys: [],
          disabled: !enabled,
        },
      });
    }

    if (mcp && isPlainObject(mcp.servers)) {
      for (const [name, raw] of Object.entries(mcp.servers)) {
        entries.push({
          name,
          instance: parseGenericServer('paseo', configPath, raw, 'global'),
        });
      }
    }

    return { exists, entries };
  }

  /**
   * 通用 `{ mcpServers: { ... } }` JSON 结构（Cursor / Trae / WorkBuddy / 豆包插件 mcp.json）。
   * 纯读取，不做任何写入。
   */
  private parseStandardMcpServers(
    tool: McpToolId,
    configPath: string,
  ): { exists: boolean; entries: ParsedEntry[] } {
    const { exists, data } = safeReadJson(configPath);
    if (!exists || !isPlainObject(data)) {
      return { exists, entries: [] };
    }
    const entries: ParsedEntry[] = [];
    if (isPlainObject(data.mcpServers)) {
      for (const [name, raw] of Object.entries(data.mcpServers)) {
        entries.push({
          name,
          instance: parseGenericServer(tool, configPath, raw, 'global'),
        });
      }
    }
    return { exists, entries };
  }

  /**
   * Codex `~/.codex/config.toml` 里的 `[mcp_servers.<name>]` 表。
   * 支持 command / args / env（内联表或子表）/ url / enabled。
   */
  private parseCodexToml(configPath: string): { exists: boolean; entries: ParsedEntry[] } {
    if (!fs.existsSync(configPath)) {
      return { exists: false, entries: [] };
    }
    let doc: Record<string, unknown>;
    try {
      doc = parseToml(fs.readFileSync(configPath, 'utf8'));
    } catch {
      return { exists: true, entries: [] };
    }
    const mcpServers = isPlainObject(doc.mcp_servers) ? doc.mcp_servers : null;
    if (!mcpServers) {
      return { exists: true, entries: [] };
    }
    const entries: ParsedEntry[] = [];
    for (const [name, rawCfg] of Object.entries(mcpServers)) {
      if (!isPlainObject(rawCfg)) continue;
      const cfg = rawCfg;
      const raw: Record<string, unknown> = {
        command: cfg.command,
        args: Array.isArray(cfg.args) ? cfg.args.map((v) => String(v)) : undefined,
        url: typeof cfg.url === 'string' ? cfg.url : undefined,
        env: isPlainObject(cfg.env) ? cfg.env : undefined,
        headers: isPlainObject(cfg.http_headers)
          ? cfg.http_headers
          : isPlainObject(cfg.headers)
            ? cfg.headers
            : undefined,
        disabled: cfg.enabled === false || cfg.disabled === true,
      };
      entries.push({
        name,
        instance: parseGenericServer('codex', configPath, raw, 'global'),
      });
    }
    return { exists: true, entries };
  }

  /**
   * DSH `~/.dsh/profiles/<profile>/cordis.patch.yml` 中的 MCP server 条目：
   * cordis 插件 `@deepseek-ai/dsh-mcp-client`，服务名取 `config.serverName`。
   * 注释掉的条目（如按需开启的 mcp-concat）会被 YAML 解析自然忽略。
   */
  private parseDshCordis(configPath: string): { exists: boolean; entries: ParsedEntry[] } {
    if (!fs.existsSync(configPath)) {
      return { exists: false, entries: [] };
    }
    let doc: unknown;
    try {
      doc = parseYamlLite(fs.readFileSync(configPath, 'utf8'));
    } catch {
      return { exists: true, entries: [] };
    }

    const found: Array<Record<string, unknown>> = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (!isPlainObject(node)) return;
      if (typeof node.name === 'string' && node.name.includes('dsh-mcp-client')) {
        found.push(node);
      }
      for (const value of Object.values(node)) visit(value);
    };
    visit(doc);

    const entries: ParsedEntry[] = [];
    const seenNames = new Set<string>();
    for (const item of found) {
      const cfg = isPlainObject(item.config) ? item.config : {};
      const serverName =
        typeof cfg.serverName === 'string' && cfg.serverName.trim()
          ? cfg.serverName.trim()
          : typeof item.id === 'string' && item.id.trim()
            ? item.id.trim()
            : 'dsh-mcp';
      if (seenNames.has(serverName)) continue;
      seenNames.add(serverName);
      const raw: Record<string, unknown> = {
        type: typeof cfg.transport === 'string' ? cfg.transport : undefined,
        command: cfg.command,
        args: Array.isArray(cfg.args) ? cfg.args.map((v) => String(v)) : undefined,
        url: typeof cfg.url === 'string' ? cfg.url : undefined,
        env: isPlainObject(cfg.env) ? cfg.env : undefined,
        headers: isPlainObject(cfg.headers) ? cfg.headers : undefined,
        disabled: cfg.disabled === true || item.disabled === true,
      };
      entries.push({
        name: serverName,
        instance: parseGenericServer('dsh', configPath, raw, 'global'),
      });
    }
    return { exists: true, entries };
  }

  private parseConfigFile(tool: McpToolId, filePath: string): { exists: boolean; entries: ParsedEntry[] } {
    switch (tool) {
      case 'claude':
        return this.parseClaude(filePath);
      case 'gemini':
        return this.parseGemini(filePath);
      case 'opencode':
        return this.parseOpencode(filePath);
      case 'paseo':
        return this.parsePaseo(filePath);
      case 'dsh':
        return this.parseDshCordis(filePath);
      case 'codex':
        return this.parseCodexToml(filePath);
      case 'cursor':
      case 'trae':
      case 'workbuddy':
      case 'doubao':
        return this.parseStandardMcpServers(tool, filePath);
    }
  }

  private parseTool(
    tool: McpToolId,
  ): { configFiles: McpOverviewResponse['configFiles']; entries: ParsedEntry[] } {
    const source = this.paths.mcpConfig[tool];
    if (source.files.length === 0) {
      return {
        configFiles: [{ tool, path: source.fallbackPath, exists: false, serverCount: 0 }],
        entries: [],
      };
    }
    const configFiles: McpOverviewResponse['configFiles'] = [];
    const entries: ParsedEntry[] = [];
    for (const fileRef of source.files) {
      const parsed = this.parseConfigFile(tool, fileRef.path);
      configFiles.push({
        tool,
        path: fileRef.path,
        exists: parsed.exists,
        serverCount: new Set(parsed.entries.map((e) => e.name)).size,
      });
      entries.push(...parsed.entries);
    }
    return { configFiles, entries };
  }

  getOverview(): McpOverviewResponse {
    const parsedByTool = {} as Record<
      McpToolId,
      { entries: ParsedEntry[] }
    >;
    const configFiles: McpOverviewResponse['configFiles'] = [];

    for (const tool of MCP_TOOL_IDS) {
      const result = this.parseTool(tool);
      parsedByTool[tool] = { entries: result.entries };
      configFiles.push(...result.configFiles);
    }

    const serverMap = new Map<string, Record<McpToolId, McpServerInstance | null>>();
    const allEntriesByName = new Map<string, ParsedEntry[]>();

    for (const tool of MCP_TOOL_IDS) {
      for (const entry of parsedByTool[tool].entries) {
        let record = serverMap.get(entry.name);
        if (!record) {
          record = Object.fromEntries(MCP_TOOL_IDS.map((t) => [t, null])) as Record<
            McpToolId,
            McpServerInstance | null
          >;
          serverMap.set(entry.name, record);
        }
        // Prefer enabled over disabled; on tie prefer global scope over project scope
        const prev = record[tool];
        const preferNew =
          !prev ||
          (prev.disabled && !entry.instance.disabled) ||
          (prev.disabled === entry.instance.disabled &&
            prev.scope === 'project' &&
            entry.instance.scope === 'global');
        if (preferNew) {
          record[tool] = entry.instance;
        }

        const list = allEntriesByName.get(entry.name);
        if (list) {
          list.push(entry);
        } else {
          allEntriesByName.set(entry.name, [entry]);
        }
      }
    }

    const diagnostics: McpDiagnostic[] = [];
    let diagSeq = 0;
    const pushDiag = (diag: Omit<McpDiagnostic, 'id'>): void => {
      diagSeq++;
      diagnostics.push({ id: `mcp_diag_${diagSeq}`, ...diag });
    };

    const alertServerNames = new Set<string>();
    const addAlertIfNeeded = (severity: McpDiagnostic['severity'], serverName: string): void => {
      if (severity === 'error' || severity === 'warn') {
        alertServerNames.add(serverName);
      }
    };

    for (const [serverName, entries] of allEntriesByName.entries()) {
      const seenInvalidName = new Set<McpToolId>();

      for (const { instance } of entries) {
        // 1. INVALID_KEY
        if (isInvalidKey(serverName) && !seenInvalidName.has(instance.tool)) {
          seenInvalidName.add(instance.tool);
          pushDiag({
            severity: 'error',
            code: 'INVALID_KEY',
            tool: instance.tool,
            serverName,
            message: `Invalid MCP server key "${serverName}" in ${instance.tool} config (blank or numeric-only).`,
            suggestion: 'Rename the server entry to a descriptive non-numeric identifier or remove the malformed entry.',
          });
          addAlertIfNeeded('error', serverName);
        }

        const badHeaderKeys = instance.headerKeys.filter(isInvalidKey);
        if (badHeaderKeys.length > 0) {
          pushDiag({
            severity: 'error',
            code: 'INVALID_KEY',
            tool: instance.tool,
            serverName,
            message: `Server "${serverName}" in ${instance.tool} contains invalid header key(s): ${badHeaderKeys.map((k) => `"${k}"`).join(', ')}.`,
            suggestion: 'Replace blank or numeric-only header keys with valid HTTP header names.',
          });
          addAlertIfNeeded('error', serverName);
        }

        const badEnvKeys = instance.envKeys.filter(isInvalidKey);
        if (badEnvKeys.length > 0) {
          pushDiag({
            severity: 'error',
            code: 'INVALID_KEY',
            tool: instance.tool,
            serverName,
            message: `Server "${serverName}" in ${instance.tool} contains invalid env key(s): ${badEnvKeys.map((k) => `"${k}"`).join(', ')}.`,
            suggestion: 'Replace blank or numeric-only environment variable names with valid identifiers.',
          });
          addAlertIfNeeded('error', serverName);
        }

        // 2. EMPTY_CONFIG
        if (instance.transport !== 'builtin' && !instance.command && !instance.url) {
          pushDiag({
            severity: 'error',
            code: 'EMPTY_CONFIG',
            tool: instance.tool,
            serverName,
            message: `Server "${serverName}" in ${instance.tool} has neither command nor url configured.`,
            suggestion: 'Configure a stdio command or a remote URL, or remove the empty entry.',
          });
          addAlertIfNeeded('error', serverName);
        }

        // 3. MISSING_COMMAND
        if (instance.transport === 'stdio' && instance.command) {
          if (!commandExists(instance.command)) {
            pushDiag({
              severity: 'error',
              code: 'MISSING_COMMAND',
              tool: instance.tool,
              serverName,
              message: `Executable "${instance.command}" for "${serverName}" (${instance.tool}) was not found or is not executable.`,
              suggestion: 'Verify the binary path or install the missing executable on PATH.',
            });
            addAlertIfNeeded('error', serverName);
          }

          for (const arg of instance.args) {
            if (arg.startsWith('/') && SCRIPT_EXT_RE.test(arg) && !arg.includes('***')) {
              if (!fs.existsSync(arg)) {
                pushDiag({
                  severity: 'error',
                  code: 'MISSING_COMMAND',
                  tool: instance.tool,
                  serverName,
                  message: `Script argument "${arg}" for "${serverName}" (${instance.tool}) does not exist.`,
                  suggestion: 'Update the script path or restore the missing file.',
                });
                addAlertIfNeeded('error', serverName);
              }
            }
          }
        }

        // 4. DISABLED
        if (instance.disabled) {
          pushDiag({
            severity: 'info',
            code: 'DISABLED',
            tool: instance.tool,
            serverName,
            message: `Server "${serverName}" is disabled in ${instance.tool}.`,
            suggestion: 'Enable it in the tool config if you expect agents to call its tools.',
          });
        }
      }

      // 5. CROSS_TOOL_DRIFT
      const record = serverMap.get(serverName)!;
      const presentInstances = MCP_TOOL_IDS.map((t) => record[t]).filter(
        (v): v is McpServerInstance => v !== null,
      );
      if (presentInstances.length >= 2) {
        const signatures = new Set(
          presentInstances.map((inst) =>
            JSON.stringify({
              transport: inst.transport,
              url: normalizeUrlForCompare(inst.url),
              command: inst.command,
            }),
          ),
        );
        if (signatures.size > 1) {
          const summary = presentInstances
            .map((inst) => `${inst.tool}(${inst.transport}:${inst.url ?? inst.command ?? 'none'})`)
            .join(' vs ');
          pushDiag({
            severity: 'warn',
            code: 'CROSS_TOOL_DRIFT',
            tool: 'cross-tool',
            serverName,
            message: `Server "${serverName}" differs across tools: ${summary}.`,
            suggestion: 'Align transport, URL, and command across all tool configs.',
          });
          addAlertIfNeeded('warn', serverName);
        }
      }
    }

    const servers: McpOverviewResponse['servers'] = Array.from(serverMap.entries())
      .map(([name, instances]) => ({
        name,
        tools: MCP_TOOL_IDS.filter((t) => instances[t] !== null),
        instances,
        hasAlert: alertServerNames.has(name),
      }))
      .sort((a, b) => {
        if (a.hasAlert !== b.hasAlert) return a.hasAlert ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    const severityRank = (s: McpDiagnostic['severity']): number =>
      s === 'error' ? 0 : s === 'warn' ? 1 : 2;
    diagnostics.sort((a, b) => {
      const diff = severityRank(a.severity) - severityRank(b.severity);
      if (diff !== 0) return diff;
      return a.serverName.localeCompare(b.serverName);
    });

    return {
      scannedAt: Date.now(),
      configFiles,
      servers,
      diagnostics,
    };
  }
}
