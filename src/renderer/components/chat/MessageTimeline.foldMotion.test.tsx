// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '@/stores/sessions/timeline';
import { MessageTimeline } from './MessageTimeline';

const geometry = vi.hoisted(() => ({ bottom: 220, measured: [] as string[], compact: true }));

vi.mock('@/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'en' as const }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: object) => unknown) =>
    select({
      autoCollapseTurns: false,
      collapseCompletedActivity: false,
      compactReadOnlyTools: geometry.compact,
    }),
}));
vi.mock('./NavRail', () => ({ NavRail: () => null }));
vi.mock('./WelcomeSuggestions', () => ({ WelcomeSuggestions: () => null }));
vi.mock('./TimelineRow', () => ({
  isNestedRow: () => false,
  ReplyHeader: () => null,
  RetryTurnButton: () => null,
  TimelineRow: ({
    item,
    onToggleGroup,
    onToggleTurn,
  }: {
    item: TimelineItem;
    onToggleGroup: (key: string) => void;
    onToggleTurn: (key: string, collapsed: boolean) => void;
  }) =>
    createElement(
      'button',
      {
        type: 'button',
        onClick: () => {
          if (item.kind === 'tool-group') onToggleGroup(item.key);
          if (item.kind === 'user') onToggleTurn(item.key, !item.collapsed);
        },
      },
      item.key
    ),
}));

const tool = (key: string): TimelineItem => ({
  kind: 'tool',
  key,
  name: 'bash',
  summary: key,
  output: null,
  state: 'ok',
  edits: null,
  writeContent: null,
  todos: null,
  durationMs: null,
  agentMeta: null,
});
const items: TimelineItem[] = [
  { kind: 'user', key: 'u', text: '问题', images: [] },
  tool('t-1'),
  tool('t-2'),
];

let container: HTMLDivElement;
let root: Root;

async function clickRow(key: string) {
  const button = container.querySelector<HTMLButtonElement>(`[data-nav-key="${key}"] button`);
  expect(button).not.toBeNull();
  await act(async () => button?.click());
}

beforeEach(async () => {
  geometry.compact = true;
  geometry.bottom = 220;
  geometry.measured = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const key = this.dataset.navKey;
    if (key) geometry.measured.push(key);
    const top = key === 't-2' ? 160 : 100;
    const bottom = key === 't-2' ? geometry.bottom : 160;
    return new DOMRect(0, top, 400, bottom - top);
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(MessageTimeline, {
        items,
        busy: false,
        running: false,
        virtualize: false,
        emptyTitle: 'CodeKiln',
      })
    )
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('MessageTimeline 折叠前测量', () => {
  const render = (running: boolean) =>
    act(async () =>
      root.render(
        createElement(MessageTimeline, {
          items: [...items],
          busy: false,
          running,
          virtualize: false,
          emptyTitle: 'CodeKiln',
        })
      )
    );

  it('挂载和普通正文重投影不读取任何折叠行的布局', async () => {
    await render(false);
    await render(false);
    expect(geometry.measured).toEqual([]);
  });

  it('自动成组仅按需测量仍在旧 DOM 中的跨度，采用最新高度', async () => {
    geometry.compact = false;
    await render(true);
    expect(container.querySelector('[data-nav-key="t-2"]')).not.toBeNull();
    geometry.measured = [];
    geometry.bottom = 340;
    geometry.compact = true;
    await render(false);
    const group = container.querySelector<HTMLElement>('[data-nav-key="group-t-1"]');
    expect(group?.getAttribute('data-fold-collapse')).toBe('toggle');
    expect(group?.style.getPropertyValue('--fold-from')).toBe('240px');
    expect(geometry.measured).not.toContain('u');
    expect(geometry.measured).toContain('t-2');
  });

  it('行高变化后再收起工具组，使用点击时的新跨度而非上次 commit 的缓存', async () => {
    await clickRow('group-t-1');
    expect(container.querySelector('[data-nav-key="t-2"]')).not.toBeNull();
    // 模拟图片/字体加载或 resize：DOM 高度变化，但没有 folded 更新。
    geometry.bottom = 340;
    await clickRow('group-t-1');
    const group = container.querySelector<HTMLElement>('[data-nav-key="group-t-1"]');
    expect(group?.getAttribute('data-fold-collapse')).toBe('toggle');
    expect(group?.style.getPropertyValue('--fold-from')).toBe('240px');
    expect(container.querySelector('[data-nav-key="t-2"]')).toBeNull();
  });

  it('轮次收起也在更新状态之前同步测量仍在 DOM 内的子行', async () => {
    await clickRow('group-t-1');
    geometry.measured = [];
    geometry.bottom = 340;
    await clickRow('u');
    expect(geometry.measured).toContain('t-2');
    expect(container.querySelector('[data-nav-key="t-2"]')).toBeNull();
  });
});
