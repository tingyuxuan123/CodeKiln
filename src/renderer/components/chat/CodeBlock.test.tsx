import { parseHTML } from 'linkedom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeBlock } from './CodeBlock';
import { codeToHtml } from './snippetHighlighter';

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params ? key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? '')) : key,
  }),
}));
vi.mock('./snippetHighlighter', () => ({
  cachedSnippet: () => undefined,
  codeToHtml: vi.fn(async () => '<pre><code><span>highlighted</span></code></pre>'),
}));
vi.mock('./CopyButton', () => ({ CopyButton: () => <button type="button">copy</button> }));
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  const { window } = parseHTML('<html><body></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('代码块排版', () => {
  it('长代码默认展开，换行与折叠不重复高亮，内嵌或短代码不显示折叠', async () => {
    const code = Array.from({ length: 31 }, (_, i) => `const item${i} = ${i}`).join('\n');
    vi.mocked(codeToHtml).mockClear();
    await act(async () =>
      root.render(<CodeBlock code={code} language="ts" filename="src/index.ts" />)
    );
    expect(container.textContent).toContain('src/index.ts');
    const wrap = container.querySelector<HTMLButtonElement>('button[aria-pressed]');
    const collapse = container.querySelector<HTMLButtonElement>('button[aria-expanded]');
    const pre = container.querySelector('pre');
    expect(wrap?.getAttribute('aria-pressed')).toBe('false');
    expect(collapse?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => wrap!.click());
    expect(wrap?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('pre')).toBe(pre);
    await act(async () => collapse!.click());
    expect(collapse?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-chat-code]')?.closest('[hidden]')).toBeTruthy();
    expect(container.textContent).toContain('31 lines');
    await act(async () => collapse!.click());
    expect(container.querySelector('[data-chat-code]')?.closest('[hidden]')).toBeNull();
    expect(container.textContent).not.toContain('31 lines');
    expect(container.querySelector('pre')).toBe(pre);
    expect(codeToHtml).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<CodeBlock code={code.slice(code.indexOf('\n') + 1)} />));
    expect(container.querySelector('button[aria-expanded]')).toBeNull();
    await act(async () => root.render(<CodeBlock code={code} embedded />));
    expect(container.querySelector('button[aria-pressed], button[aria-expanded]')).toBeNull();
  });

  it('流式纯文本与完成高亮共用字号字重，复制不受影响', async () => {
    await act(async () => root.render(<CodeBlock code="const x = 1" language="ts" streaming />));
    const streamingStyle = container.querySelector('[data-chat-code]')?.getAttribute('style');
    expect(streamingStyle).toContain('--chat-code-block-scale');
    expect(streamingStyle).toContain('--chat-code-block-weight');
    expect(container.querySelector('button')).toBeNull();
    await act(async () => root.render(<CodeBlock code="const x = 1" language="ts" />));
    expect(container.textContent).toContain('highlighted');
    expect(container.querySelector('[data-chat-code]')?.getAttribute('style')).toBe(streamingStyle);
    expect(container.querySelector('button')).not.toBeNull();
  });

  it('非内嵌代码块显示语言顶栏，内嵌模式保持无顶栏仅悬浮复制', async () => {
    await act(async () => root.render(<CodeBlock code="const x = 1" language="typescript" />));
    const block = container.querySelector('[data-enso="code-block"]');
    expect(block?.className).toContain('rounded-[8px]');
    expect(block?.textContent).toContain('typescript');
    expect(container.querySelector('button')).not.toBeNull();

    await act(async () =>
      root.render(<CodeBlock code="const x = 1" language="typescript" embedded />)
    );
    const embeddedBlock = container.querySelector('[data-enso="code-block"]');
    expect(embeddedBlock?.className).not.toContain('rounded-[8px]');
    expect(embeddedBlock?.textContent).not.toContain('typescript');
    expect(container.querySelector('button')).not.toBeNull();
  });
});
