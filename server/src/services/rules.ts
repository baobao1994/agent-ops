import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentOpsPaths } from '../config/paths.js';
import type {
  DiffResponse,
  RuleContentResponse,
  RuleFileItem,
  RuleScope,
  RulesOverviewResponse,
} from '../types/contracts.js';
import { computeMyersDiff } from '../utils/diff.js';
import { AppError } from '../utils/security.js';

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;

interface RuleCandidate {
  filePath: string;
  scope: RuleScope;
  toolOrPlugin: string;
  name: string;
}

interface RuleWithContent {
  item: RuleFileItem;
  content: string;
}

function deterministicRuleId(filePath: string): string {
  return crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 12);
}

function countLines(content: string): number {
  if (!content) return 0;
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    return lines.length - 1;
  }
  return lines.length;
}

function estimateTokens(content: string): {
  cjkChars: number;
  asciiChars: number;
  estimatedTokens: number;
} {
  const cjkMatches = content.match(CJK_CHAR_RE);
  const cjkChars = cjkMatches ? cjkMatches.length : 0;
  const nonCjkChars = content.length - cjkChars;
  const estimatedTokens = Math.ceil(cjkChars / 1.45 + nonCjkChars / 4);
  return {
    cjkChars,
    asciiChars: nonCjkChars,
    estimatedTokens,
  };
}

export class RulesService {
  constructor(private readonly paths: AgentOpsPaths) {}

  private discoverCandidates(): RuleCandidate[] {
    const { realHome, antigravityPluginRulesGlobs } = this.paths;
    const candidates: RuleCandidate[] = [
      {
        filePath: path.join(realHome, 'AGENTS.md'),
        scope: 'global',
        toolOrPlugin: 'global',
        name: 'AGENTS.md',
      },
      {
        filePath: path.join(realHome, 'ai', 'AGENTS.md'),
        scope: 'workspace',
        toolOrPlugin: 'workspace',
        name: 'ai/AGENTS.md',
      },
      {
        filePath: path.join(realHome, '.config', 'opencode', 'AGENTS.md'),
        scope: 'tool',
        toolOrPlugin: 'opencode',
        name: 'opencode/AGENTS.md',
      },
      {
        filePath: path.join(realHome, '.claude', 'CLAUDE.md'),
        scope: 'tool',
        toolOrPlugin: 'claude',
        name: 'claude/CLAUDE.md',
      },
      {
        filePath: path.join(realHome, '.gemini', 'GEMINI.md'),
        scope: 'tool',
        toolOrPlugin: 'gemini',
        name: 'gemini/GEMINI.md',
      },
      {
        filePath: path.join(realHome, '.dsh', 'AGENTS.md'),
        scope: 'tool',
        toolOrPlugin: 'dsh',
        name: 'dsh/AGENTS.md',
      },
      {
        filePath: path.join(realHome, '.codex', 'AGENTS.md'),
        scope: 'tool',
        toolOrPlugin: 'codex',
        name: 'codex/AGENTS.md',
      },
    ];

    // Plugin rules: <pluginRoot>/*/rules/*.md
    for (const pluginRoot of antigravityPluginRulesGlobs) {
      if (!fs.existsSync(pluginRoot)) continue;
      let pluginEntries: fs.Dirent[];
      try {
        pluginEntries = fs.readdirSync(pluginRoot, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const pluginEntry of pluginEntries) {
        if (!pluginEntry.isDirectory() && !pluginEntry.isSymbolicLink()) continue;
        const rulesDir = path.join(pluginRoot, pluginEntry.name, 'rules');
        if (!fs.existsSync(rulesDir)) continue;
        let ruleEntries: fs.Dirent[];
        try {
          ruleEntries = fs.readdirSync(rulesDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const ruleEntry of ruleEntries) {
          if (!ruleEntry.name.endsWith('.md')) continue;
          const filePath = path.join(rulesDir, ruleEntry.name);
          candidates.push({
            filePath,
            scope: 'plugin',
            toolOrPlugin: pluginEntry.name,
            name: `${pluginEntry.name}/rules/${ruleEntry.name}`,
          });
        }
      }
    }

    // Workspace 1-level depth: <realHome>/ai/*/AGENTS.md
    const aiDir = path.join(realHome, 'ai');
    if (fs.existsSync(aiDir)) {
      let subEntries: fs.Dirent[];
      try {
        subEntries = fs.readdirSync(aiDir, { withFileTypes: true });
      } catch {
        subEntries = [];
      }
      for (const sub of subEntries) {
        if (!sub.isDirectory() && !sub.isSymbolicLink()) continue;
        const filePath = path.join(aiDir, sub.name, 'AGENTS.md');
        candidates.push({
          filePath,
          scope: 'workspace',
          toolOrPlugin: `workspace/${sub.name}`,
          name: `${sub.name}/AGENTS.md`,
        });
      }
    }

    return candidates;
  }

  private scanAllWithContent(): RuleWithContent[] {
    const candidates = this.discoverCandidates();
    const seenRealPaths = new Set<string>();
    const results: RuleWithContent[] = [];

    for (const candidate of candidates) {
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(candidate.filePath);
      } catch {
        continue;
      }

      const isSymlink = lstat.isSymbolicLink();
      let symlinkTarget: string | null = null;
      if (isSymlink) {
        try {
          symlinkTarget = fs.readlinkSync(candidate.filePath);
        } catch {
          symlinkTarget = null;
        }
      }

      let realPath: string;
      let stat: fs.Stats;
      try {
        realPath = fs.realpathSync(candidate.filePath);
        stat = fs.statSync(realPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;

      if (seenRealPaths.has(realPath)) {
        continue;
      }
      seenRealPaths.add(realPath);

      let content = '';
      try {
        content = fs.readFileSync(realPath, 'utf8');
      } catch {
        continue;
      }

      const { cjkChars, asciiChars, estimatedTokens } = estimateTokens(content);
      const item: RuleFileItem = {
        id: deterministicRuleId(candidate.filePath),
        name: candidate.name,
        scope: candidate.scope,
        toolOrPlugin: candidate.toolOrPlugin,
        path: candidate.filePath,
        exists: true,
        isSymlink,
        symlinkTarget,
        bytes: stat.size,
        lines: countLines(content),
        cjkChars,
        asciiChars,
        estimatedTokens,
        updatedAt: Math.round(stat.mtimeMs),
      };

      results.push({ item, content });
    }

    results.sort((a, b) => {
      if (b.item.estimatedTokens !== a.item.estimatedTokens) {
        return b.item.estimatedTokens - a.item.estimatedTokens;
      }
      return a.item.name.localeCompare(b.item.name);
    });

    return results;
  }

  listRules(): RulesOverviewResponse {
    const entries = this.scanAllWithContent();
    const files = entries.map((e) => e.item);
    const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
    const totalEstimatedTokens = files.reduce((sum, f) => sum + f.estimatedTokens, 0);
    const contextBudget200kPct = Number(((totalEstimatedTokens / 200000) * 100).toFixed(2));

    return {
      scannedAt: Date.now(),
      totalFiles: files.length,
      totalBytes,
      totalEstimatedTokens,
      contextBudget200kPct,
      files,
    };
  }

  getRuleContent(id: string): RuleContentResponse {
    const entries = this.scanAllWithContent();
    const found = entries.find((e) => e.item.id === id);
    if (!found) {
      throw new AppError(404, 'NOT_FOUND', `Rule file with id "${id}" not found.`);
    }
    return {
      file: found.item,
      content: found.content,
    };
  }

  diffRules(leftId: string, rightId: string): DiffResponse {
    const entries = this.scanAllWithContent();
    const left = entries.find((e) => e.item.id === leftId);
    if (!left) {
      throw new AppError(404, 'NOT_FOUND', `Left rule file with id "${leftId}" not found.`);
    }
    const right = entries.find((e) => e.item.id === rightId);
    if (!right) {
      throw new AppError(404, 'NOT_FOUND', `Right rule file with id "${rightId}" not found.`);
    }

    const diff = computeMyersDiff(left.content, right.content);
    return {
      leftLabel: left.item.name,
      rightLabel: right.item.name,
      filePath: `${left.item.name} <-> ${right.item.name}`,
      identical: diff.identical,
      additions: diff.additions,
      deletions: diff.deletions,
      leftContent: left.content,
      rightContent: right.content,
      lines: diff.lines,
    };
  }
}
