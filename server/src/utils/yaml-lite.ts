/**
 * Narrow YAML subset parser used to read DSH `cordis.patch.yml` profile files.
 *
 * Supported: block mappings, block sequences, nested blocks, quoted scalars,
 * boolean / number / null scalars, inline comments and block scalar indicators.
 * Not a general-purpose YAML implementation (no anchors, flow mappings, tags).
 */

interface YamlLine {
  indent: number;
  text: string;
}

interface ParserContext {
  lines: YamlLine[];
  pos: number;
}

function stripComment(rawLine: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i]!;
    if (quote === '"') {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(rawLine[i - 1]!))) {
      return rawLine.slice(0, i);
    }
  }
  return rawLine;
}

function findKeyColon(text: string): number {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote === '"') {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ':' && (i === text.length - 1 || /\s/.test(text[i + 1]!))) {
      return i;
    }
  }
  return -1;
}

function stripQuotes(raw: string): string {
  const t = raw.trim();
  if (t.length >= 2) {
    if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
      return t.slice(1, -1);
    }
  }
  return t;
}

function parseScalar(raw: string): unknown {
  const t = raw.trim();
  if (t === '' || t === 'null' || t === '~') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) {
    return t.slice(1, -1).replace(/''/g, "'");
  }
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    return t
      .slice(1, -1)
      .replace(/\\(["\\ntr])/g, (_m, c: string) =>
        c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c,
      );
  }
  return t;
}

function isSequenceLine(text: string): boolean {
  return text === '-' || text.startsWith('- ');
}

function parseMappingEntry(
  ctx: ParserContext,
  map: Record<string, unknown>,
  text: string,
  keyIndent: number,
): void {
  const colonIdx = findKeyColon(text);
  if (colonIdx < 0) return;
  const key = stripQuotes(text.slice(0, colonIdx));
  const rest = text.slice(colonIdx + 1).trim();

  if (rest === '') {
    const next = ctx.lines[ctx.pos];
    if (!next) {
      map[key] = null;
    } else if (next.indent > keyIndent) {
      map[key] = parseBlock(ctx, next.indent);
    } else if (next.indent === keyIndent && isSequenceLine(next.text)) {
      map[key] = parseSequence(ctx, keyIndent);
    } else {
      map[key] = null;
    }
    return;
  }

  if (/^[|>][+-]?$/.test(rest)) {
    const chunks: string[] = [];
    while (ctx.pos < ctx.lines.length && ctx.lines[ctx.pos]!.indent > keyIndent) {
      chunks.push(ctx.lines[ctx.pos]!.text);
      ctx.pos++;
    }
    map[key] = chunks.join('\n');
    return;
  }

  const value = parseScalar(rest);
  if (typeof value === 'string') {
    // Plain multi-line scalar continuation lines (more indented, no sibling structure).
    const parts = [value];
    while (ctx.pos < ctx.lines.length && ctx.lines[ctx.pos]!.indent > keyIndent) {
      const cont = ctx.lines[ctx.pos]!;
      if (isSequenceLine(cont.text)) break;
      parts.push(cont.text);
      ctx.pos++;
    }
    map[key] = parts.join(' ');
    return;
  }

  map[key] = value;
}

function parseMapping(ctx: ParserContext, indent: number): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  while (ctx.pos < ctx.lines.length) {
    const line = ctx.lines[ctx.pos]!;
    if (line.indent !== indent || isSequenceLine(line.text)) break;
    if (findKeyColon(line.text) < 0) break;
    ctx.pos++;
    parseMappingEntry(ctx, map, line.text, indent);
  }
  return map;
}

function parseSequence(ctx: ParserContext, indent: number): unknown[] {
  const arr: unknown[] = [];
  while (ctx.pos < ctx.lines.length) {
    const line = ctx.lines[ctx.pos]!;
    if (line.indent !== indent || !isSequenceLine(line.text)) break;
    ctx.pos++;

    if (line.text === '-') {
      const next = ctx.lines[ctx.pos];
      if (next && next.indent > indent) {
        arr.push(parseBlock(ctx, next.indent));
      } else {
        arr.push(null);
      }
      continue;
    }

    const rest = line.text.slice(2).trimStart();
    const itemIndent = indent + (line.text.length - rest.length);

    if (findKeyColon(rest) >= 0) {
      const map: Record<string, unknown> = {};
      parseMappingEntry(ctx, map, rest, itemIndent);
      while (ctx.pos < ctx.lines.length) {
        const l = ctx.lines[ctx.pos]!;
        if (l.indent !== itemIndent || isSequenceLine(l.text)) break;
        if (findKeyColon(l.text) < 0) break;
        ctx.pos++;
        parseMappingEntry(ctx, map, l.text, itemIndent);
      }
      arr.push(map);
    } else {
      arr.push(parseScalar(rest));
    }
  }
  return arr;
}

function parseBlock(ctx: ParserContext, indent: number): unknown {
  const next = ctx.lines[ctx.pos];
  if (!next) return null;
  if (isSequenceLine(next.text)) return parseSequence(ctx, indent);
  return parseMapping(ctx, indent);
}

export function parseYamlLite(source: string): unknown {
  const lines: YamlLine[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const withoutComment = stripComment(rawLine);
    if (!withoutComment.trim()) continue;
    const trimmed = withoutComment.trim();
    if (trimmed === '---' || trimmed === '...') continue;
    const indent = withoutComment.length - withoutComment.trimStart().length;
    lines.push({ indent, text: trimmed });
  }
  if (lines.length === 0) return null;
  const ctx: ParserContext = { lines, pos: 0 };
  return parseBlock(ctx, lines[0]!.indent);
}