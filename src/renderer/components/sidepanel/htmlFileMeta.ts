import { fromPreviewKey } from './filesViewRel';

const HTML_TITLE_SCAN_BYTES = 64 * 1024;
const WORKSPACE_BROWSER_TAB_PREFIX = 'browser:file:';

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  '#x27': "'",
  nbsp: ' ',
};

export function isHtmlRel(rel: string): boolean {
  return /\.html?$/i.test(fromPreviewKey(rel));
}

export function extractHtmlTitle(source: string): string | null {
  const headSlice = source.slice(0, HTML_TITLE_SCAN_BYTES);
  const match = headSlice.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return null;
  const decoded = match[1].replace(
    /&(amp|lt|gt|quot|#39|#x27|nbsp);/gi,
    (full, name: string) => ENTITY_MAP[name.toLowerCase()] ?? full
  );
  const normalized = decoded.replace(/\s+/g, ' ').trim();
  return normalized.length > 0 ? normalized : null;
}

export function fileBreadcrumbs(rel: string): string[] {
  return fromPreviewKey(rel)
    .split('/')
    .filter((segment) => segment.length > 0);
}

export function workspaceBrowserTabId(conversationId: string, rel: string): string {
  return `${WORKSPACE_BROWSER_TAB_PREFIX}${conversationId}:${rel}`;
}

export function parseWorkspaceBrowserTabId(tabId: string, conversationId: string): string | null {
  const prefix = `${WORKSPACE_BROWSER_TAB_PREFIX}${conversationId}:`;
  if (!tabId.startsWith(prefix)) return null;
  const rel = tabId.slice(prefix.length);
  return rel.length > 0 ? rel : null;
}

export function isWorkspaceFileBrowserUrl(url: string): boolean {
  return url === '' || url.startsWith('file:');
}
