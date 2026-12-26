import React from 'react';

interface SafeMarkdownProps {
  content: string;
  className?: string;
}

/**
 * 安全纯 React Markdown 渲染器：
 * 1. 零 dangerouslySetInnerHTML（彻底杜绝 XSS）
 * 2. 所有扫描循环保证索引严格单调递增（杜绝任何畸形输入引发死循环）
 */
function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const len = text.length;
  let pos = 0;
  let tokenIdx = 0;

  // 匹配 `code` | **bold** | *italic* | [label](https?://...)
  const inlineRe = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;

  while (pos < len) {
    inlineRe.lastIndex = pos;
    const match = inlineRe.exec(text);
    if (!match) {
      nodes.push(text.slice(pos));
      break;
    }
    if (match.index > pos) {
      nodes.push(text.slice(pos, match.index));
    }
    const raw = match[0];
    const key = `${keyPrefix}-i-${tokenIdx++}`;
    if (raw.startsWith('`') && raw.endsWith('`') && raw.length >= 2) {
      nodes.push(
        <code
          key={key}
          className="font-telemetry text-[0.86em] px-1.5 py-0.5 rounded"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: '1px solid var(--border-hairline)',
            color: 'var(--signal)',
          }}
        >
          {raw.slice(1, -1)}
        </code>
      );
    } else if (raw.startsWith('**') && raw.endsWith('**') && raw.length >= 4) {
      nodes.push(
        <strong key={key} className="font-semibold" style={{ color: 'var(--text-primary)' }}>
          {raw.slice(2, -2)}
        </strong>
      );
    } else if (raw.startsWith('*') && raw.endsWith('*') && raw.length >= 2) {
      nodes.push(
        <em key={key} className="italic">
          {raw.slice(1, -1)}
        </em>
      );
    } else if (raw.startsWith('[') && match[2]) {
      const closeBracket = raw.indexOf(']');
      const label = closeBracket > 1 ? raw.slice(1, closeBracket) : match[2];
      nodes.push(
        <a
          key={key}
          href={match[2]}
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-dotted underline-offset-2 hover:opacity-80"
          style={{ color: 'var(--signal)' }}
        >
          {label}
        </a>
      );
    } else {
      nodes.push(raw);
    }

    // 强制单调递增
    const nextPos = match.index + Math.max(1, raw.length);
    pos = nextPos > pos ? nextPos : pos + 1;
  }

  return nodes;
}

export const SafeMarkdown: React.FC<SafeMarkdownProps> = ({ content, className = '' }) => {
  if (!content) return null;

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const startI = i;
    const line = lines[i];
    const trimmed = line.trim();

    // 空行
    if (trimmed === '') {
      i += 1;
      continue;
    }

    // 围栏代码块 ```lang
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i += 1;
      }
      const key = `b-${blockKey++}`;
      blocks.push(
        <div key={key} className="my-2.5 rounded-md overflow-hidden" style={{ border: '1px solid var(--border-hairline)', backgroundColor: 'var(--bg-inset)' }}>
          {lang && (
            <div
              className="px-3 py-1 text-[10px] font-telemetry uppercase tracking-wider border-b"
              style={{ color: 'var(--text-muted)', borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
            >
              {lang}
            </div>
          )}
          <pre className="p-3 text-xs font-telemetry overflow-x-auto leading-relaxed" style={{ color: 'var(--text-primary)' }}>
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>
      );
      continue;
    }

    // 标题 # ~ ####
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const key = `b-${blockKey++}`;
      const sizeCls =
        level === 1
          ? 'text-base font-display-serif font-semibold mt-4 mb-2'
          : level === 2
            ? 'text-[15px] font-display-serif font-semibold mt-3.5 mb-1.5'
            : 'text-sm font-semibold mt-3 mb-1';
      blocks.push(
        <div key={key} className={sizeCls} style={{ color: 'var(--text-primary)' }}>
          {renderInline(text, key)}
        </div>
      );
      i += 1;
      continue;
    }

    // 水平分隔线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(
        <hr key={`b-${blockKey++}`} className="my-3 border-0 border-t" style={{ borderColor: 'var(--border-hairline)' }} />
      );
      i += 1;
      continue;
    }

    // 引用块 >
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const key = `b-${blockKey++}`;
      blocks.push(
        <blockquote
          key={key}
          className="my-2 pl-3 py-1 text-[13px] leading-relaxed"
          style={{
            borderLeft: '2px solid var(--signal)',
            color: 'var(--text-secondary)',
            backgroundColor: 'var(--signal-soft)',
          }}
        >
          {quoteLines.map((ql, qIdx) => (
            <div key={qIdx}>{renderInline(ql, `${key}-${qIdx}`)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    // 无序列表 - / * / +
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      const key = `b-${blockKey++}`;
      blocks.push(
        <ul key={key} className="my-2 pl-4 space-y-1 list-disc text-[13px] leading-relaxed">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `${key}-${idx}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // 有序列表 1.
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      const key = `b-${blockKey++}`;
      blocks.push(
        <ol key={key} className="my-2 pl-4 space-y-1 list-decimal text-[13px] leading-relaxed">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `${key}-${idx}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // 普通段落
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const key = `b-${blockKey++}`;
    blocks.push(
      <p key={key} className="my-1.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words">
        {renderInline(paraLines.join('\n'), key)}
      </p>
    );

    // 兜底防死循环保险丝
    if (i <= startI) {
      i = startI + 1;
    }
  }

  return <div className={`space-y-1 ${className}`}>{blocks}</div>;
};
