/**
 * Narrow TOML subset parser used to read Codex `config.toml`.
 *
 * Supported: tables, dotted / quoted keys, basic & literal strings, arrays,
 * inline tables, booleans and numbers. Not a general-purpose TOML implementation
 * (no array-of-tables, multiline strings, datetime).
 */

export function parseToml(text: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const rawLines = text.split(/\r?\n/);
  let current: Record<string, unknown> = root;

  for (let li = 0; li < rawLines.length; li++) {
    const stripped = stripTomlComment(rawLines[li]!).trim();
    if (!stripped) continue;

    if (stripped.startsWith('[')) {
      const isArrayTable = stripped.startsWith('[[');
      const closing = isArrayTable ? ']]' : ']';
      if (!stripped.endsWith(closing)) continue;
      const inner = stripped
        .slice(isArrayTable ? 2 : 1, stripped.length - closing.length)
        .trim();
      if (!inner) continue;
      if (isArrayTable) {
        // Arrays of tables are not needed for mcp_servers; skip their body safely.
        current = {};
        continue;
      }
      const segments = splitDottedKey(inner);
      let node = root;
      for (const seg of segments) {
        if (!isRecord(node[seg])) node[seg] = {};
        node = node[seg] as Record<string, unknown>;
      }
      current = node;
      continue;
    }

    const eqIndex = findTopLevelEquals(stripped);
    if (eqIndex < 0) continue;
    const keyPart = stripped.slice(0, eqIndex).trim();
    if (!keyPart) continue;

    let valueRaw = stripped.slice(eqIndex + 1).trim();
    while (!isBalancedTomlValue(valueRaw) && li + 1 < rawLines.length) {
      li++;
      valueRaw += '\n' + stripTomlComment(rawLines[li]!).trim();
    }

    const segments = splitDottedKey(keyPart);
    if (segments.length === 0) continue;
    let target = current;
    for (let k = 0; k < segments.length - 1; k++) {
      const seg = segments[k]!;
      if (!isRecord(target[seg])) target[seg] = {};
      target = target[seg] as Record<string, unknown>;
    }
    target[segments[segments.length - 1]!] = parseTomlValue(valueRaw);
  }

  return root;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stripTomlComment(line: string): string {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inBasic) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inBasic = false;
      continue;
    }
    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      continue;
    }
    if (ch === '"') {
      inBasic = true;
      continue;
    }
    if (ch === "'") {
      inLiteral = true;
      continue;
    }
    if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function findTopLevelEquals(text: string): number {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inBasic) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inBasic = false;
      continue;
    }
    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      continue;
    }
    if (ch === '"') {
      inBasic = true;
      continue;
    }
    if (ch === "'") {
      inLiteral = true;
      continue;
    }
    if (ch === '=') return i;
  }
  return -1;
}

function splitDottedKey(raw: string): string[] {
  const segments: string[] = [];
  let buf = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else buf += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '.') {
      segments.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  segments.push(buf.trim());
  return segments.filter((s) => s.length > 0);
}

function isBalancedTomlValue(raw: string): boolean {
  let inBasic = false;
  let inLiteral = false;
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inBasic) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inBasic = false;
      continue;
    }
    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      continue;
    }
    if (ch === '"') {
      inBasic = true;
      continue;
    }
    if (ch === "'") {
      inLiteral = true;
      continue;
    }
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
  }
  return !inBasic && !inLiteral && depth <= 0;
}

function parseTomlValue(raw: string): unknown {
  const s = raw;
  let i = 0;

  const skipWs = (): void => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  };

  const parseQuoted = (): string => {
    const quote = s[i]!;
    i++;
    if (quote === "'") {
      let out = '';
      while (i < s.length && s[i] !== "'") out += s[i++];
      i++;
      return out;
    }
    let out = '';
    while (i < s.length) {
      const ch = s[i++];
      if (ch === '"') break;
      if (ch === '\\' && i < s.length) {
        const esc = s[i++];
        out +=
          esc === 'n' ? '\n' : esc === 't' ? '\t' : esc === 'r' ? '\r' : esc === '"' ? '"' : esc;
      } else {
        out += ch;
      }
    }
    return out;
  };

  const parseKey = (): string => {
    skipWs();
    if (s[i] === '"' || s[i] === "'") return parseQuoted();
    const start = i;
    while (i < s.length && !/[\s=]/.test(s[i]!)) i++;
    return s.slice(start, i);
  };

  const parseVal = (): unknown => {
    skipWs();
    const ch = s[i];
    if (ch === '"' || ch === "'") return parseQuoted();

    if (ch === '[') {
      i++;
      const arr: unknown[] = [];
      for (;;) {
        skipWs();
        if (i >= s.length) break;
        if (s[i] === ']') {
          i++;
          break;
        }
        arr.push(parseVal());
        skipWs();
        if (s[i] === ',') {
          i++;
          continue;
        }
        if (s[i] === ']') {
          i++;
          break;
        }
        break;
      }
      return arr;
    }

    if (ch === '{') {
      i++;
      const obj: Record<string, unknown> = {};
      for (;;) {
        skipWs();
        if (i >= s.length) break;
        if (s[i] === '}') {
          i++;
          break;
        }
        const key = parseKey();
        skipWs();
        if (s[i] === '=') i++;
        obj[key] = parseVal();
        skipWs();
        if (s[i] === ',') {
          i++;
          continue;
        }
        if (s[i] === '}') {
          i++;
          break;
        }
        break;
      }
      return obj;
    }

    const start = i;
    while (i < s.length && !/[\s,\]}]/.test(s[i]!)) i++;
    const token = s.slice(start, i).trim();
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (/^[+-]?\d+(?:\.\d+)?$/.test(token)) return Number(token);
    return token;
  };

  return parseVal();
}