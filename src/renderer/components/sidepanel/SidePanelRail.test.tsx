// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  activeId: 'conv-1' as string | null,
  sideOpen: false,
  conversations: {
    'conv-1': {
      id: 'conv-1',
      projectId: 'proj-1',
      status: 'idle',
      backgroundTasks: [{ taskId: 't1', status: 'running' }],
    },
  } as Record<
    string,
    {
      id: string;
      projectId: string;
      status: string;
      backgroundTasks?: { taskId: string; status: string }[];
    }
  >,
  projects: [{ id: 'proj-1', path: '/repo', kind: 'local' }] as {
    id: string;
    path: string;
    kind?: string;
  }[],
  designEnabled: true,
  designListing: null as { sessionId: string; cwd: string; paths: string[] } | null,
  gitStatus: vi.fn(),
  addSidePanelFiles: vi.fn(),
  addSidePanelChanges: vi.fn(),
  focusOrAddSidePanelTerminal: vi.fn(),
  focusOrAddSidePanelBrowser: vi.fn(),
  addSidePanelMobileDevices: vi.fn(),
  addSidePanelBtw: vi.fn(),
  addSidePanelContext: vi.fn(),
  addSidePanelMemory: vi.fn(),
  openSidePanelPluginView: vi.fn(),
}));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (
    sel: (s: { activeId: typeof h.activeId; conversations: typeof h.conversations }) => unknown
  ) => sel({ activeId: h.activeId, conversations: h.conversations }),
}));
vi.mock('@/stores/sidePanel', () => ({
  useSidePanelStore: (
    sel: (s: { uiByConversation: Record<string, { open: boolean }> }) => unknown
  ) => sel({ uiByConversation: h.activeId ? { [h.activeId]: { open: h.sideOpen } } : {} }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (
    sel: (s: { projects: typeof h.projects; designEnabled: boolean }) => unknown
  ) => sel({ projects: h.projects, designEnabled: h.designEnabled }),
}));
vi.mock('@/features/design/host/activity-route', () => ({
  viewedDesignSessionId: (_convs: unknown, id: string | null) => id ?? undefined,
}));
vi.mock('@/features/design/vetta/src/vetd/design-listing', () => ({
  subscribeDesignListing: () => () => {},
  getDesignListing: () => h.designListing,
}));
vi.mock('@/plugins/viewBridge', () => ({ usePluginViews: () => [] }));
vi.mock('@/lib/sidePanelDock', () => ({
  addSidePanelFiles: h.addSidePanelFiles,
  addSidePanelChanges: h.addSidePanelChanges,
  focusOrAddSidePanelTerminal: h.focusOrAddSidePanelTerminal,
  focusOrAddSidePanelBrowser: h.focusOrAddSidePanelBrowser,
  addSidePanelMobileDevices: h.addSidePanelMobileDevices,
  addSidePanelBtw: h.addSidePanelBtw,
  addSidePanelContext: h.addSidePanelContext,
  addSidePanelMemory: h.addSidePanelMemory,
  openSidePanelPluginView: h.openSidePanelPluginView,
}));

import { SidePanelRail } from './SidePanelRail';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  h.activeId = 'conv-1';
  h.sideOpen = false;
  h.designEnabled = true;
  h.designListing = null;
  h.gitStatus.mockResolvedValue({
    ok: true,
    branch: 'main',
    head: 'abc',
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [{ path: 'a.ts', status: 'modified' }],
    unstaged: [
      { path: 'a.ts', status: 'modified' },
      { path: 'b.ts', status: 'untracked' },
    ],
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { git: { status: h.gitStatus } },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('SidePanelRail', () => {
  it('renders quick entries with Git & task badges when side panel is collapsed and opens panels on click', async () => {
    await act(async () => {
      root.render(<SidePanelRail />);
    });

    const rail = container.querySelector('[data-slot="side-panel-rail"]');
    expect(rail).not.toBeNull();

    const changesBtn = rail?.querySelector('button[aria-label="Changes"]') as HTMLButtonElement;
    const filesBtn = rail?.querySelector('button[aria-label="Files"]') as HTMLButtonElement;
    const terminalBtn = rail?.querySelector('button[aria-label="Terminal"]') as HTMLButtonElement;
    const browserBtn = rail?.querySelector('button[aria-label="Browser"]') as HTMLButtonElement;

    expect(changesBtn.querySelector('[data-rail-badge="warning"]')?.textContent).toBe('2');
    expect(terminalBtn.querySelector('[data-rail-badge="info"]')?.textContent).toBe('1');
    expect(rail?.querySelector('button[aria-label="Open canvas"]')).toBeNull();

    act(() => {
      filesBtn.click();
      changesBtn.click();
      terminalBtn.click();
      browserBtn.click();
    });
    expect(h.addSidePanelFiles).toHaveBeenCalledOnce();
    expect(h.addSidePanelChanges).toHaveBeenCalledOnce();
    expect(h.focusOrAddSidePanelTerminal).toHaveBeenCalledOnce();
    expect(h.focusOrAddSidePanelBrowser).toHaveBeenCalledOnce();
  });

  it('hides completely when the side panel is expanded', async () => {
    h.sideOpen = true;
    await act(async () => {
      root.render(<SidePanelRail />);
    });
    expect(container.querySelector('[data-slot="side-panel-rail"]')).toBeNull();
    expect(h.gitStatus).not.toHaveBeenCalled();
  });

  it('dynamically reveals the design canvas button when the workspace has a .vetd design', async () => {
    h.designListing = {
      sessionId: 'conv-1',
      cwd: '/repo',
      paths: ['/repo/designs/home.vetd'],
    };
    await act(async () => {
      root.render(<SidePanelRail />);
    });
    const designBtn = container.querySelector('button[aria-label="Open canvas"]');
    expect(designBtn).not.toBeNull();
    expect(designBtn?.getAttribute('title')).toBe('designs/home.vetd');
  });
});
