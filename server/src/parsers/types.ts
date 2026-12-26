import type { SourceTool, TimelineStep } from '../types/contracts.js';

export interface ParsedModelUsage {
  provider: string;
  model: string;
  calls: number;
  tokensInput: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  tokensOutput: number;
  tokensReasoning: number;
}

export interface ParsedToolUsage {
  toolName: string;
  calls: number;
  errors: number;
}

export interface ParsedSessionIndexRecord {
  id: string;
  source: SourceTool;
  rawId: string;
  title: string;
  preview: string;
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
  tokensInput: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  tokensOutput: number;
  tokensReasoning: number;
  /** 本地无官方 usage 时的文本估算（独立字段，不混入 tokens* 精确账本） */
  tokensEstimatedInput?: number;
  tokensEstimatedOutput?: number;
  costUsd: number;
  parentSessionId: string | null;
  nativeSessionId: string | null;
  agentRole: string | null;
  teamPreset: string | null;
  sourceFile: string;
  isInternal: boolean;
  modelUsages: ParsedModelUsage[];
  toolUsages: ParsedToolUsage[];
  bodyText: string;
}

export interface ParsedSessionReplayResult {
  record: ParsedSessionIndexRecord;
  steps: TimelineStep[];
  truncatedSteps: number;
}

export interface DiscoveredFileItem {
  sourceKey: string;
  filePath: string;
  mtimeMs: number;
  sizeBytes: number;
  watermarkSeq?: number;
}

export function normalizeTitle(raw: string | null | undefined, fallback: string): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned;
}

export function buildPreview(text: string | null | undefined, maxLen = 200): string {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export function appendFtsChunk(chunks: string[], currentLenRef: { len: number }, text: string | null | undefined, maxChars: number): void {
  if (!text || currentLenRef.len >= maxChars) return;
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return;
  const remaining = maxChars - currentLenRef.len;
  const slice = trimmed.length > remaining ? trimmed.slice(0, remaining) : trimmed;
  chunks.push(slice);
  currentLenRef.len += slice.length + 1;
}

export function bumpModelUsage(
  map: Map<string, ParsedModelUsage>,
  provider: string,
  model: string,
  usage: {
    calls?: number;
    input?: number;
    cacheRead?: number;
    cacheWrite?: number;
    output?: number;
    reasoning?: number;
  },
): void {
  const prov = (provider || '').trim() || 'unknown';
  const mod = (model || '').trim() || 'unknown';
  const key = `${prov}\0${mod}`;
  let entry = map.get(key);
  if (!entry) {
    entry = {
      provider: prov,
      model: mod,
      calls: 0,
      tokensInput: 0,
      tokensCacheRead: 0,
      tokensCacheWrite: 0,
      tokensOutput: 0,
      tokensReasoning: 0,
    };
    map.set(key, entry);
  }
  entry.calls += usage.calls ?? 1;
  entry.tokensInput += Math.max(0, Math.round(usage.input ?? 0));
  entry.tokensCacheRead += Math.max(0, Math.round(usage.cacheRead ?? 0));
  entry.tokensCacheWrite += Math.max(0, Math.round(usage.cacheWrite ?? 0));
  entry.tokensOutput += Math.max(0, Math.round(usage.output ?? 0));
  entry.tokensReasoning += Math.max(0, Math.round(usage.reasoning ?? 0));
}

export function bumpToolUsage(
  map: Map<string, ParsedToolUsage>,
  toolName: string,
  opts: { calls?: number; errors?: number } = {},
): void {
  const name = (toolName || '').trim() || 'unknown';
  let entry = map.get(name);
  if (!entry) {
    entry = { toolName: name, calls: 0, errors: 0 };
    map.set(name, entry);
  }
  entry.calls += opts.calls ?? 1;
  entry.errors += opts.errors ?? 0;
}

export function pickPrimaryModel(
  modelMap: Map<string, ParsedModelUsage>,
  fallbackProvider = '',
  fallbackModel = '',
): { provider: string; model: string } {
  let best: ParsedModelUsage | null = null;
  let bestScore = -1;
  for (const item of modelMap.values()) {
    const tokenSum =
      item.tokensInput +
      item.tokensCacheRead +
      item.tokensCacheWrite +
      item.tokensOutput +
      item.tokensReasoning;
    const score = tokenSum > 0 ? tokenSum : item.calls;
    if (score > bestScore && item.model !== 'unknown') {
      bestScore = score;
      best = item;
    } else if (!best && score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  if (best) {
    return {
      provider: best.provider === 'unknown' ? fallbackProvider : best.provider,
      model: best.model === 'unknown' ? fallbackModel : best.model,
    };
  }
  return { provider: fallbackProvider, model: fallbackModel };
}

export function safeJsonParse<T = unknown>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function stringifyOutput(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}
