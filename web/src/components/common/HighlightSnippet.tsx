import React from 'react';
import { parseMarkSegments } from '../../lib/format';

interface HighlightSnippetProps {
  snippetHtml: string | null | undefined;
  fallback?: string;
  className?: string;
}

/**
 * 安全渲染服务端 FTS5 返回的 <mark>...</mark> 摘录
 * 严禁使用 dangerouslySetInnerHTML，完全以纯 React 文本节点呈现
 */
export const HighlightSnippet: React.FC<HighlightSnippetProps> = ({
  snippetHtml,
  fallback = '',
  className = '',
}) => {
  if (!snippetHtml) {
    return fallback ? <span className={className}>{fallback}</span> : null;
  }
  const segments = parseMarkSegments(snippetHtml);
  return (
    <span className={className}>
      {segments.map((seg, idx) =>
        seg.highlighted ? (
          <mark
            key={idx}
            className="px-1 py-0.5 rounded-[3px] font-medium"
            style={{
              backgroundColor: 'var(--signal-soft)',
              color: 'var(--signal)',
              boxShadow: 'inset 0 0 0 1px var(--border-accent)',
            }}
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        )
      )}
    </span>
  );
};
