export type SourceTool =
  | 'antigravity'
  | 'dsh'
  | 'opencode'
  | 'paseo'
  | 'claude'
  | 'codex'
  | 'workbuddy'
  | 'trae'
  | 'doubao'
  | 'cursor';
export type SkillRootId = 'agents' | 'gemini' | 'claude' | 'opencode' | 'dsh';
export type SkillCellStatus = 'synced' | 'drifted' | 'symlink' | 'orphan' | 'broken' | 'missing';
export type McpToolId =
  | 'claude'
  | 'gemini'
  | 'opencode'
  | 'paseo'
  | 'dsh'
  | 'codex'
  | 'cursor'
  | 'trae'
  | 'workbuddy'
  | 'doubao';
export type RuleScope = 'global' | 'workspace' | 'tool' | 'plugin';

export const SOURCE_TOOLS: readonly SourceTool[] = [
  'antigravity',
  'dsh',
  'opencode',
  'paseo',
  'claude',
  'codex',
  'workbuddy',
  'trae',
  'doubao',
  'cursor',
] as const;

export const SKILL_ROOT_IDS: readonly SkillRootId[] = [
  'agents',
  'gemini',
  'claude',
  'opencode',
  'dsh',
] as const;

export const MCP_TOOL_IDS: readonly McpToolId[] = [
  'claude',
  'gemini',
  'opencode',
  'paseo',
  'dsh',
  'codex',
  'cursor',
  'trae',
  'workbuddy',
  'doubao',
] as const;

export type ApiErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'PATH_FORBIDDEN'
  | 'CONFLICT'
  | 'SYNC_IN_PROGRESS'
  | 'BACKUP_FAILED'
  | 'ROLLBACK_FAILED'
  | 'SOURCE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
}

// §4.2 Health & Index Sync
export interface SourceProgress {
  source: SourceTool;
  state: 'pending' | 'running' | 'done' | 'error' | 'skipped';
  total: number;
  processed: number;
  indexed: number;
  skipped: number;
  error?: string;
}

export interface IndexStatus {
  state: 'idle' | 'running' | 'error';
  jobId: string | null;
  trigger: 'startup' | 'manual' | null;
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  totalSessions: number;
  sources: Record<SourceTool, SourceProgress>;
  lastError: string | null;
}

export interface HealthResponse {
  status: 'ok';
  version: string;
  realHome: string;
  dataDir: string;
  detectedGeminiRoots: string[];
  uptimeSec: number;
  index: IndexStatus;
}

export interface IndexSyncRequest {
  full?: boolean;
  sources?: SourceTool[];
}

export interface IndexSyncResponse {
  jobId: string;
  status: IndexStatus;
}

// §4.3 Command Cockpit
export interface TokenTotals {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  total: number;
  cacheHitRate: number;
}

/**
 * 本地无官方 token 用量时的文本估算值（按 CJK/ASCII 字符数估算）。
 * 独立字段存储与展示，不混入 TokenTotals 精确账本。
 */
export interface EstimatedTokenTotals {
  input: number;
  output: number;
  total: number;
}

export interface HeatmapDay {
  date: string;
  sessions: number;
  tokens: number;
  cacheRead: number;
  messages: number;
}

export interface ModelRankItem {
  provider: string;
  model: string;
  sessions: number;
  calls: number;
  tokens: TokenTotals;
}

export interface ProjectRankItem {
  projectPath: string;
  projectName: string;
  sessions: number;
  messages: number;
  tokens: TokenTotals;
  lastActiveAt: number;
  sources: SourceTool[];
}

export interface ToolRankItem {
  toolName: string;
  calls: number;
  errors: number;
  errorRate: number;
  sessions: number;
}

export interface SourceSummaryItem {
  source: SourceTool;
  sessions: number;
  messages: number;
  tokens: TokenTotals;
  estimatedTokens: EstimatedTokenTotals;
  lastActiveAt: number | null;
}

export interface CockpitOverviewResponse {
  generatedAt: number;
  rangeDays: number;
  kpis: {
    totalSessions: number;
    totalMessages: number;
    totalSteps: number;
    totalToolCalls: number;
    totalToolErrors: number;
    tokens: TokenTotals;
    activeProjects: number;
    starredSessions: number;
    vaultCards: number;
  };
  bySource: SourceSummaryItem[];
  heatmap: HeatmapDay[];
  topModels: ModelRankItem[];
  topCacheModels: ModelRankItem[];
  topProjects: ProjectRankItem[];
  topTools: ToolRankItem[];
  assetHealth: {
    totalSkills: number;
    syncedSkills: number;
    driftedSkills: number;
    orphanSkills: number;
    brokenSymlinks: number;
    mcpServers: number;
    mcpAlerts: number;
    rulesCount: number;
    rulesTotalTokens: number;
  };
}

// §4.4 Session Archaeology
export interface SessionListItem {
  id: string;
  source: SourceTool;
  rawId: string;
  title: string;
  preview: string;
  snippetHtml: string | null;
  projectPath: string;
  projectName: string;
  primaryModel: string;
  primaryProvider: string;
  startedAt: number;
  updatedAt: number;
  messageCount: number;
  stepCount: number;
  toolCallCount: number;
  toolErrorCount: number;
  hasThinking: boolean;
  hasToolError: boolean;
  tokens: TokenTotals;
  estimatedTokens: EstimatedTokenTotals;
  parentSessionId: string | null;
  childCount: number;
  nativeSessionId: string | null;
  linkedNativeSessionId: string | null;
  agentRole: string | null;
  starred: boolean;
  pinned: boolean;
}

export interface SessionListResponse {
  items: SessionListItem[];
  total: number;
  page: number;
  pageSize: number;
  queryTimeMs: number;
}

export interface SessionFacetsResponse {
  sources: Array<{ source: SourceTool; count: number }>;
  models: Array<{ model: string; provider: string; count: number }>;
  projects: Array<{ projectPath: string; projectName: string; count: number }>;
}

export interface TimelineToolCall {
  callId: string;
  name: string;
  args: unknown;
  output?: string;
  status: 'running' | 'completed' | 'failed';
  exitCode?: number | null;
  error?: string | null;
}

export interface TimelineStep {
  index: number;
  kind: 'user' | 'assistant' | 'thinking' | 'tool' | 'system' | 'error';
  timestamp: number | null;
  model?: string;
  provider?: string;
  text?: string;
  thinking?: string;
  toolCalls?: TimelineToolCall[];
  usage?: {
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    reasoning: number;
  };
  truncated?: boolean;
}

export interface TouchedFile {
  path: string;
  operations: Array<'read' | 'write' | 'edit' | 'delete'>;
  count: number;
  lastStepIndex: number;
}

export interface ShellCommandRecord {
  command: string;
  exitCode: number | null;
  isError: boolean;
  stepIndex: number;
  timestamp: number | null;
}

export interface SubagentNode {
  sessionId: string;
  rawId: string;
  title: string;
  source: SourceTool;
  provider: string;
  model: string;
  role: string | null;
  status: string | null;
  updatedAt: number;
  isCurrent: boolean;
  children: SubagentNode[];
}

export interface ResumeCommandOption {
  id: string;
  label: string;
  tool: SourceTool | 'shell';
  command: string;
  description: string;
  recommended?: boolean;
  caveat?: string;
}

export interface SessionResumeGuide {
  sessionId: string;
  source: SourceTool;
  rawId: string;
  cwd: string;
  cwdExists: boolean;
  sourceFile: string;
  sourceFileExists: boolean;
  paseoAgentId: string | null;
  paseoAgentTitle: string | null;
  paseoAgentStatus: string | null;
  commands: ResumeCommandOption[];
  handoffPrompt: string;
}

export interface SessionDetailResponse {
  session: SessionListItem;
  steps: TimelineStep[];
  touchedFiles: TouchedFile[];
  shellCommands: ShellCommandRecord[];
  subagentTree: SubagentNode | null;
  linkedNativeSummary?: {
    sessionId: string;
    source: SourceTool;
    tokens: TokenTotals;
  } | null;
  resume: SessionResumeGuide;
  replayMeta: {
    loadedFrom: 'file' | 'paseo_db' | 'opencode_db';
    loadTimeMs: number;
    totalSteps: number;
    truncatedSteps: number;
  };
}

export interface SessionExportResponse {
  filename: string;
  format: 'markdown' | 'skill_draft';
  content: string;
  suggestedSkillName?: string;
}

// §4.5 5-Root Skill Matrix & Backups
export interface SkillRootInfo {
  id: SkillRootId;
  label: string;
  path: string;
  exists: boolean;
  totalSkills: number;
  brokenCount: number;
}

export interface SkillCell {
  root: SkillRootId;
  status: SkillCellStatus;
  exists: boolean;
  isSymlink: boolean;
  symlinkTarget: string | null;
  resolvedPath: string | null;
  contentHash: string | null;
  fullHash: string | null;
  matchesCanonical: boolean;
  fileCount: number;
  totalBytes: number;
  updatedAt: number | null;
}

export interface SkillMatrixRow {
  name: string;
  description: string;
  canonicalRoot: SkillRootId | null;
  canonicalHash: string | null;
  overallStatus: 'healthy' | 'drifted' | 'orphan' | 'broken';
  presentCount: number;
  cells: Record<SkillRootId, SkillCell>;
}

export interface SkillMatrixResponse {
  scannedAt: number;
  roots: SkillRootInfo[];
  summary: {
    totalSkills: number;
    healthy: number;
    drifted: number;
    orphan: number;
    hasBroken: number;
    brokenCells: number;
  };
  rows: SkillMatrixRow[];
}

export interface SkillFileEntry {
  path: string;
  bytes: number;
  updatedAt: number;
  isText: boolean;
}

export interface SkillRootDetail {
  root: SkillRootId;
  cell: SkillCell;
  files: SkillFileEntry[];
  skillMdContent: string | null;
  frontmatter: Record<string, unknown>;
}

export interface SkillDetailResponse {
  name: string;
  row: SkillMatrixRow;
  details: Record<SkillRootId, SkillRootDetail>;
}

export interface DiffLine {
  type: 'equal' | 'insert' | 'delete';
  leftLineNo: number | null;
  rightLineNo: number | null;
  content: string;
}

export interface DiffResponse {
  leftLabel: string;
  rightLabel: string;
  filePath: string;
  identical: boolean;
  additions: number;
  deletions: number;
  leftContent: string;
  rightContent: string;
  lines: DiffLine[];
}

export interface BackupRecord {
  id: string;
  action: 'sync' | 'edit' | 'create' | 'delete' | 'rollback';
  skillName: string;
  targetRoot: SkillRootId;
  targetPath: string;
  hadPrevious: boolean;
  previousKind: 'dir' | 'symlink' | 'none';
  previousSymlink: string | null;
  previousHash: string | null;
  summary: string;
  createdAt: number;
  restoredAt: number | null;
}

export interface SkillSyncResponse {
  skillName: string;
  sourceRoot: SkillRootId;
  mode: 'copy' | 'symlink';
  results: Array<{
    targetRoot: SkillRootId;
    ok: boolean;
    backupId: string | null;
    error?: string;
  }>;
  updatedRow: SkillMatrixRow;
}

// §4.6 MCP & Rules Inspector
export interface McpServerInstance {
  tool: McpToolId;
  configPath: string;
  scope: 'global' | 'project';
  projectPath?: string;
  transport: 'stdio' | 'http' | 'sse' | 'remote' | 'builtin' | 'unknown';
  command: string | null;
  args: string[];
  url: string | null;
  envKeys: string[];
  headerKeys: string[];
  disabled: boolean;
}

export interface McpDiagnostic {
  id: string;
  severity: 'error' | 'warn' | 'info';
  code: 'INVALID_KEY' | 'MISSING_COMMAND' | 'EMPTY_CONFIG' | 'CROSS_TOOL_DRIFT' | 'DISABLED';
  tool: McpToolId | 'cross-tool';
  serverName: string;
  message: string;
  suggestion: string;
}

export interface McpOverviewResponse {
  scannedAt: number;
  configFiles: Array<{ tool: McpToolId; path: string; exists: boolean; serverCount: number }>;
  servers: Array<{
    name: string;
    tools: McpToolId[];
    instances: Record<McpToolId, McpServerInstance | null>;
    hasAlert: boolean;
  }>;
  diagnostics: McpDiagnostic[];
}

export interface RuleFileItem {
  id: string;
  name: string;
  scope: RuleScope;
  toolOrPlugin: string;
  path: string;
  exists: boolean;
  isSymlink: boolean;
  symlinkTarget: string | null;
  bytes: number;
  lines: number;
  cjkChars: number;
  asciiChars: number;
  estimatedTokens: number;
  updatedAt: number | null;
}

export interface RulesOverviewResponse {
  scannedAt: number;
  totalFiles: number;
  totalBytes: number;
  totalEstimatedTokens: number;
  contextBudget200kPct: number;
  files: RuleFileItem[];
}

export interface RuleContentResponse {
  file: RuleFileItem;
  content: string;
}

// §4.7 Knowledge Vault & Global Search
export interface VaultCard {
  id: string;
  title: string;
  tags: string[];
  sourceSessionId: string | null;
  markdown: string;
  commands: string[];
  files: string[];
  createdAt: number;
  updatedAt: number;
}

export interface StarredSessionItem extends SessionListItem {
  note: string;
  starredAt: number;
}

export interface GlobalSearchResponse {
  query: string;
  queryTimeMs: number;
  sessions: Array<
    Pick<SessionListItem, 'id' | 'source' | 'title' | 'projectName' | 'snippetHtml' | 'updatedAt'>
  >;
  skills: Array<{
    name: string;
    description: string;
    overallStatus: SkillMatrixRow['overallStatus'];
    presentCount: number;
  }>;
  vaultCards: Array<{
    id: string;
    title: string;
    tags: string[];
    updatedAt: number;
  }>;
  mcpServers: Array<{
    name: string;
    tools: McpToolId[];
    hasAlert: boolean;
  }>;
}

export function computeTokenTotals(parts: {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  reasoning?: number;
}): TokenTotals {
  const input = Math.max(0, Math.round(parts.input ?? 0));
  const cacheRead = Math.max(0, Math.round(parts.cacheRead ?? 0));
  const cacheWrite = Math.max(0, Math.round(parts.cacheWrite ?? 0));
  const output = Math.max(0, Math.round(parts.output ?? 0));
  const reasoning = Math.max(0, Math.round(parts.reasoning ?? 0));
  const total = input + cacheRead + cacheWrite + output + reasoning;
  const cacheHitRate = cacheRead / Math.max(1, input + cacheRead);
  return { input, cacheRead, cacheWrite, output, reasoning, total, cacheHitRate };
}
