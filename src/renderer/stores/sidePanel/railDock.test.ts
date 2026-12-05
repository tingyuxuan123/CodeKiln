import type { DockviewApi } from 'dockview-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addSidePanelChanges,
  addSidePanelFiles,
  bindSidePanelDock,
  disposeConversationResources,
  focusOrAddSidePanelBrowser,
  focusOrAddSidePanelTerminal,
} from '@/lib/sidePanelDock';

const mocks = vi.hoisted(() => ({
  sessions: {
    conversations: { c1: { projectId: 'p1' } } as Record<string, { projectId: string }>,
    activeId: 'c1',
  },
  ensureOpen: vi.fn(),
  forgetConversation: vi.fn(),
  releaseTerminal: vi.fn(),
}));

vi.mock('@/stores/sessions', () => ({ useSessionsStore: { getState: () => mocks.sessions } }));
vi.mock('@/stores/sidePanel', () => ({ useSidePanelStore: { getState: () => mocks } }));
vi.mock('@/lib/terminalRegistry', () => ({ releaseTerminal: mocks.releaseTerminal }));

function createDock() {
  const panels: {
    id: string;
    component: string;
    title?: string;
    focus: ReturnType<typeof vi.fn>;
    api: { close: ReturnType<typeof vi.fn>; getParameters: () => unknown };
  }[] = [];
  const addPanel = vi.fn(
    (options: { id: string; component: string; title?: string; params?: unknown }) => {
      panels.push({
        ...options,
        focus: vi.fn(),
        api: { close: vi.fn(), getParameters: () => options.params },
      });
    }
  );
  return {
    panels,
    addPanel,
    getPanel: (id: string) => panels.find((p) => p.id === id),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.activeId = 'c1';
  mocks.sessions.conversations = { c1: { projectId: 'p1' } };
  vi.stubGlobal('window', {
    electronAPI: { terminal: { dispose: vi.fn() }, browser: { closeSession: vi.fn() } },
  });
});

afterEach(() => {
  disposeConversationResources('c1');
  vi.unstubAllGlobals();
});

describe('sidePanelDock rail openers', () => {
  it('focuses an existing terminal or browser tab instead of duplicating on repeated rail clicks', () => {
    const dock = createDock();
    bindSidePanelDock('c1', dock as unknown as DockviewApi);

    focusOrAddSidePanelTerminal({ title: '终端' });
    expect(dock.addPanel).toHaveBeenCalledTimes(1);
    expect(dock.panels[0].component).toBe('terminal');
    expect(dock.panels[0].title).toBe('终端');

    focusOrAddSidePanelTerminal({ title: '终端' });
    expect(dock.addPanel).toHaveBeenCalledTimes(1);
    expect(dock.panels[0].focus).toHaveBeenCalledOnce();

    focusOrAddSidePanelBrowser({ title: '浏览器' });
    expect(dock.addPanel).toHaveBeenCalledTimes(2);
    expect(dock.panels[1].component).toBe('browser');

    focusOrAddSidePanelBrowser({ title: '浏览器' });
    expect(dock.addPanel).toHaveBeenCalledTimes(2);
    expect(dock.panels[1].focus).toHaveBeenCalledOnce();
  });

  it('queues rail opens until dock mounts when triggered before onReady', async () => {
    addSidePanelChanges({ title: '改动' });
    addSidePanelFiles({ title: '文件' });
    expect(mocks.ensureOpen).toHaveBeenCalled();

    const dock = createDock();
    bindSidePanelDock('c1', dock as unknown as DockviewApi);
    await Promise.resolve();

    expect(dock.panels.map((p) => p.component)).toEqual(['changes', 'files']);
  });
});
