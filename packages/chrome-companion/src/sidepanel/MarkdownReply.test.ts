// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownReply } from './MarkdownReply';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(text: string, baseUrl?: string) {
  act(() => {
    root.render(createElement(MarkdownReply, { text, ...(baseUrl ? { baseUrl } : {}) }));
  });
}

describe('MarkdownReply', () => {
  it('renders GFM headings, emphasis, lists and tables instead of raw markdown markers', () => {
    render(
      [
        '## 基本信息',
        '',
        '- **作者**：0xWilliam',
        '- 标签：`ChatGPT`',
        '',
        '| 项目 | 值 |',
        '| --- | --- |',
        '| 浏览 | 128 |',
      ].join('\n')
    );

    expect(container.querySelector('h2')?.textContent).toBe('基本信息');
    expect(container.querySelector('strong')?.textContent).toBe('作者');
    expect(container.querySelector('ul')?.textContent).toContain('0xWilliam');
    expect(container.querySelector('code')?.textContent).toBe('ChatGPT');
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(container.textContent).not.toContain('##');
    expect(container.textContent).not.toContain('**');
  });

  it('opens only safe http(s)/mailto links in a new tab and resolves relative links against page context', () => {
    render(
      [
        '[官网](https://codekiln.example/docs)',
        '[站内](/t/123)',
        '[邮箱](mailto:hi@example.com)',
        '[危险](javascript:alert(1))',
        '[伪协议](data:text/html,bad)',
      ].join(' · '),
      'https://linux.do/latest'
    );

    const links = Array.from(container.querySelectorAll('a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      'https://codekiln.example/docs',
      'https://linux.do/t/123',
      'mailto:hi@example.com',
    ]);
    for (const link of links.slice(0, 2)) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
      expect(link.getAttribute('rel')).toContain('noreferrer');
    }
    expect(container.textContent).toContain('危险');
    expect(container.textContent).toContain('伪协议');
  });

  it('keeps relative links non-clickable when no trusted page origin is available', () => {
    render('[站内](/t/123) [协议相对](//cdn.example.com/a)');
    expect(container.querySelectorAll('a')).toHaveLength(0);
  });

  it('renders fenced code with language and copies the full block', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const code = 'const a = 1;\nconsole.log(a);\n';
    render(`示例：\n\n\`\`\`ts\n${code}\`\`\``);

    expect(container.querySelector('pre code')?.textContent).toBe(code.replace(/\n$/, ''));
    expect(container.textContent).toContain('ts');
    const button = Array.from(container.querySelectorAll('button')).find(
      (b) => b.getAttribute('title') === '复制代码'
    );
    expect(button).toBeDefined();

    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith(code.replace(/\n$/, ''));
    expect(container.querySelector('button[title="已复制"]')).not.toBeNull();
  });

  it('does not auto-fetch markdown images or inject raw HTML', () => {
    render(
      '![远程图](https://tracker.example/pixel.png)\n\n<script>window.__xss = true</script><div data-xss="1">hi</div>'
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[data-xss]')).toBeNull();
    expect((window as unknown as Record<string, unknown>).__xss).toBeUndefined();
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://tracker.example/pixel.png');
    expect(link?.textContent).toContain('远程图');
  });
});
