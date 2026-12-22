// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CollapsingToolbar } from './CollapsingToolbar';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

describe('CollapsingToolbar', () => {
  let container: HTMLDivElement;
  let root: Root;
  let containerWidth = 28;
  let observerCallback: ResizeObserverCallback | null = null;
  const observed = new Set<Element>();
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    containerWidth = 28;
    observerCallback = null;
    observed.clear();

    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observerCallback = callback;
      }
      observe(target: Element) {
        observed.add(target);
      }
      unobserve(target: Element) {
        observed.delete(target);
      }
      disconnect() {
        observed.clear();
      }
    } as unknown as typeof ResizeObserver;

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.dataset.slot === 'composer-toolbar-items') {
        return { width: containerWidth } as DOMRect;
      }
      if (this.dataset.toolbarItem) {
        return { width: this.dataset.compact === 'true' ? 28 : 72 } as DOMRect;
      }
      return { width: 0 } as DOMRect;
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    globalThis.ResizeObserver = originalResizeObserver;
  });

  const makeItems = () => [
    {
      id: 'worktree',
      rank: 2,
      render: (compact: boolean) => <button type="button">{compact ? 'W' : 'main'}</button>,
    },
    {
      id: 'plan',
      rank: 3,
      render: (compact: boolean) => <button type="button">{compact ? 'P' : 'Plan'}</button>,
    },
    {
      id: 'approval',
      rank: 1,
      render: (compact: boolean) => <button type="button">{compact ? 'A' : 'Full access'}</button>,
    },
  ];

  it('有项时保留「…」最小宽度，挂载即按实际宽度收起，变宽后恢复展开', async () => {
    await act(async () => {
      root.render(<CollapsingToolbar items={makeItems()} />);
    });

    const bar = container.querySelector<HTMLElement>('[data-slot="composer-toolbar-items"]');
    expect(bar?.className).toContain('min-w-[calc(28rem/14)]');
    expect(container.querySelector('[data-slot="composer-toolbar-more"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-toolbar-item]')).toHaveLength(0);

    containerWidth = 260;
    await act(async () => {
      if (bar && observerCallback) {
        observerCallback([{ target: bar } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      }
    });
    expect(container.querySelector('[data-slot="composer-toolbar-more"]')).toBeNull();
    expect(container.querySelectorAll('[data-toolbar-item]')).toHaveLength(3);
  });

  it('空列表不额外占最小宽度', async () => {
    await act(async () => {
      root.render(<CollapsingToolbar items={[]} />);
    });
    const bar = container.querySelector<HTMLElement>('[data-slot="composer-toolbar-items"]');
    expect(bar?.className).toContain('min-w-0');
    expect(bar?.className).not.toContain('min-w-[calc(28rem/14)]');
  });
});
