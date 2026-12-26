import type { EstimatedTokenTotals } from '../types/contracts.js';

/**
 * 与 Rules Token 预算一致的 CJK / ASCII 混合估算公式：
 * CJK 字符约 1 / 1.45 token，其余字符约 1 / 4 token。
 * 仅用于本地不保存 usage 的工具（如 Trae / 豆包）做相对体量估算，
 * 明确标注为估算值，不进入精确 Token 账本。
 */
const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_CHAR_RE);
  const cjkChars = cjkMatches ? cjkMatches.length : 0;
  const nonCjkChars = text.length - cjkChars;
  return Math.ceil(cjkChars / 1.45 + nonCjkChars / 4);
}

export function estimateJsonTokens(value: unknown): number {
  if (value == null) return 0;
  try {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    return estimateTextTokens(serialized ?? '');
  } catch {
    return 0;
  }
}

export function buildEstimatedTotals(input: number, output: number): EstimatedTokenTotals {
  const safeInput = Math.max(0, Math.round(input));
  const safeOutput = Math.max(0, Math.round(output));
  return { input: safeInput, output: safeOutput, total: safeInput + safeOutput };
}