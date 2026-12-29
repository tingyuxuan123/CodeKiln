import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Conversation } from '@/stores/sessions';
import { useSwarmStore } from '@/stores/swarm';
import { DeliveryReviewFooter } from './DeliveryReviewFooter';

const mock = vi.hoisted(() => ({
  state: { activeId: 'parent', conversations: {} as Record<string, Conversation> },
  deviceBlocked: false,
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: Object.assign(
    (select: (s: typeof mock.state) => unknown) => select(mock.state),
    {
      getState: () => mock.state,
    }
  ),
}));
vi.mock('@/stores/deviceAccess', () => ({
  usePendingDeviceAccess: () => mock.deviceBlocked,
  hasPendingDeviceAccess: () => mock.deviceBlocked,
}));
vi.mock('@/stores/settings', () => ({ useSettingsStore: () => true }));
vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (s: string, args?: { count: number }) => s.replace('{{count}}', String(args?.count)),
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  mock.deviceBlocked = false;
  mock.state.activeId = 'parent';
  useSwarmStore.getState().reset();
});

it('keeps delivery details collapsed and scoped to the live handoff, with a guarded one-click continuation', async () => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const working = {
    revision: 5,
    todos: [
      { id: 'a', status: 'open', before_delivery: true, body: 'Check the landing' },
      { id: 'b', status: 'done', before_delivery: true, body: 'Already done' },
      { id: 'c', status: 'open', before_delivery: false, body: 'Other work' },
      { id: 'd', status: 'dropped', before_delivery: true, body: 'Removed' },
      { id: 'e', status: 'open', before_delivery: true, body: 'Check the browser' },
      { id: 'old', status: 'open', before_delivery: true, body: 'Unrelated previous request' },
    ],
  };
  const parent = {
    id: 'parent',
    started: true,
    status: 'idle',
    deliveryReview: { turnId: 'turn', revision: 5 },
    messages: [
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Result' }] },
    ],
    occupancy: { autonomous: { working, deliveryTodoIds: ['a', 'e'] } },
  } as Conversation;
  mock.state.conversations.parent = parent;
  const host = dom.document.getElementById('root') as unknown as HTMLElement;
  const root = createRoot(host);
  const pending = Promise.withResolvers<string | null>();
  const onContinue = vi.fn(() => pending.promise);
  const render = () =>
    act(async () =>
      root.render(createElement(DeliveryReviewFooter, { conversationId: 'parent', onContinue }))
    );
  try {
    await render();
    expect(host.textContent).toContain('2');
    expect(host.textContent).not.toContain('Check the landing');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>('[aria-expanded]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect([...host.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Check the landing',
      'Check the browser',
    ]);
    expect(onContinue).not.toHaveBeenCalled();
    const button = host.querySelector<HTMLButtonElement>('button:not([aria-expanded])')!;
    mock.state.activeId = 'elsewhere';
    await act(async () => button.click());
    mock.state.activeId = 'parent';
    mock.deviceBlocked = true;
    await act(async () => button.click());
    mock.deviceBlocked = false;
    parent.status = 'running';
    await act(async () => button.click());
    parent.status = 'idle';
    expect(onContinue).not.toHaveBeenCalled();
    await act(async () => {
      button.click();
      button.click();
    });
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onContinue).toHaveBeenCalledWith(expect.not.stringContaining('Check the landing'));
    await act(async () => pending.resolve(null));
    working.revision++;
    await render();
    expect(host.textContent).toBe('');
    working.revision--;
    parent.deliveryReview = undefined;
    await render();
    expect(host.textContent).toBe('');
  } finally {
    await act(async () => root.unmount());
  }
});
