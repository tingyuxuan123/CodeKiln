import { parseHTML } from 'linkedom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from './Markdown';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/sidePanelDock', () => ({
  openSidePanelFile: vi.fn(),
  openSidePanelFileCitation: vi.fn(),
  openSidePanelBrowserUrl: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ addToast: vi.fn() }));
vi.mock('./CodeBlock', () => ({ CodeBlock: () => null }));
vi.mock('./MermaidRenderer', () => ({ MermaidRenderer: () => null }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      contextMenuOpen: [],
      projects: [],
      openLinksInBuiltinBrowser: false,
      disabledBuiltinTools: [],
    }),
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ conversations: {} }),
}));

let container: HTMLElement;
let root: Root;

async function render(text: string, streaming: boolean, searchQuery = '') {
  await act(async () => {
    root.render(<Markdown text={text} streaming={streaming} searchQuery={searchQuery} />);
  });
}

beforeEach(() => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText: vi.fn() } });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = dom.document.getElementById('root') as unknown as HTMLElement;
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('流式词级揭示', () => {
  it('挂载时已在场的词不动画，其后到达的新词逐词错峰', async () => {
    await render('你好 world', true);
    expect(container.querySelectorAll('.t-word-in')).toHaveLength(0);
    await render('你好 world 更多', true);
    const fresh = [...container.querySelectorAll('.t-word-in')];
    expect(fresh.map((el) => el.textContent)).toEqual(['更', '多']);
    expect(fresh[0]?.getAttribute('style')).toContain('animation-delay:0ms');
    expect(fresh[1]?.getAttribute('style')).toContain('animation-delay:6ms');
  });

  it('非流式文本不包词级 span', async () => {
    await render('你好 world', false);
    expect(container.querySelectorAll('.t-word-in')).toHaveLength(0);
    expect(container.querySelector('.markdown-chunk')).toBeNull();
    expect(container.querySelector('p')?.textContent).toBe('你好 world');
  });

  it('长回复分块渲染，增长时 settled 块的 DOM 节点保持同一', async () => {
    const base = Array.from({ length: 60 }, (_, i) => `段落 ${i}：${'内容'.repeat(40)}`).join(
      '\n\n'
    );
    await render(base, true);
    const chunks = container.querySelectorAll('.markdown-chunk');
    expect(chunks.length).toBeGreaterThan(1);
    const first = chunks[0];
    const firstParagraph = first?.querySelector('p');
    await render(`${base}\n\n追加段落`, true);
    const grown = container.querySelectorAll('.markdown-chunk');
    expect(grown[0]).toBe(first);
    expect(grown[0]?.querySelector('p')).toBe(firstParagraph);
    expect(container.textContent).toContain('追加段落');
  });

  it('流结束后保留 settled 和尾块的 DOM，只结束 live 状态', async () => {
    const text = Array.from({ length: 60 }, (_, i) => `段落 ${i}：${'内容'.repeat(40)}`).join(
      '\n\n'
    );
    await render(text, true);
    const chunks = [...container.querySelectorAll('.markdown-chunk')];
    const paragraphs = [...container.querySelectorAll('p')];
    expect(chunks.length).toBeGreaterThan(1);
    await render(text, false);
    expect(container.querySelectorAll('.markdown-chunk')).toHaveLength(chunks.length);
    for (const [index, chunk] of chunks.entries()) {
      expect(container.querySelectorAll('.markdown-chunk')[index]).toBe(chunk);
    }
    for (const [index, paragraph] of paragraphs.entries()) {
      expect(container.querySelectorAll('p')[index]).toBe(paragraph);
    }
    expect(container.querySelector('[data-stream-tail]')).toBeNull();
  });

  it.each(['hello', 'hello world', '你好 world'])('流式搜索支持完整查询 %s', async (query) => {
    await render('你好 world hello world', true, query);
    expect(container.querySelector('mark')?.textContent).toBe(query);
    await render('你好 world hello world 新词', true, query);
    expect(container.querySelector('mark')?.textContent).toBe(query);
    await render('你好 world hello world 新词', false, query);
    expect(container.querySelector('mark')?.textContent).toBe(query);
  });

  it('退出搜索时不补播搜索期间到达的旧词，只揭示其后新增的词', async () => {
    await render('初始文本', true);
    await render('初始文本 搜索期间新增', true, '搜索');
    await render('初始文本 搜索期间新增', true);
    expect(container.querySelectorAll('.t-word-in')).toHaveLength(0);
    await render('初始文本 搜索期间新增 后到', true);
    expect([...container.querySelectorAll('.t-word-in')].map((node) => node.textContent)).toEqual([
      '后',
      '到',
    ]);
  });
});
