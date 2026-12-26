import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentOpsPaths } from '../config/paths.js';
import { cleanAntigravityUserText } from '../parsers/antigravity.js';
import type {
  ResumeCommandOption,
  SessionDetailResponse,
  SessionListItem,
  SessionResumeGuide,
  ShellCommandRecord,
  SourceTool,
  TimelineStep,
  TouchedFile,
} from '../types/contracts.js';
import { sanitizeSecretString } from '../utils/security.js';

const CWD_MISSING_CAVEAT = '原工作目录当前不存在，执行前请先确认路径';
const DEFAULT_RESUME_PROMPT = '继续上次的工作';

/**
 * POSIX-safe single-quote escaping: wraps in single quotes and replaces internal `'` with `'\''`.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function isExistingDirectory(dirPath: string): boolean {
  if (!dirPath) return false;
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isExistingFile(filePath: string): boolean {
  if (!filePath || filePath.startsWith('sqlite:')) return false;
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function readPaseoAgentStatus(paseoAgentsDir: string, agentId: string): string | null {
  if (!agentId || !fs.existsSync(paseoAgentsDir)) return null;
  try {
    const workspaces = fs.readdirSync(paseoAgentsDir, { withFileTypes: true });
    for (const entry of workspaces) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(paseoAgentsDir, entry.name, `${agentId}.json`);
      if (!fs.existsSync(candidate)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          lastStatus?: unknown;
        };
        if (typeof parsed.lastStatus === 'string' && parsed.lastStatus.trim()) {
          return parsed.lastStatus.trim();
        }
      } catch {
        // ignore unreadable/malformed agent json
      }
      break;
    }
  } catch {
    // ignore unreadable directory
  }
  return null;
}

function inferNativeSourceFromProvider(provider: string): SourceTool | null {
  const lower = (provider || '').trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('dsh') || lower.includes('deepseek-harness')) return 'dsh';
  if (lower.includes('antigravity') || lower.includes('gemini')) return 'antigravity';
  if (lower.includes('opencode')) return 'opencode';
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('codex')) return 'codex';
  return null;
}

function buildNativeCliCommand(
  source: SourceTool,
  rawId: string,
  cwdPrefix: string,
  cwdCaveat?: string,
  recommended?: boolean,
): ResumeCommandOption | null {
  const qId = shellQuote(rawId);
  switch (source) {
    case 'antigravity':
      return {
        id: 'agy-resume',
        label: 'Antigravity 终端续聊',
        tool: 'antigravity',
        command: `${cwdPrefix}agy --resume ${qId}`,
        description: '在终端继续该 Antigravity 交互会话',
        ...(recommended ? { recommended: true } : {}),
        ...(cwdCaveat ? { caveat: cwdCaveat } : {}),
      };
    case 'dsh':
      return {
        id: 'dsh-resume',
        label: 'DSH TUI 续聊',
        tool: 'dsh',
        command: `${cwdPrefix}dsh tui --resume ${qId}`,
        description: '在终端恢复 DSH TUI 交互会话',
        ...(recommended ? { recommended: true } : {}),
        ...(cwdCaveat ? { caveat: cwdCaveat } : {}),
      };
    case 'opencode':
      return {
        id: 'opencode-resume',
        label: 'OpenCode 终端续聊',
        tool: 'opencode',
        command: `${cwdPrefix}opencode -s ${qId}`,
        description: '在终端继续 OpenCode 会话',
        ...(recommended ? { recommended: true } : {}),
        ...(cwdCaveat ? { caveat: cwdCaveat } : {}),
      };
    case 'claude':
      return {
        id: 'claude-resume',
        label: 'Claude Code 续聊',
        tool: 'claude',
        command: `${cwdPrefix}claude --resume ${qId}`,
        description: '在终端恢复该 Claude Code 会话',
        ...(recommended ? { recommended: true } : {}),
        ...(cwdCaveat ? { caveat: cwdCaveat } : {}),
      };
    case 'codex':
      return {
        id: 'codex-resume',
        label: 'Codex 续聊',
        tool: 'codex',
        command: `${cwdPrefix}codex resume ${qId}`,
        description: '在终端恢复该 Codex 会话',
        ...(recommended ? { recommended: true } : {}),
        ...(cwdCaveat ? { caveat: cwdCaveat } : {}),
      };
    default:
      return null;
  }
}

function truncateExcerpt(raw: string, maxChars: number): string {
  const cleaned = sanitizeSecretString(cleanAntigravityUserText(raw)).replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1)}…`;
}

export function buildHandoffPrompt(params: {
  session: SessionListItem;
  steps: TimelineStep[];
  touchedFiles: TouchedFile[];
  shellCommands: ShellCommandRecord[];
}): string {
  const { session, steps, touchedFiles, shellCommands } = params;

  const userTexts = steps
    .filter((s) => s.kind === 'user' && typeof s.text === 'string' && s.text.trim().length > 0)
    .map((s) => truncateExcerpt(s.text!, 360))
    .filter(Boolean);

  const assistantTexts = steps
    .filter((s) => s.kind === 'assistant' && typeof s.text === 'string' && s.text.trim().length > 0)
    .map((s) => truncateExcerpt(s.text!, 600))
    .filter(Boolean);

  const firstUser = userTexts[0] ?? '';
  const lastUser = userTexts.length > 1 ? userTexts[userTexts.length - 1] : '';
  const lastAssistant = assistantTexts.length > 0 ? assistantTexts[assistantTexts.length - 1] : '';

  const safeTitle = sanitizeSecretString(session.title || session.rawId);
  const safeProject = sanitizeSecretString(session.projectPath || session.projectName || '未记录');

  const lines: string[] = [
    '以下是一段历史 AI 会话的上下文接力摘要：',
    '',
    `- 原会话标题：${safeTitle}`,
    `- 来源工具与 ID：${session.source} / ${session.rawId}`,
    `- 项目目录：${safeProject}`,
  ];

  if (firstUser || lastUser) {
    lines.push('', '## 最近用户需求摘要');
    if (firstUser) {
      lines.push(`- 初始诉求：${firstUser}`);
    }
    if (lastUser && lastUser !== firstUser) {
      lines.push(`- 最近追问：${lastUser}`);
    }
  }

  if (lastAssistant) {
    lines.push('', '## 最后一次助手结论摘要', lastAssistant);
  }

  if (touchedFiles.length > 0) {
    lines.push('', '## 关键触达文件清单');
    for (const file of touchedFiles.slice(0, 10)) {
      lines.push(`- ${sanitizeSecretString(file.path)} (${file.operations.join(', ')})`);
    }
  }

  if (shellCommands.length > 0) {
    const seenCmds = new Set<string>();
    const uniqueCmds: ShellCommandRecord[] = [];
    for (const cmd of shellCommands) {
      const safeCmd = sanitizeSecretString(cmd.command).replace(/\s+/g, ' ').trim();
      if (!safeCmd || seenCmds.has(safeCmd)) continue;
      seenCmds.add(safeCmd);
      uniqueCmds.push({ ...cmd, command: safeCmd });
      if (uniqueCmds.length >= 8) break;
    }
    if (uniqueCmds.length > 0) {
      lines.push('', '## 关键 Shell 命令清单');
      for (const cmd of uniqueCmds) {
        const suffix = cmd.exitCode !== null ? ` [exit=${cmd.exitCode}]` : '';
        lines.push(`- \`${cmd.command}\`${suffix}`);
      }
    }
  }

  lines.push('', '请基于以上上下文继续推进后续工作。');
  return lines.join('\n');
}

export interface BuildResumeGuideParams {
  db: DatabaseSync;
  paths: AgentOpsPaths;
  session: SessionListItem;
  sourceFile: string;
  steps: TimelineStep[];
  touchedFiles: TouchedFile[];
  shellCommands: ShellCommandRecord[];
  linkedNativeSummary: SessionDetailResponse['linkedNativeSummary'];
}

export function buildSessionResumeGuide(params: BuildResumeGuideParams): SessionResumeGuide {
  const { db, paths, session, sourceFile, steps, touchedFiles, shellCommands, linkedNativeSummary } =
    params;

  const cwd = (session.projectPath || '').trim();
  const cwdExists = isExistingDirectory(cwd);
  const cwdPrefix = cwd ? `cd ${shellQuote(cwd)} && ` : '';
  const cwdCaveat = cwd && !cwdExists ? CWD_MISSING_CAVEAT : undefined;
  const sourceFileExists = isExistingFile(sourceFile);

  let paseoAgentId: string | null = null;
  let paseoAgentTitle: string | null = null;
  let paseoAgentStatus: string | null = null;

  if (session.source === 'paseo') {
    paseoAgentId = session.rawId;
    paseoAgentTitle = session.title;
    paseoAgentStatus = readPaseoAgentStatus(paths.paseoAgentsDir, session.rawId);
  } else {
    const linkedPaseo = db
      .prepare(
        `SELECT raw_id, title
         FROM sessions
         WHERE source = 'paseo' AND native_session_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(session.rawId) as { raw_id: string; title: string } | undefined;
    if (linkedPaseo?.raw_id) {
      paseoAgentId = linkedPaseo.raw_id;
      paseoAgentTitle = linkedPaseo.title;
      paseoAgentStatus = readPaseoAgentStatus(paths.paseoAgentsDir, linkedPaseo.raw_id);
    }
  }

  const commands: ResumeCommandOption[] = [];
  const qPrompt = shellQuote(DEFAULT_RESUME_PROMPT);

  if (session.source === 'antigravity') {
    const primary = buildNativeCliCommand('antigravity', session.rawId, cwdPrefix, cwdCaveat, true);
    if (primary) commands.push(primary);

    if (paseoAgentId) {
      const qAgent = shellQuote(paseoAgentId);
      commands.push({
        id: 'paseo-send',
        label: 'Paseo 直接续聊',
        tool: 'paseo',
        command: `paseo send ${qAgent} ${qPrompt}`,
        description: '通过已关联的 Paseo Agent 发送续聊指令',
      });
      commands.push({
        id: 'paseo-attach',
        label: 'Paseo 附着跟踪',
        tool: 'paseo',
        command: `paseo attach ${qAgent}`,
        description: '附着到已关联的 Paseo Agent 实时查看输出',
      });
    } else {
      commands.push({
        id: 'paseo-import',
        label: '导入 Paseo 托管续聊',
        tool: 'paseo',
        command: `paseo import ${shellQuote(session.rawId)}`,
        description: '将该会话导入 Paseo 托管，便于在桌面/手机 Paseo 续聊',
      });
    }

    if (sourceFileExists) {
      commands.push({
        id: 'reveal-log',
        label: '访达定位日志',
        tool: 'shell',
        command: `open -R ${shellQuote(sourceFile)}`,
        description: '在访达中定位原始会话日志文件',
      });
    }
  } else if (session.source === 'dsh') {
    const primary = buildNativeCliCommand('dsh', session.rawId, cwdPrefix, cwdCaveat, true);
    if (primary) commands.push(primary);

    if (paseoAgentId) {
      commands.push({
        id: 'paseo-send',
        label: 'Paseo 直接续聊',
        tool: 'paseo',
        command: `paseo send ${shellQuote(paseoAgentId)} ${qPrompt}`,
        description: '已关联 Paseo Agent，可直接在 Paseo 续聊',
      });
    }

    if (sourceFileExists) {
      commands.push({
        id: 'reveal-log',
        label: '访达定位日志',
        tool: 'shell',
        command: `open -R ${shellQuote(sourceFile)}`,
        description: '在访达中定位原始会话日志文件',
      });
    }
  } else if (session.source === 'opencode') {
    const primary = buildNativeCliCommand('opencode', session.rawId, cwdPrefix, cwdCaveat, true);
    if (primary) commands.push(primary);

    commands.push({
      id: 'opencode-fork',
      label: 'OpenCode 分叉续聊',
      tool: 'opencode',
      command: `${cwdPrefix}opencode -s ${shellQuote(session.rawId)} --fork`,
      description: '从当前上下文分叉新会话，不改写原记录',
      ...(cwdCaveat ? { caveat: cwdCaveat } : {}),
    });

    if (paseoAgentId) {
      commands.push({
        id: 'paseo-send',
        label: 'Paseo 直接续聊',
        tool: 'paseo',
        command: `paseo send ${shellQuote(paseoAgentId)} ${qPrompt}`,
        description: '通过已关联的 Paseo Agent 发送续聊指令',
      });
    }
  } else if (session.source === 'paseo') {
    const qAgent = shellQuote(session.rawId);
    commands.push({
      id: 'paseo-send',
      label: 'Paseo 直接续聊',
      tool: 'paseo',
      command: `paseo send ${qAgent} ${qPrompt}`,
      description: '直接向该 Paseo Agent 发送续聊指令',
      recommended: true,
    });
    commands.push({
      id: 'paseo-attach',
      label: 'Paseo 附着跟踪',
      tool: 'paseo',
      command: `paseo attach ${qAgent}`,
      description: '附着到该 Paseo Agent 实时跟踪执行进度',
    });
    commands.push({
      id: 'paseo-logs',
      label: 'Paseo 查看记录',
      tool: 'paseo',
      command: `paseo logs ${qAgent}`,
      description: '在终端查看该 Paseo Agent 的会话日志',
    });

    // Attach native CLI resume option if linked to an underlying native tool session
    let nativeSource: SourceTool | null = null;
    let nativeRawId: string | null = null;
    if (linkedNativeSummary) {
      nativeSource = linkedNativeSummary.source;
      const prefix = `${nativeSource}:`;
      nativeRawId = linkedNativeSummary.sessionId.startsWith(prefix)
        ? linkedNativeSummary.sessionId.slice(prefix.length)
        : session.nativeSessionId;
    } else if (session.nativeSessionId) {
      nativeSource = inferNativeSourceFromProvider(session.primaryProvider);
      nativeRawId = session.nativeSessionId;
    }

    if (nativeSource && nativeRawId && nativeSource !== 'paseo') {
      const nativeCmd = buildNativeCliCommand(nativeSource, nativeRawId, cwdPrefix, cwdCaveat, false);
      if (nativeCmd) {
        commands.push({
          ...nativeCmd,
          id: `native-${nativeCmd.id}`,
          label: `原生 ${nativeCmd.label}`,
          description: `通过底层原生工具恢复关联会话 (${nativeSource}:${nativeRawId})`,
        });
      }
    }
  } else if (session.source === 'claude') {
    const primary = buildNativeCliCommand('claude', session.rawId, cwdPrefix, cwdCaveat, true);
    if (primary) commands.push(primary);
  } else if (session.source === 'codex') {
    const primary = buildNativeCliCommand('codex', session.rawId, cwdPrefix, cwdCaveat, true);
    if (primary) commands.push(primary);
  }

  const handoffPrompt = buildHandoffPrompt({
    session,
    steps,
    touchedFiles,
    shellCommands,
  });

  return {
    sessionId: session.id,
    source: session.source,
    rawId: session.rawId,
    cwd,
    cwdExists,
    sourceFile,
    sourceFileExists,
    paseoAgentId,
    paseoAgentTitle,
    paseoAgentStatus,
    commands,
    handoffPrompt,
  };
}
