// @vitest-environment happy-dom
import { DndContext } from '@dnd-kit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { formatBinding } from '@/lib/keybindings';
import { Sidebar } from './Sidebar';

const bodyRender = vi.hoisted(() => vi.fn());
vi.mock('@/stores/sessions/sidebarDirectory', async (load) => {
  const actual = await load<typeof import('@/stores/sessions/sidebarDirectory')>();
  return {
    ...actual,
    sidebarViewOrder: (...args: Parameters<typeof actual.sidebarViewOrder>) => {
      bodyRender();
      return actual.sidebarViewOrder(...args);
    },
  };
});
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (text: string) => text, locale: 'en' }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (s: unknown) => unknown) =>
    select({
      projects: [{ id: 's', name: 'Scratch', kind: 'scratch', path: '/scratch' }],
      projectGroups: [],
      keybindings: {},
    }),
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (select: (s: unknown) => unknown) =>
    select({
      order: ['a'],
      conversations: {
        a: { id: 'a', title: 'Sample', projectId: 's', createdAt: 1, messages: [] },
      },
      worktreeStatuses: {},
      refreshWorktreeStatuses: vi.fn(),
    }),
}));

it('修饰键仅切换快捷键角标，松开、失焦和隐藏时复位', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { env: { platform: 'darwin' } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const mod = (type: string, pressed: boolean) =>
    act(async () => {
      window.dispatchEvent(
        new KeyboardEvent(type, { key: 'Meta', metaKey: pressed, ctrlKey: pressed })
      );
    });
  const badge = () => container.textContent?.includes(formatBinding('mod+1'));
  try {
    await act(async () =>
      root.render(
        <DndContext>
          <Sidebar
            collapsed={false}
            view="conversations"
            onViewChange={vi.fn()}
            extensionsActive={false}
            onToggleExtensions={vi.fn()}
            onOpenChat={vi.fn()}
          />
        </DndContext>
      )
    );
    expect(container.textContent).toContain('Sample');
    bodyRender.mockClear();
    expect(badge()).toBe(false);
    await mod('keydown', true);
    expect(badge()).toBe(true);
    await mod('keyup', false);
    expect(badge()).toBe(false);
    await mod('keydown', true);
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(badge()).toBe(false);
    await mod('keydown', true);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(badge()).toBe(false);
    expect(bodyRender).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
