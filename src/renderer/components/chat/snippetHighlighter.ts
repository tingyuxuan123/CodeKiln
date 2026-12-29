import { highlightPolicy } from './renderBudget';
import { renderWorker } from './renderWorker';
import SnippetWorker from './snippet.worker?worker';
import { highlightSnippet, snippetLanguage } from './snippetGrammar';

const highlight = renderWorker<{ code: string; language: string }, string>(
  () => new SnippetWorker()
);

/** 高亮结果 LRU：条数与字节双限（虚拟化下行反复挂载/卸载，重挂不重跑 shiki） */
const MAX_CACHE_ENTRIES = 200;
const MAX_CACHE_BYTES = 20 * 1024 * 1024;
const cache = new Map<string, string>();
let cacheBytes = 0;

function cacheGet(key: string): string | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    // 提升到最新（Map 插入序即 LRU 序）
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function cachePut(key: string, html: string): void {
  if (cache.has(key)) return;
  cache.set(key, html);
  cacheBytes += (key.length + html.length) * 2;
  while ((cache.size > MAX_CACHE_ENTRIES || cacheBytes > MAX_CACHE_BYTES) && cache.size > 0) {
    const oldest = cache.keys().next().value as string;
    cacheBytes -= (oldest.length + (cache.get(oldest)?.length ?? 0)) * 2;
    cache.delete(oldest);
  }
}

// 完整内容参与键比较，语言别名归一，命中不占帧预算。
export function cachedSnippet(code: string, language: string) {
  const lang = snippetLanguage(language);
  return lang ? cacheGet(`${lang}\0${code}`) : undefined;
}

export async function codeToHtml(
  code: string,
  language: string,
  cacheable = true,
  signal?: AbortSignal
): Promise<string | null> {
  if (highlightPolicy(code) === 'plain' || signal?.aborted) return null;
  const lang = snippetLanguage(language);
  if (!lang) {
    // 独立调用者仍能拿到安全的纯文本 HTML；CodeBlock 直接保留 React 文本。
    return (
      '<pre><code>' +
      code.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') +
      '</code></pre>'
    );
  }
  const key = `${lang}\0${code}`;
  if (cacheable) {
    const hit = cacheGet(key);
    if (hit !== undefined) return hit;
  }
  const input = { code, language: lang };
  // 保留 Node 下小片段的独立调用；浏览器缺少 Worker 时绝不在主线程跑 Shiki。
  const html =
    typeof window === 'undefined' && code.length <= 8000 && code.split('\n').length <= 200
      ? await highlightSnippet(input).catch(() => null)
      : await highlight(input, signal);
  if (html && cacheable && !signal?.aborted) cachePut(key, html);
  return html;
}
