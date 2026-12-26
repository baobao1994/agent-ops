const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/g;
const HAS_CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const DENORM_RE =
  /([\u3400-\u9FFF\uF900-\uFAFF](?:<\/mark>)?)\s+((?:<mark>)?[\u3400-\u9FFF\uF900-\uFAFF])/g;

export const FTS_MARK_OPEN = '\uE000';
export const FTS_MARK_CLOSE = '\uE001';

/**
 * Inserts spaces around each CJK ideograph so SQLite FTS5 unicode61 indexes
 * every CJK character as an individual token while keeping ASCII identifiers intact.
 */
export function normalizeForFts(raw: string, maxChars?: number): string {
  if (!raw) return '';
  const spaced = raw
    .replace(CJK_CHAR_RE, ' $& ')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxChars && spaced.length > maxChars) {
    return spaced.slice(0, maxChars).trim();
  }
  return spaced;
}

/**
 * Converts a user query into a safe FTS5 MATCH expression:
 * - Tokens with CJK characters become exact adjacent phrase queries ("会 话 考 古")
 * - Mixed CJK + ASCII segments are split cleanly into adjacent phrase or AND terms
 * - Pure ASCII / identifier tokens become prefix queries ("fastify"*)
 */
export function buildFtsMatchQuery(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  if (!trimmed) return '';

  const rawTokens = trimmed.split(/\s+/).filter(Boolean);
  const clauses: string[] = [];

  for (const token of rawTokens) {
    if (HAS_CJK_RE.test(token)) {
      // Split into contiguous CJK runs and non-CJK identifier runs
      const segments = token.match(/[\u3400-\u9FFF\uF900-\uFAFF]+|[^\u3400-\u9FFF\uF900-\uFAFF]+/g);
      if (!segments) continue;
      for (const seg of segments) {
        if (HAS_CJK_RE.test(seg)) {
          const chars = Array.from(seg).join(' ');
          clauses.push(`"${chars}"`);
        } else {
          const cleaned = sanitizeAsciiToken(seg);
          if (cleaned) {
            clauses.push(`"${cleaned}"*`);
          }
        }
      }
    } else {
      const cleaned = sanitizeAsciiToken(token);
      if (cleaned) {
        clauses.push(`"${cleaned}"*`);
      }
    }
  }

  return clauses.join(' AND ');
}

function sanitizeAsciiToken(token: string): string {
  // Keep alphanumeric, underscore, dot, hyphen, slash -> unicode61 splits on punctuation,
  // so strip FTS5 operators/quotes and normalize inner separators to spaces for phrase prefix matching.
  return token
    .replace(/["'`*^():{}[\]<>|!\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Removes artificial spaces between adjacent CJK characters (including across
 * <mark> / </mark> boundaries) until fixed point.
 */
export function denormalizeSnippet(snippet: string): string {
  if (!snippet) return '';
  let current = snippet;
  while (true) {
    const next = current.replace(DENORM_RE, '$1$2');
    if (next === current) break;
    current = next;
  }
  return current.trim();
}

/**
 * Escapes all HTML in a raw FTS5 snippet that used FTS_MARK_OPEN / FTS_MARK_CLOSE
 * markers, then restores ONLY <mark> and </mark> and denormalizes CJK spacing.
 */
export function renderSafeSnippetHtml(rawSnippet: string | null | undefined): string | null {
  if (!rawSnippet) return null;
  const escaped = escapeHtml(rawSnippet);
  const withMarks = escaped
    .split(FTS_MARK_OPEN)
    .join('<mark>')
    .split(FTS_MARK_CLOSE)
    .join('</mark>');
  const denorm = denormalizeSnippet(withMarks);
  return denorm || null;
}
