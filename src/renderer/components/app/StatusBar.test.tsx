import { parseHTML } from 'linkedom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusBar } from './StatusBar';
import type { StatusBarConversation } from './statusBarSummary';

const state = vi.hoisted(() => ({
  conversations: {} as Record<string, StatusBarConversation>,
}));
vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, args?: { count: number }) =>
      key.replace('{{count}}', String(args?.count ?? '')),
  }),
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (select: (value: typeof state) => unknown) => select(state),
}));

const render = () => parseHTML(renderToStaticMarkup(createElement(StatusBar))).document;

beforeEach(() => {
  state.conversations = {};
});

describe('图标轨上的紧凑工作台状态', () => {
  it('本机空闲时不渲染状态占位或静态宣传文案', () => {
    expect(renderToStaticMarkup(createElement(StatusBar))).toBe('');
  });

  it('同时保留全局待处理和运行中计数，不再占用全宽页脚', () => {
    state.conversations = {
      a: { status: 'running' },
      b: { spawning: true },
      c: { status: 'running', pendingApprovals: [{}] },
    };
    const document = render();
    expect(document.querySelector('footer')).toBeNull();
    expect(document.querySelector('[data-slot="status-bar"]')).toBeNull();
    expect(document.querySelector('[data-slot="workbench-status"]')).not.toBeNull();
    expect(document.querySelector('[data-status="waiting"]')?.textContent).toBe('1');
    expect(document.querySelector('[data-status="running"]')?.textContent).toBe('2');
  });

  it('后台计数明确属于本机', () => {
    state.conversations = { a: { status: 'running' } };
    expect(render().querySelector('[data-status="running"]')?.getAttribute('aria-label')).toBe(
      'This computer · 1 running'
    );
  });

  it('大数量视觉封顶但保留完整可访问描述', () => {
    state.conversations = Object.fromEntries(
      Array.from({ length: 120 }, (_, index) => [index, { status: 'running' }])
    );
    const running = render().querySelector('[data-status="running"]');
    expect(running?.textContent).toBe('99+');
    expect(running?.getAttribute('aria-label')).toBe('This computer · 120 running');
  });
});
