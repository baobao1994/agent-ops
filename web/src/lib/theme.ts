import { useEffect, useState } from 'react';
import type { McpToolId, SkillRootId, SourceTool } from '../types/contracts';

export type ThemeMode = 'dark' | 'light';

const STORAGE_KEY = 'agentops.theme';

export function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return 'dark';
}

export function useTheme(): [ThemeMode, () => void, (mode: ThemeMode) => void] {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const toggle = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  return [theme, toggle, setTheme];
}

export const ALL_SOURCES: SourceTool[] = [
  'antigravity',
  'paseo',
  'dsh',
  'opencode',
  'claude',
  'codex',
  'workbuddy',
  'trae',
  'doubao',
  'cursor',
];

export const ALL_SKILL_ROOTS: SkillRootId[] = [
  'agents',
  'gemini',
  'claude',
  'opencode',
  'dsh',
];

export const ALL_MCP_TOOLS: McpToolId[] = [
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
];

export const SOURCE_META: Record<
  SourceTool,
  { label: string; short: string; cssVar: string; darkHex: string; lightHex: string }
> = {
  antigravity: {
    label: 'Antigravity',
    short: 'AGY',
    cssVar: 'var(--tool-antigravity)',
    darkHex: '#e59a3c',
    lightHex: '#c27818',
  },
  paseo: {
    label: 'Paseo',
    short: 'PAS',
    cssVar: 'var(--tool-paseo)',
    darkHex: '#3ea89c',
    lightHex: '#1c7a70',
  },
  dsh: {
    label: 'DSH',
    short: 'DSH',
    cssVar: 'var(--tool-dsh)',
    darkHex: '#e05d4d',
    lightHex: '#c63d27',
  },
  opencode: {
    label: 'OpenCode',
    short: 'OPC',
    cssVar: 'var(--tool-opencode)',
    darkHex: '#3fb67b',
    lightHex: '#1e8753',
  },
  claude: {
    label: 'Claude',
    short: 'CLD',
    cssVar: 'var(--tool-claude)',
    darkHex: '#d97848',
    lightHex: '#b85626',
  },
  codex: {
    label: 'Codex',
    short: 'CDX',
    cssVar: 'var(--tool-codex)',
    darkHex: '#6d84c2',
    lightHex: '#465d9c',
  },
  workbuddy: {
    label: 'WorkBuddy',
    short: 'WB',
    cssVar: 'var(--tool-workbuddy)',
    darkHex: '#38bdf8',
    lightHex: '#1f7fc4',
  },
  trae: {
    label: 'Trae',
    short: 'TRA',
    cssVar: 'var(--tool-trae)',
    darkHex: '#f472b6',
    lightHex: '#c2417a',
  },
  doubao: {
    label: '豆包',
    short: 'DB',
    cssVar: 'var(--tool-doubao)',
    darkHex: '#818cf8',
    lightHex: '#4f5bd5',
  },
  cursor: {
    label: 'Cursor',
    short: 'CUR',
    cssVar: 'var(--tool-cursor)',
    darkHex: '#a78bfa',
    lightHex: '#7c5cd6',
  },
};

export const SKILL_ROOT_META: Record<
  SkillRootId,
  { label: string; short: string; colorVar: string }
> = {
  agents: { label: 'Agents', short: 'AGT', colorVar: 'var(--tool-paseo)' },
  gemini: { label: 'Gemini', short: 'GEM', colorVar: 'var(--tool-antigravity)' },
  claude: { label: 'Claude', short: 'CLD', colorVar: 'var(--tool-claude)' },
  opencode: { label: 'OpenCode', short: 'OPC', colorVar: 'var(--tool-opencode)' },
  dsh: { label: 'DSH', short: 'DSH', colorVar: 'var(--tool-dsh)' },
};

export const MCP_TOOL_META: Record<McpToolId, { label: string; colorVar: string }> = {
  claude: { label: 'Claude', colorVar: 'var(--tool-claude)' },
  gemini: { label: 'Gemini', colorVar: 'var(--tool-antigravity)' },
  opencode: { label: 'OpenCode', colorVar: 'var(--tool-opencode)' },
  paseo: { label: 'Paseo', colorVar: 'var(--tool-paseo)' },
  dsh: { label: 'DSH', colorVar: 'var(--tool-dsh)' },
  codex: { label: 'Codex', colorVar: 'var(--tool-codex)' },
  cursor: { label: 'Cursor', colorVar: 'var(--tool-cursor)' },
  trae: { label: 'Trae', colorVar: 'var(--tool-trae)' },
  workbuddy: { label: 'WorkBuddy', colorVar: 'var(--tool-workbuddy)' },
  doubao: { label: '豆包', colorVar: 'var(--tool-doubao)' },
};
