// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnimatedCollapse, COLLAPSE_CLOSE_MS, COLLAPSE_OPEN_MS } from './AnimatedCollapse';

describe('AnimatedCollapse', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not mount children when initially closed, and mounts immediately when opened', async () => {
    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: false }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    expect(container.querySelector('#body')).toBeNull();

    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: true }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    expect(container.querySelector('#body')?.textContent).toBe('hi');
    expect(container.querySelector('[data-collapse-state]')).not.toBeNull();
  });

  it('keeps children mounted while closing and unmounts them after the collapse transition completes', async () => {
    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: true }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    expect(
      container.querySelector('[data-collapse-state]')?.getAttribute('data-collapse-state')
    ).toBe('open');

    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: false }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    expect(container.querySelector('#body')).not.toBeNull();
    expect(
      container.querySelector('[data-collapse-state]')?.getAttribute('data-collapse-state')
    ).toBe('closing');

    await act(async () => {
      vi.advanceTimersByTime(COLLAPSE_CLOSE_MS + 40);
    });
    expect(container.querySelector('#body')).toBeNull();
  });

  it('关闭期间保留内容但禁止键盘与辅助技术访问，重新打开立即恢复', async () => {
    const render = async (open: boolean) => {
      await act(async () =>
        root.render(
          createElement(
            AnimatedCollapse,
            { open },
            createElement('button', { type: 'button' }, '操作'),
            createElement('a', { href: '#details' }, '详情')
          )
        )
      );
    };
    await render(true);
    const panel = container.querySelector<HTMLElement>('[data-collapse-state]');
    expect(panel).not.toBeNull();
    expect(panel?.hasAttribute('inert')).toBe(false);
    expect(panel?.getAttribute('aria-hidden')).not.toBe('true');

    await render(false);
    expect(panel?.querySelector('button')).not.toBeNull();
    expect(panel?.querySelector('a')).not.toBeNull();
    // happy-dom 不实现原生 Tab 导航；断言浏览器负责焦点/无障碍隔离的根节点契约。
    expect(panel?.hasAttribute('inert')).toBe(true);
    expect(panel?.getAttribute('aria-hidden')).toBe('true');

    await render(true);
    expect(panel?.hasAttribute('inert')).toBe(false);
    expect(panel?.getAttribute('aria-hidden')).not.toBe('true');
  });

  it('CSS 时长来自开关常量，关闭后等 CLOSE + 32ms 再卸载', async () => {
    const render = async (open: boolean) => {
      await act(async () => root.render(createElement(AnimatedCollapse, { open }, '内容')));
    };
    await render(true);
    const panel = container.querySelector<HTMLElement>('[data-collapse-state]');
    expect(panel?.style.transitionDuration).toBe(`${COLLAPSE_OPEN_MS}ms`);
    expect(panel?.className).not.toMatch(/duration-\[/);

    await render(false);
    expect(panel?.style.transitionDuration).toBe(`${COLLAPSE_CLOSE_MS}ms`);
    await act(async () => {
      vi.advanceTimersByTime(COLLAPSE_CLOSE_MS + 31);
    });
    expect(container.contains(panel)).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(container.contains(panel)).toBe(false);
  });

  it('cancels pending unmount when reopened mid-collapse', async () => {
    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: true }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: false }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    await act(async () => {
      vi.advanceTimersByTime(COLLAPSE_CLOSE_MS / 2);
    });
    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: true }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    await act(async () => {
      vi.advanceTimersByTime(COLLAPSE_CLOSE_MS * 2);
    });
    expect(container.querySelector('#body')?.textContent).toBe('hi');
    expect(
      container.querySelector('[data-collapse-state]')?.getAttribute('data-collapse-state')
    ).toBe('open');
  });

  it('unmounts immediately on close when prefers-reduced-motion is enabled', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));

    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: true }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    await act(async () =>
      root.render(
        createElement(AnimatedCollapse, { open: false }, createElement('div', { id: 'body' }, 'hi'))
      )
    );
    expect(container.querySelector('#body')).toBeNull();
  });
});
