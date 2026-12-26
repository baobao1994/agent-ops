export function formatTokens(n: number | null | undefined): string {
  const val = Number(n ?? 0);
  if (!Number.isFinite(val)) return '0';
  if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 10_000) return `${(val / 1_000).toFixed(1)}K`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(2)}K`;
  return val.toLocaleString('en-US');
}

export function formatNumber(n: number | null | undefined): string {
  const val = Number(n ?? 0);
  if (!Number.isFinite(val)) return '0';
  return val.toLocaleString('en-US');
}

export function formatPercent(ratio: number | null | undefined, digits = 1): string {
  const val = Number(ratio ?? 0);
  if (!Number.isFinite(val)) return '0%';
  return `${(val * 100).toFixed(digits)}%`;
}

export function formatBytes(bytes: number | null | undefined): string {
  const val = Number(bytes ?? 0);
  if (!Number.isFinite(val) || val <= 0) return '0 B';
  if (val >= 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(2)} MB`;
  if (val >= 1024) return `${(val / 1024).toFixed(1)} KB`;
  return `${val} B`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatRelativeTime(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const diff = Date.now() - ts;
  if (diff < 0) return '刚刚';
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m 前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h 前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d 前`;
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDateTime(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatDayHeading(ts: number): { key: string; label: string } {
  const d = new Date(ts);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const yest = new Date(now.getTime() - 86_400_000);
  const yestKey = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, '0')}-${String(yest.getDate()).padStart(2, '0')}`;
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const wd = weekdays[d.getDay()];
  if (key === todayKey) return { key, label: `今天 · ${key} (周${wd})` };
  if (key === yestKey) return { key, label: `昨天 · ${key} (周${wd})` };
  return { key, label: `${key} · 周${wd}` };
}

export function shortenPath(fullPath: string | null | undefined, maxSegments = 3): string {
  if (!fullPath) return '—';
  const clean = fullPath.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length <= maxSegments) return clean;
  return `${clean.startsWith('~') ? '~' : ''}/…/${parts.slice(-maxSegments).join('/')}`;
}

export function triggerTextDownload(filename: string, content: string, mime = 'text/markdown;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 解码服务端 snippetHtml 中的常见 HTML 实体（用于纯 React 节点渲染，绝不走 innerHTML）
 */
export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export interface SnippetSegment {
  text: string;
  highlighted: boolean;
}

/**
 * 安全拆分 <mark>...</mark> 高亮片段为纯文本数组（防 XSS，零 dangerouslySetInnerHTML）
 */
export function parseMarkSegments(snippetHtml: string): SnippetSegment[] {
  const segments: SnippetSegment[] = [];
  const regex = /<mark>([\s\S]*?)<\/mark>/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(snippetHtml)) !== null) {
    if (match.index > lastIndex) {
      const plain = decodeHtmlEntities(snippetHtml.slice(lastIndex, match.index));
      if (plain) segments.push({ text: plain, highlighted: false });
    }
    const marked = decodeHtmlEntities(match[1] ?? '');
    if (marked) segments.push({ text: marked, highlighted: true });
    lastIndex = regex.lastIndex;
    if (match[0].length === 0) regex.lastIndex += 1;
  }
  if (lastIndex < snippetHtml.length) {
    const tail = decodeHtmlEntities(snippetHtml.slice(lastIndex));
    if (tail) segments.push({ text: tail, highlighted: false });
  }
  return segments;
}

/**
 * 兜底清洗会话标题/预览中的 XML 包装壳（如 <USER_REQUEST>、<ADDITIONAL_METADATA>...</ADDITIONAL_METADATA> 等）
 */
export function cleanSessionTitle(raw: string | null | undefined, fallback = '未命名会话'): string {
  if (!raw) return fallback;
  let s = raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/<paseo-message[^>]*\/>/gi, '')
    .replace(/<\/?(?:USER_REQUEST|ADDITIONAL_METADATA|SYSTEM_MESSAGE|agent-response)>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return fallback;
  return s;
}

/**
 * 解包 Shell 命令外层多余的 JSON 字符串引号（如 "\"ls -la\"" -> "ls -la"）
 */
export function cleanShellCommand(raw: string | null | undefined): string {
  if (!raw) return '';
  let s = raw.trim();
  for (let i = 0; i < 2; i += 1) {
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
      try {
        const parsed = JSON.parse(s);
        if (typeof parsed === 'string') {
          s = parsed.trim();
          continue;
        }
      } catch {
        break;
      }
    }
    break;
  }
  return s;
}
