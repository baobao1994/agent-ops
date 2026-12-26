import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpToolId, SkillRootId } from '../types/contracts.js';

const PROFILE_HOME_RE = /^(.*)\/\.paseo\/plugin-data\/antigravity-accounts\/profiles\/[^/]+\/home$/;

export function resolveRealHome(
  env: NodeJS.ProcessEnv = process.env,
  rawHome: string = os.homedir(),
): string {
  if (env.AGENT_OPS_HOME?.trim()) {
    return path.resolve(env.AGENT_OPS_HOME.trim());
  }
  const normalized = rawHome.replace(/\/+$/, '');
  const match = normalized.match(PROFILE_HOME_RE);
  return match ? match[1] : normalized;
}

export interface SkillRootDefinition {
  id: SkillRootId;
  label: string;
  path: string;
}

export type McpConfigFormat = 'json' | 'toml' | 'cordis';

export interface McpConfigFileRef {
  tool: McpToolId;
  format: McpConfigFormat;
  /** Existing config file path on disk (read-only). */
  path: string;
}

export interface McpConfigDiscovery {
  files: McpConfigFileRef[];
  /** Display path used when no config file exists. */
  fallbackPath: string;
}

export interface AgentOpsPaths {
  realHome: string;
  dataDir: string;
  dbPath: string;
  backupsDir: string;
  dshSessionsDir: string;
  geminiRoots: string[];
  antigravityBrainDirs: string[];
  antigravityMetadataFiles: string[];
  antigravityPluginRulesGlobs: string[];
  opencodeDbPath: string;
  paseoAgentsDir: string;
  paseoDbPath: string;
  claudeProjectsDir: string;
  codexSessionsDir: string;
  workbuddyProjectsDir: string;
  traeWorkspaceStorageDirs: string[];
  doubaoAgentSessionsDir: string;
  cursorProjectsDir: string;
  skillRoots: Record<SkillRootId, SkillRootDefinition>;
  skillRootList: SkillRootDefinition[];
  mcpConfig: Record<McpToolId, McpConfigDiscovery>;
}

export interface PathOverrides {
  homeDir?: string;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
}

function safeRealpath(targetPath: string): string | null {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function listProfileGeminiRoots(realHome: string): string[] {
  const profilesDir = path.join(realHome, '.paseo', 'plugin-data', 'antigravity-accounts', 'profiles');
  if (!fs.existsSync(profilesDir)) return [];
  const results: string[] = [];
  try {
    const entries = fs.readdirSync(profilesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(profilesDir, entry.name, 'home', '.gemini');
      if (fs.existsSync(candidate)) {
        results.push(candidate);
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return results.sort();
}

export function resolveAgentOpsPaths(overrides: PathOverrides = {}): AgentOpsPaths {
  const env = overrides.env ?? process.env;
  const realHome = overrides.homeDir
    ? path.resolve(overrides.homeDir)
    : resolveRealHome(env);

  const dataDir = overrides.dataDir
    ? path.resolve(overrides.dataDir)
    : env.AGENT_OPS_DATA_DIR?.trim()
      ? path.resolve(env.AGENT_OPS_DATA_DIR.trim())
      : path.join(realHome, '.agent-ops');

  const primaryGemini = path.join(realHome, '.gemini');
  const candidateGeminiRoots = [
    ...(fs.existsSync(primaryGemini) ? [primaryGemini] : []),
    ...listProfileGeminiRoots(realHome),
  ];

  // Deduplicate brain dirs by fs.realpathSync
  const seenBrainRealpaths = new Set<string>();
  const antigravityBrainDirs: string[] = [];
  for (const gRoot of candidateGeminiRoots) {
    const brainPath = path.join(gRoot, 'antigravity-cli', 'brain');
    if (!fs.existsSync(brainPath)) continue;
    const real = safeRealpath(brainPath) ?? brainPath;
    if (!seenBrainRealpaths.has(real)) {
      seenBrainRealpaths.add(real);
      antigravityBrainDirs.push(real);
    }
  }

  // Keep ALL independent conversation_metadata.json files (dedupe only by realpath)
  const seenMetaRealpaths = new Set<string>();
  const antigravityMetadataFiles: string[] = [];
  for (const gRoot of candidateGeminiRoots) {
    const metaPath = path.join(gRoot, 'antigravity-cli', 'cache', 'conversation_metadata.json');
    if (!fs.existsSync(metaPath)) continue;
    const real = safeRealpath(metaPath) ?? metaPath;
    if (!seenMetaRealpaths.has(real)) {
      seenMetaRealpaths.add(real);
      antigravityMetadataFiles.push(real);
    }
  }

  // Deduplicate gemini config/plugins dirs by realpath
  const seenPluginRoots = new Set<string>();
  const antigravityPluginRulesGlobs: string[] = [];
  for (const gRoot of candidateGeminiRoots) {
    const pluginsDir = path.join(gRoot, 'config', 'plugins');
    if (!fs.existsSync(pluginsDir)) continue;
    const real = safeRealpath(pluginsDir) ?? pluginsDir;
    if (!seenPluginRoots.has(real)) {
      seenPluginRoots.add(real);
      antigravityPluginRulesGlobs.push(real);
    }
  }

  const skillRoots: Record<SkillRootId, SkillRootDefinition> = {
    agents: {
      id: 'agents',
      label: 'Agents',
      path: path.join(realHome, '.agents', 'skills'),
    },
    gemini: {
      id: 'gemini',
      label: 'Gemini / Antigravity',
      path: path.join(realHome, '.gemini', 'config', 'skills'),
    },
    claude: {
      id: 'claude',
      label: 'Claude Code',
      path: path.join(realHome, '.claude', 'skills'),
    },
    opencode: {
      id: 'opencode',
      label: 'OpenCode',
      path: path.join(realHome, '.config', 'opencode', 'skills'),
    },
    dsh: {
      id: 'dsh',
      label: 'DSH',
      path: path.join(realHome, '.dsh', 'skills'),
    },
  };

  const skillRootList: SkillRootDefinition[] = [
    skillRoots.agents,
    skillRoots.gemini,
    skillRoots.claude,
    skillRoots.opencode,
    skillRoots.dsh,
  ];

  // ── MCP 配置发现（只读，覆盖 10 端工具）───────────────────────────────
  const appSupportDir = path.join(realHome, 'Library', 'Application Support');
  const pickExisting = (candidates: string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      if (fs.existsSync(candidate)) out.push(candidate);
    }
    return out;
  };

  // dsh：MCP server 以 cordis 插件条目（@deepseek-ai/dsh-mcp-client）写在
  // ~/.dsh/profiles/<profile>/cordis.patch.yml 里，多 profile 各自独立。
  const dshProfilesDir = path.join(realHome, '.dsh', 'profiles');
  const dshCordisFiles: string[] = [];
  if (fs.existsSync(dshProfilesDir)) {
    try {
      const profileNames = fs
        .readdirSync(dshProfilesDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
      for (const profileName of profileNames) {
        const patchFile = path.join(dshProfilesDir, profileName, 'cordis.patch.yml');
        if (fs.existsSync(patchFile)) dshCordisFiles.push(patchFile);
      }
    } catch {
      // ignore unreadable profiles directory
    }
  }

  // Trae（国内版 Trae CN 与国际版 Trae，以及通用 ~/.trae）
  const traeCandidates = [
    path.join(appSupportDir, 'Trae CN', 'User', 'mcp.json'),
    path.join(appSupportDir, 'Trae', 'User', 'mcp.json'),
    path.join(realHome, '.trae', 'User', 'mcp.json'),
  ];
  const traeFiles = pickExisting(traeCandidates);

  // 豆包：MCP 随插件工程走（插件根目录 mcp.json），没有全局集中配置文件。
  // 默认扫描豆包工作区下的插件工程（需同时存在 plugin.json + mcp.json），
  // 可用 AGENT_OPS_DOUBAO_PLUGIN_DIRS 显式指定工程目录或父目录。
  const doubaoWorkspaceDir = path.join(
    appSupportDir,
    'Doubao',
    'Default',
    '.doubao',
    'agent_mode',
    'workspace',
  );
  const doubaoRoots: string[] = [];
  const envDoubaoDirs = env.AGENT_OPS_DOUBAO_PLUGIN_DIRS?.trim();
  if (envDoubaoDirs) {
    for (const part of envDoubaoDirs.split(path.delimiter)) {
      const trimmed = part.trim();
      if (trimmed) doubaoRoots.push(path.resolve(trimmed));
    }
  }
  doubaoRoots.push(doubaoWorkspaceDir);
  const doubaoPluginFiles: string[] = [];
  const seenDoubao = new Set<string>();
  const addDoubaoProject = (dir: string): void => {
    const mcpFile = path.join(dir, 'mcp.json');
    if (!fs.existsSync(mcpFile) || !fs.existsSync(path.join(dir, 'plugin.json'))) return;
    if (seenDoubao.has(mcpFile)) return;
    seenDoubao.add(mcpFile);
    doubaoPluginFiles.push(mcpFile);
  };
  for (const root of doubaoRoots) {
    if (!fs.existsSync(root)) continue;
    addDoubaoProject(root);
    try {
      const entries = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        addDoubaoProject(path.join(root, entry.name));
      }
    } catch {
      // ignore unreadable directory
    }
  }

  const singleFileConfig = (
    tool: McpToolId,
    candidate: string,
    format: McpConfigFormat = 'json',
  ): McpConfigDiscovery => ({
    files: fs.existsSync(candidate) ? [{ tool, format, path: candidate }] : [],
    fallbackPath: candidate,
  });

  const mcpConfig: Record<McpToolId, McpConfigDiscovery> = {
    claude: singleFileConfig('claude', path.join(realHome, '.claude.json')),
    gemini: singleFileConfig(
      'gemini',
      path.join(realHome, '.gemini', 'config', 'mcp_config.json'),
    ),
    opencode: singleFileConfig(
      'opencode',
      path.join(realHome, '.config', 'opencode', 'opencode.json'),
    ),
    paseo: singleFileConfig('paseo', path.join(realHome, '.paseo', 'config.json')),
    dsh: {
      files: dshCordisFiles.map((p) => ({ tool: 'dsh' as const, format: 'cordis' as const, path: p })),
      fallbackPath: path.join(realHome, '.dsh', 'profiles', '*', 'cordis.patch.yml'),
    },
    codex: singleFileConfig('codex', path.join(realHome, '.codex', 'config.toml'), 'toml'),
    cursor: singleFileConfig('cursor', path.join(realHome, '.cursor', 'mcp.json')),
    trae: {
      files: traeFiles.map((p) => ({ tool: 'trae' as const, format: 'json' as const, path: p })),
      fallbackPath: traeCandidates[0]!,
    },
    workbuddy: singleFileConfig('workbuddy', path.join(realHome, '.workbuddy', 'mcp.json')),
    doubao: {
      files: doubaoPluginFiles.map((p) => ({
        tool: 'doubao' as const,
        format: 'json' as const,
        path: p,
      })),
      fallbackPath: path.join(doubaoWorkspaceDir, '*', 'mcp.json'),
    },
  };

  // ── 会话 / Token 数据源发现（只读，覆盖 workbuddy / trae / doubao / cursor）──
  const workbuddyProjectsDir = path.join(realHome, '.workbuddy', 'projects');
  const traeWorkspaceStorageDirs = pickExisting([
    path.join(appSupportDir, 'Trae CN', 'User', 'workspaceStorage'),
    path.join(appSupportDir, 'Trae', 'User', 'workspaceStorage'),
    path.join(realHome, '.trae', 'User', 'workspaceStorage'),
  ]);
  const doubaoAgentSessionsDir = path.join(doubaoWorkspaceDir, '.sessions');
  const cursorProjectsDir = path.join(realHome, '.cursor', 'projects');

  return {
    realHome,
    dataDir,
    dbPath: path.join(dataDir, 'agent-ops.db'),
    backupsDir: path.join(dataDir, 'backups'),
    dshSessionsDir: path.join(realHome, '.dsh', 'sessions'),
    geminiRoots: candidateGeminiRoots,
    antigravityBrainDirs,
    antigravityMetadataFiles,
    antigravityPluginRulesGlobs,
    opencodeDbPath: path.join(realHome, '.local', 'share', 'opencode', 'opencode.db'),
    paseoAgentsDir: path.join(realHome, '.paseo', 'agents'),
    paseoDbPath: path.join(realHome, '.paseo', 'paseo.db'),
    claudeProjectsDir: path.join(realHome, '.claude', 'projects'),
    codexSessionsDir: path.join(realHome, '.codex', 'sessions'),
    workbuddyProjectsDir,
    traeWorkspaceStorageDirs,
    doubaoAgentSessionsDir,
    cursorProjectsDir,
    skillRoots,
    skillRootList,
    mcpConfig,
  };
}
