// @vitest-environment happy-dom
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerPluginSlot } from '@/plugins/registry';
import { Markdown } from './Markdown';
import * as math from './markdownMath';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/sidePanelDock', () => ({}));
vi.mock('@/components/ui/toast', () => ({ addToast: vi.fn() }));
vi.mock('./snippetHighlighter', () => ({
  codeToHtml: async () => null,
  cachedSnippet: () => undefined,
}));
vi.mock('./MermaidRenderer', () => ({ MermaidRenderer: () => null }));
vi.mock('@/plugins/slots', () => ({
  PluginMessageLeaf: ({ source, final }: { source: string; final: boolean }) => (
    <aside data-final={final}>{source}</aside>
  ),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ projects: [], openLinksInBuiltinBrowser: false, disabledBuiltinTools: [] }),
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ conversations: {} }),
}));

let host: HTMLDivElement;
let root: Root;

async function render(text: string, streaming = true, searchQuery = '') {
  const commit = vi.fn();
  await act(async () => {
    root.render(
      <Profiler id="stream" onRender={commit}>
        <Markdown text={text} streaming={streaming} searchQuery={searchQuery} />
      </Profiler>
    );
  });
  return commit.mock.calls.length;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  window.getSelection()?.removeAllRanges();
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Markdown 流尾更新', () => {
  it('连续追加每次只提交一次，历史超过 95% 为连续文本，结束移除所有揭示节点', async () => {
    let text = '中文'.repeat(6000);
    await render(text);
    for (const delta of ['新词', '追加🚀', '内容'.repeat(100), '末尾']) {
      text += delta;
      expect(await render(text)).toBe(1);
      const p = host.querySelector('p')!;
      expect(p.textContent).toBe(text);
      expect(p.querySelectorAll('span').length).toBeLessThanOrEqual(64);
      expect(p.firstChild?.nodeType).toBe(Node.TEXT_NODE);
      expect(p.firstChild!.textContent!.length).toBeGreaterThan(text.length * 0.95);
      expect(p.querySelector('.t-word-in')).not.toBeNull();
    }
    await render(text, false);
    expect(host.querySelector('p')?.childNodes).toHaveLength(1);
    expect(host.querySelector('span')).toBeNull();
  });

  it('选中当前段落时保留已选 span，选区释放后下次提交合并', async () => {
    await render('前缀');
    await render('前缀新词');
    const span = host.querySelector('.t-word-in')!;
    const range = document.createRange();
    range.selectNodeContents(span.firstChild!);
    const selection = window.getSelection()!;
    selection.addRange(range);
    expect(selection.toString()).toBe('新');
    await render('前缀新词后续');
    expect(span.isConnected).toBe(true);
    expect(span.textContent).toBe('新');
    expect(selection.toString()).toBe('新');
    expect(host.textContent).toBe('前缀新词后续');
    selection.removeAllRanges();
    await render('前缀新词后续结束');
    expect(host.querySelector('p')!.firstChild!.textContent).toBe('前缀新词后续');
  });

  it('选中纯文本追加、选中新词定稿后，原文字仍是可复制的选区', async () => {
    await render('内容文字');
    const selection = window.getSelection()!;
    const plain = host.querySelector('p')!.firstChild!;
    selection.setBaseAndExtent(plain, 1, plain, 3);
    await render('内容文字一二');
    expect(selection.toString()).toBe('容文');
    selection.removeAllRanges();
    await render('内容文字一二三四');
    const word = host.querySelector('.t-word-in')!.firstChild!;
    selection.setBaseAndExtent(word, 0, word, 1);
    await render('内容文字一二三四', false);
    expect(host.querySelector('span')).toBeNull();
    expect(selection.anchorNode?.isConnected).toBe(true);
    expect(selection.toString()).toBe('三');
  });

  it('减少动态效果时从挂载到结束都不生成 span', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    for (const text of ['开头', '开头中段', '开头中段结束']) {
      await render(text);
      expect(host.querySelector('span')).toBeNull();
      expect(host.textContent).toBe(text);
    }
  });

  it('跨词搜索保留链接目标和同一代码块，退出搜索不重播', async () => {
    const base = '~~~ts\nlet a = 1\n~~~\n\n[链接](https://example.com) hello';
    await render(base);
    const pre = host.querySelector('pre');
    const full = `${base} world`;
    await render(full);
    await render(full, true, 'hello world');
    expect(host.querySelector('mark')?.textContent).toBe('hello world');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(host.querySelector('pre')).toBe(pre);
    await render(full);
    expect(host.querySelector('.t-word-in')).toBeNull();
    expect(host.querySelector('pre')).toBe(pre);
  });

  it('启用插件时整篇解析，保留叶子源码偏移与 final 边界', async () => {
    const unregister = registerPluginSlot({
      pluginId: 'demo.plugin',
      slot: 'message.leaf',
      component: () => null,
    });
    try {
      const text = `开头\n\n${'段'.repeat(900)}\n\n**末尾**`;
      await act(async () =>
        root.render(<Markdown text={text} streaming leaf={{ messageIndex: 1, sessionId: 's' }} />)
      );
      expect(host.querySelector('.markdown-chunk')).toBeNull();
      expect(
        [...host.querySelectorAll('aside')].map((n) => [n.textContent, n.dataset.final])
      ).toEqual([
        ['开头', 'true'],
        ['段'.repeat(900), 'true'],
        ['**末尾**', 'false'],
      ]);
    } finally {
      await act(async () => unregister());
    }
  });

  it('冻结块只规范化一次，流尾追加、搜索都不重复规范化', async () => {
    const normalize = vi.spyOn(math, 'normalizeMathDelimiters');
    const base = `历史 \\(a\\)${'文'.repeat(900)}\n\n第二段\n\n尾部 \\(b\\)`;
    await render(base);
    expect(host.querySelectorAll('.markdown-chunk').length).toBeGreaterThan(1);
    expect(normalize).toHaveBeenCalled();
    normalize.mockClear();
    await render(`${base}追加`);
    await render(`${base}追加`, true, '追加');
    expect(normalize).not.toHaveBeenCalled();
    await render(`${base}追加`, false);
    expect(normalize).toHaveBeenCalledTimes(1);
    expect(normalize.mock.calls[0][0]).not.toContain('历史');
  });

  it('流尾延后数学解析，定稿后与直接打开的 KaTeX 和转义一致', async () => {
    const text = '设 \\(x^2\\) 与 $y$，价格 \\$5，行内代码 `$z$`';
    await render(text);
    expect(host.querySelector('.katex-host')).toBeNull();
    expect(host.textContent).toContain('$y$');
    await render(text, false);
    await act(async () => {
      await import('./MathView');
    });
    const html = host.querySelector('p')!.innerHTML;
    expect(host.querySelectorAll('.katex-host')).toHaveLength(2);
    expect(host.textContent).toContain('$5');
    await act(async () => root.render(<Markdown text={text} />));
    expect(host.querySelector('p')!.innerHTML).toBe(html);
  });

  it('512 行未闭合围栏追加 100 行，累计解析少于 5 万字符，定稿可完整复制', async () => {
    const line = `${'x'.repeat(29)}\n`;
    let text = `~~~ts filename="test.ts"\n${line.repeat(512)}`;
    await render(text);
    const pre = host.querySelector('pre');
    expect(host.querySelector('button')).toBeNull();
    const parse = vi.spyOn(Object.getPrototypeOf(unified()), 'parse');
    for (let i = 0; i < 100; i++) {
      text += line;
      await render(text);
      expect(host.querySelector('pre')).toBe(pre);
    }
    const chars = parse.mock.calls.reduce((n, [input]) => n + String(input).length, 0);
    parse.mockRestore();
    expect(chars).toBeGreaterThan(0);
    expect(chars).toBeLessThan(50_000);
    const code = unified().use(remarkParse).parse(text).children[0];
    expect(pre?.textContent).toBe(code.type === 'code' ? code.value : null);
    text += '~~~\n\n结束';
    await render(text, false);
    expect(host.querySelectorAll('pre')).toHaveLength(1);
    expect(host.querySelector('pre')).toBe(pre);
    expect(host.querySelector('[title="test.ts"]')).not.toBeNull();
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await act(async () => host.querySelector<HTMLButtonElement>('[title="Copy"]')!.click());
    expect(copy).toHaveBeenCalledWith(line.repeat(612).slice(0, -1));
    await act(async () => root.render(<Markdown text={text} />));
    expect(host.querySelectorAll('pre')).toHaveLength(1);
    expect(host.querySelector('pre')?.textContent).toBe(pre?.textContent);
  });
});
