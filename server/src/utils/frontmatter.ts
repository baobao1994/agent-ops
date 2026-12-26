export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n');
  }
  return trimmed;
}

export function parseFrontmatter(markdown: string): ParsedFrontmatter {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { data: {}, body: markdown, hasFrontmatter: false };
  }
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return { data: {}, body: markdown, hasFrontmatter: false };
  }
  const afterClose = normalized.slice(endIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith('\n')) {
    return { data: {}, body: markdown, hasFrontmatter: false };
  }

  const rawHeader = normalized.slice(4, endIdx);
  const body = afterClose.startsWith('\n') ? afterClose.slice(1) : afterClose;
  const data: Record<string, unknown> = {};

  const lines = rawHeader.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) {
      i++;
      continue;
    }
    const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (!kvMatch) {
      i++;
      continue;
    }
    const key = kvMatch[1];
    const rest = kvMatch[2].trim();

    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      const blockLines: string[] = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === '')) {
        blockLines.push(lines[i].replace(/^\s{2}/, ''));
        i++;
      }
      data[key] =
        rest.startsWith('>')
          ? blockLines.map((l) => l.trim()).join(' ').trim()
          : blockLines.join('\n').trimEnd();
      continue;
    }

    if (rest === '') {
      // Possible YAML list or indented block
      const listItems: string[] = [];
      const nextLine = lines[i + 1];
      if (nextLine && /^\s+-\s+/.test(nextLine)) {
        i++;
        while (i < lines.length && /^\s+-\s+/.test(lines[i])) {
          listItems.push(unquote(lines[i].replace(/^\s+-\s+/, '')));
          i++;
        }
        data[key] = listItems;
        continue;
      }
      data[key] = '';
      i++;
      continue;
    }

    if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1).trim();
      data[key] = inner
        ? inner.split(',').map((item) => unquote(item)).filter(Boolean)
        : [];
      i++;
      continue;
    }

    if (rest === 'true') {
      data[key] = true;
    } else if (rest === 'false') {
      data[key] = false;
    } else {
      data[key] = unquote(rest);
    }
    i++;
  }

  return { data, body, hasFrontmatter: true };
}

function formatYamlScalar(value: string): string {
  if (!value) return '""';
  if (/[:#\n"'{}[\],&*!|>%@`]|^\s|\s$/.test(value)) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
  }
  return value;
}

export function serializeFrontmatter(
  data: Record<string, string | string[] | boolean | number | undefined>,
  body: string,
): string {
  const lines: string[] = ['---'];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map((v) => formatYamlScalar(String(v))).join(', ')}]`);
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      lines.push(`${key}: ${String(value)}`);
    } else {
      lines.push(`${key}: ${formatYamlScalar(value)}`);
    }
  }
  lines.push('---');
  const trimmedBody = body.replace(/^\n+/, '');
  return `${lines.join('\n')}\n\n${trimmedBody}${trimmedBody.endsWith('\n') ? '' : '\n'}`;
}
