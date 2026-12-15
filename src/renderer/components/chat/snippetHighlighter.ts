import { type BundledLanguage, createHighlighter, type Highlighter } from 'shiki';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

/** 聊天正文代码块的常用语言；未列出的语言回退纯文本 */
const LANGS = [
  'markdown',
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'json',
  'css',
  'html',
  // markdown 内嵌 HTML include 的是 text.html.derivative，缺它则 md 里的 HTML 段整块无色
  'html-derivative',
  'python',
  'rust',
  'go',
  'shellscript',
  'yaml',
] as const;

// 只按需加载打包内的语法，围栏内容不作为模块路径。避免首个代码块等待全部语法。
const EXTRA_LANGS = [
  'diff',
  'sql',
  'toml',
  'c',
  'cpp',
  'c++',
  'java',
  'swift',
  'kotlin',
  'kt',
  'dockerfile',
  'docker',
  'xml',
  'graphql',
  'gql',
  'csharp',
  'cs',
  'c#',
  'php',
  'ruby',
  'rb',
] as const satisfies readonly BundledLanguage[];

let instance: Promise<Highlighter> | null = null;

/** 独立的 shiki 单例：JS 正则引擎（顶层 shorthand 走 oniguruma WASM，会被 CSP script-src 'self' 拦截） */
function getHighlighter(): Promise<Highlighter> {
  instance ??= createHighlighter({
    themes: ['github-dark', 'github-light'],
    langs: [...LANGS],
    engine: createJavaScriptRegexEngine(),
  });
  return instance;
}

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
  cacheBytes += html.length * 2;
  while ((cache.size > MAX_CACHE_ENTRIES || cacheBytes > MAX_CACHE_BYTES) && cache.size > 0) {
    const oldest = cache.keys().next().value as string;
    cacheBytes -= (cache.get(oldest)?.length ?? 0) * 2;
    cache.delete(oldest);
  }
}

/**
 * 代码转高亮 HTML（dual-theme，深色经 .dark CSS 变量切换）；语言不支持/失败返回 null。
 * cacheable=false（流式中的代码块，内容还在变）时不读写缓存，防中间态冲掉有效条目。
 */
export async function codeToHtml(
  code: string,
  language: string,
  cacheable = true
): Promise<string | null> {
  const key = `${language}\0${code}`;
  if (cacheable) {
    const hit = cacheGet(key);
    if (hit !== undefined) return hit;
  }
  try {
    const highlighter = await getHighlighter();
    const requested = language.trim().toLowerCase();
    const extra = EXTRA_LANGS.find((name) => name === requested);
    if (extra && !highlighter.getLoadedLanguages().includes(extra)) {
      await highlighter.loadLanguage(extra);
    }
    const lang = highlighter.getLoadedLanguages().includes(requested) ? requested : 'text';
    const html = highlighter.codeToHtml(code, {
      lang,
      themes: { light: 'github-light', dark: 'github-dark' },
      defaultColor: 'light',
    });
    if (cacheable) cachePut(key, html);
    return html;
  } catch (error) {
    console.error('snippet highlight failed:', error);
    return null;
  }
}
