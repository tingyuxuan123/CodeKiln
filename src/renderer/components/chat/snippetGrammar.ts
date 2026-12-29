import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

// 只允许静态列出的语法，围栏内容不参与构造 import 路径。
const loaders = {
  markdown: () => import('shiki/langs/markdown.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  'html-derivative': () => import('shiki/langs/html-derivative.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  docker: () => import('shiki/langs/docker.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
};
const aliases = new Map<string, keyof typeof loaders>([
  ['c++', 'cpp'],
  ['c#', 'csharp'],
  ['cs', 'csharp'],
  ['dockerfile', 'docker'],
  ['gql', 'graphql'],
  ['js', 'javascript'],
  ['cjs', 'javascript'],
  ['mjs', 'javascript'],
  ['kt', 'kotlin'],
  ['kts', 'kotlin'],
  ['md', 'markdown'],
  ['py', 'python'],
  ['rb', 'ruby'],
  ['rs', 'rust'],
  ['bash', 'shellscript'],
  ['sh', 'shellscript'],
  ['shell', 'shellscript'],
  ['zsh', 'shellscript'],
  ['ts', 'typescript'],
  ['cts', 'typescript'],
  ['mts', 'typescript'],
  ['yml', 'yaml'],
]);
export function snippetLanguage(language: string) {
  const name = language.trim().toLowerCase();
  return (
    aliases.get(name) ?? (Object.hasOwn(loaders, name) ? (name as keyof typeof loaders) : undefined)
  );
}

function create() {
  return createHighlighterCore({
    themes: [import('@shikijs/themes/github-dark'), import('@shikijs/themes/github-light')],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
}
let instance: ReturnType<typeof create> | undefined;
const loading = new Map<string, Promise<void>>();
async function load(lang: keyof typeof loaders) {
  instance ??= create();
  const highlighter = await instance;
  if (!highlighter.getLoadedLanguages().includes(lang)) {
    let task = loading.get(lang);
    if (!task) {
      task = highlighter.loadLanguage(loaders[lang]()).finally(() => loading.delete(lang));
      loading.set(lang, task);
    }
    await task;
  }
  return highlighter;
}

export async function highlightSnippet({ code, language }: { code: string; language: string }) {
  const lang = snippetLanguage(language);
  if (!lang) return null;
  // markdown 内嵌 HTML include 的是 text.html.derivative。
  if (lang === 'markdown') await load('html-derivative');
  const highlighter = await load(lang);
  return highlighter.codeToHtml(code, {
    lang,
    themes: { light: 'github-light', dark: 'github-dark' },
    defaultColor: 'light',
  });
}
