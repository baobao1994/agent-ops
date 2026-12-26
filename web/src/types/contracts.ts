// 100% 镜像 SSOT §4 冻结接口契约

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

export type NavSection = 'cockpit' | 'archaeology' | 'skills' | 'inspector' | 'vault';

export interface ApiErrorBody {
  error: {
    code:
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
    message: string;
    details?: unknown;
  };
}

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

export interface TokenTotals {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  total: number;
  cacheHitRate: number;
}

/** 本地无官方 usage 时的文本估算（独立字段，不混入 TokenTotals 精确账本） */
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
  sources: Array<{ source: SourceTool; count: number } | SourceTool>;
  models: Array<{ model: string; provider?: string; count?: number } | string>;
  projects: Array<{ projectPath: string; projectName: string; count?: number } | string>;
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
  caveat?: string | null;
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
  resume?: SessionResumeGuide;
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
  updatedAt?: number | null;
  isText: boolean;
  size?: number;
  isBinary?: boolean;
  content?: string;
}

export interface SkillRootDetail {
  root: SkillRootId;
  cell: SkillCell;
  files: SkillFileEntry[];
  skillMdContent: string | null;
  frontmatter: Record<string, unknown> | null;
  status?: SkillCellStatus;
  skillMd?: string | null;
  content?: string | null;
}

export interface SkillDetailResponse {
  name: string;
  row: SkillMatrixRow;
  details: Record<SkillRootId, SkillRootDetail>;
  canonicalRoot?: SkillRootId | null;
  roots?: Record<SkillRootId, SkillRootDetail> | SkillRootDetail[];
  files?: Array<string | SkillFileEntry>;
  skillMd?: string;
  frontmatter?: Record<string, unknown>;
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
  id?: string;
  name?: string;
  path?: string;
  rule?: RuleFileItem;
}

export interface BackupRollbackResponse {
  restoredBackup: BackupRecord;
  safetyBackupId: string;
}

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
  vaultCards: Array<{ id: string; title: string; tags: string[]; updatedAt: number }>;
  mcpServers: Array<{ name: string; tools: McpToolId[]; hasAlert: boolean }>;
}

/** 跨视图深链接上下文 */
export interface ArchaeologyFilterPreset {
  q?: string;
  sources?: SourceTool[];
  model?: string;
  project?: string;
  from?: string;
  to?: string;
  hasThinking?: boolean;
  hasToolError?: boolean;
  starredOnly?: boolean;
  openSessionId?: string;
}

export interface SkillsFilterPreset {
  status?: 'all' | 'drifted' | 'broken' | 'orphan' | 'healthy';
  openSkillName?: string;
}

export interface InspectorPreset {
  tab?: 'mcp' | 'rules';
  highlightServer?: string;
}

export interface VaultPreset {
  tab?: 'cards' | 'starred';
  openCardId?: string;
}
