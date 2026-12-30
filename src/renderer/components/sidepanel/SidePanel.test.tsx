// @vitest-environment happy-dom
import { act, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getPinnedDockIds, pinSidePanelDock } from '@/lib/sidePanelDock';
import { SessionActivityAttributes } from '@/plugins/SessionActivityAttributes';
import { type Conversation, useSessionsStore } from '@/stores/sessions';
import { patchConversation } from '@/stores/sessions/directoryRevision';
import { emptyProjection } from '@/stores/sessions/reducer';
import { SidePanel } from './SidePanel';

const h = vi.hoisted(() => {
  const events = new EventTarget();
  const listen = (event: string) => (update: () => void) => {
    events.addEventListener(event, update);
    return { dispose: () => events.removeEventListener(event, update) };
  };
  return {
    events,
    cleanup: vi.fn(),
    remove: vi.fn(),
    renderDock: vi.fn(),
    api: {
      isActive: true,
      isVisible: true,
      onDidActiveChange: listen('active'),
      onDidVisibilityChange: listen('visible'),
    },
  };
});

vi.mock('dockview-react', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    themeLight: 'light',
    themeDark: 'dark',
    DockviewReact: ({
      components,
      theme,
      onReady,
      rightHeaderActionsComponent: Header,
    }: {
      components: Record<
        string,
        ComponentType<{ api: typeof h.api; params: { conversationId: string; projectId: string } }>
      >;
      theme: string;
      onReady: (event: { api: object }) => void;
      rightHeaderActionsComponent: ComponentType;
    }) => {
      const ready = useRef(onReady);
      useEffect(() => {
        let remove: ((panel: { id: string }) => void) | undefined;
        const api = {
          panels: [],
          onDidLayoutChange: () => ({ dispose: vi.fn() }),
          onDidRemovePanel: (fn: typeof remove) => {
            remove = fn;
            return { dispose: vi.fn() };
          },
        };
        ready.current({ api });
        return () => {
          h.cleanup();
          for (const id of ['terminal', 'browser:one', 'btw:two']) remove?.({ id });
        };
      }, []);
      h.renderDock();
      const params = { conversationId: 'a', projectId: 'p' };
      return (
        <div data-theme={theme}>
          <Header />
          <components.changes api={h.api} params={params} />
          <components.browser api={h.api} params={params} />
        </div>
      );
    },
  };
});
vi.mock('@/stores/sessions', async () => {
  const { create } = await import('zustand');
  return {
    useSessionsStore: create(() => ({
      activeId: 'a',
      conversations: Object.fromEntries(Array.from('abcdefg', (id) => [id, { projectId: 'p' }])),
      disposeBtwConversation: h.remove,
    })),
  };
});
vi.mock('@/stores/settings', () => ({}));
vi.mock('@/stores/sidePanel', () => {
  const state = {
    uiByConversation: Object.fromEntries(
      Array.from('abcdefg', (id) => [id, { open: id !== 'g', expanded: id === 'a' }])
    ),
    layouts: {},
    fullscreen: false,
    forgetConversation: vi.fn(),
  };
  return {
    useSidePanelStore: Object.assign((select: (value: typeof state) => unknown) => select(state), {
      getState: () => state,
    }),
    isSidePanelExpanded: (ui: { expanded?: boolean }) => Boolean(ui.expanded),
  };
});
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/design/mounts/useDesignCwd', () => ({ useDesignCwd: () => undefined }));
vi.mock('@/features/design/host/registry', () => ({ useDesignRegistry: () => false }));
vi.mock('@/features/design/mounts/DesignPanel', () => ({}));
vi.mock('@/features/design/mounts/DesignWindowControls', () => ({}));
vi.mock('@/features/devices/devices-pane', () => ({}));
vi.mock('@/components/extensions/PluginAuthoringPane', () => ({}));
vi.mock('@/components/swarm/SwarmSidePanel', () => ({}));
vi.mock('@/plugins/PluginView', () => ({}));
vi.mock('@/plugins/viewBridge', () => ({ usePluginViews: () => [] }));
vi.mock('@/lib/terminalRegistry', () => ({ releaseTerminal: h.remove }));
vi.mock('./GitWorkbench', () => ({ GitWorkbench: () => null, useOpenGitTab: () => undefined }));
vi.mock('./ChangesView', () => ({
  ChangesView: ({ visible }: { visible: boolean }) => <div data-changes={visible} />,
}));
vi.mock('./BrowserView', () => ({
  BrowserView: ({ active }: { active: boolean }) => <div data-browser={active} />,
}));
vi.mock('./BtwView', () => ({}));
vi.mock('./FilesView', () => ({}));
vi.mock('./ContextSideView', () => ({}));
vi.mock('./FileCitationView', () => ({ FileCitationView: () => null }));
vi.mock('./TurnDiffView', () => ({ TurnDiffPanel: () => null }));
vi.mock('./MemorySideView', () => ({}));
vi.mock('./SubagentSessionView', () => ({}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', {
    browser: {
      onReveal: () => () => {},
      onTabClosed: () => () => {},
      restoreTabs: vi.fn(),
      closeTab: h.remove,
    },
    terminal: { dispose: h.remove },
  });
  h.remove.mockClear();
  h.cleanup.mockClear();
  useSessionsStore.setState({ activeId: 'a' });
  h.api.isActive = true;
  h.api.isVisible = true;
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.documentElement.classList.remove('dark');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('正文更新不重扫活动状态和面板，切换更新主题，删除才释放对应面板', () => {
  const original = useSessionsStore.getState().conversations;
  const row = {
    ...emptyProjection,
    projectId: 'p',
    title: 'Test',
    started: true,
    spawning: false,
    createdAt: 1,
  };
  let scans = 0;
  const before = new Proxy<Record<string, Conversation>>(
    {
      a: { ...row, id: 'a' },
      b: {
        ...row,
        id: 'b',
        get status() {
          scans++;
          return 'running' as const;
        },
      },
    },
    {
      ownKeys(target) {
        scans++;
        return Reflect.ownKeys(target);
      },
    }
  );
  useSessionsStore.setState({ conversations: before });
  const release = pinSidePanelDock('b');
  const { dataset } = document.documentElement;
  try {
    act(() =>
      root.render(
        <>
          <SessionActivityAttributes />
          <SidePanel width={450} />
        </>
      )
    );
    expect(dataset.ensoSession).toBe('waiting');
    expect(dataset.ensoActivity).toBe('running');
    const next = patchConversation(before, 'a', {
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'more' }] }],
    });
    scans = 0;
    act(() => useSessionsStore.setState({ conversations: next }));
    expect(scans).toBe(0);
    expect(getPinnedDockIds().has('b')).toBe(true);
    act(() => useSessionsStore.setState({ activeId: 'b' }));
    expect(dataset.ensoSession).toBe('running');
    act(() => useSessionsStore.setState({ activeId: 'a', conversations: { a: next.a } }));
    expect(dataset.ensoActivity).toBe('waiting');
    expect(getPinnedDockIds().has('b')).toBe(false);
  } finally {
    act(() => root.render(null));
    release();
    useSessionsStore.setState({ conversations: original, activeId: 'a' });
  }
});

it('关闭时不挂载，打开六个会话只留下五个；卸载先解绑，不能模拟用户关标签', async () => {
  act(() => useSessionsStore.setState({ activeId: 'g' }));
  await act(async () => root.render(<SidePanel width={450} />));
  expect(container.querySelectorAll('[data-theme]')).toHaveLength(0);
  let release!: () => void;
  act(() => {
    release = pinSidePanelDock('a');
  });
  for (const activeId of 'abcdef') act(() => useSessionsStore.setState({ activeId }));
  expect(container.querySelectorAll('[data-theme]')).toHaveLength(5);
  expect(h.cleanup).toHaveBeenCalledOnce();
  expect(h.remove).not.toHaveBeenCalled();
  act(() => useSessionsStore.setState({ activeId: 'a' }));
  expect(h.cleanup).toHaveBeenCalledOnce();
  act(() => release());
});

it('工作区、会话及 dockview 标签可见且激活时才启动浏览器和 Git', () => {
  const check = (visible: boolean) => {
    expect(container.querySelector('[data-changes]')?.getAttribute('data-changes')).toBe(
      String(visible)
    );
    expect(container.querySelector('[data-browser]')?.getAttribute('data-browser')).toBe(
      String(visible)
    );
  };
  act(() => root.render(<SidePanel width={450} />));
  check(true);
  h.api.isActive = false;
  act(() => {
    h.events.dispatchEvent(new Event('active'));
  });
  check(false);
  h.api.isActive = true;
  h.api.isVisible = false;
  act(() => {
    h.events.dispatchEvent(new Event('active'));
  });
  check(false);
  h.api.isVisible = true;
  act(() => {
    h.events.dispatchEvent(new Event('visible'));
  });
  check(true);
  act(() => root.render(<SidePanel width={450} workspaceHidden />));
  check(false);
  act(() => root.render(<SidePanel width={450} />));
  check(true);
  act(() => useSessionsStore.setState({ activeId: 'b' }));
  check(false);
});

it('宽度变化不重绘 Dock，各标题栏保留自己的展开状态', () => {
  act(() => root.render(<SidePanel width={450} />));
  act(() => useSessionsStore.setState({ activeId: 'b' }));
  expect(container.querySelectorAll('[aria-label="Restore side panel width"]')).toHaveLength(1);
  expect(container.querySelectorAll('[aria-label="Widen side panel"]')).toHaveLength(1);
  h.renderDock.mockClear();
  act(() => root.render(<SidePanel width={500} />));
  expect(h.renderDock).not.toHaveBeenCalled();
});

it('同一窗口的多个 Dock 共享主题观察，明暗变化同步到所有 Dock', async () => {
  const observe = vi.spyOn(MutationObserver.prototype, 'observe');
  act(() => root.render(<SidePanel width={450} />));
  act(() => useSessionsStore.setState({ activeId: 'b' }));
  expect(observe.mock.calls.filter(([target]) => target === document.documentElement)).toHaveLength(
    1
  );
  await act(async () => {
    document.documentElement.classList.add('dark');
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(container.querySelectorAll('[data-theme="dark"]')).toHaveLength(2);
});
