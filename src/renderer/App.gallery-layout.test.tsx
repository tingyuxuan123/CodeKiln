// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDesignRegistry } from '@/features/design/host/registry';
import { openStudioProject } from '@/features/design/host/studio-host';
import { GALLERY_VIEW_ID } from '@/features/design/vetta/src/tab-ids';
import { useImageStudioStore } from '@/features/imageStudio/store';
import { IS_MAC } from '@/lib/keybindings';
import { useSessionsStore } from '@/stores/sessions';
import { useSettingsStore } from '@/stores/settings';
import { useSidebarStore } from '@/stores/sidebar';
import { useSidePanelStore } from '@/stores/sidePanel';
import App from './App';

/**
 * 设计画廊是全屏接管：进入后不能继续占用聊天项目侧栏（约 264px）和它的拖拽手柄，
 * 退出画廊必须回到进入前的侧栏宽度与折叠偏好。只验证 App 的布局路由，
 * 侧栏 / 聊天 / 画廊内部各自被替换成标记，避免把无关的重型 UI 拖进这个测试。
 */
const shell = vi.hoisted(() => {
  /**
   * 只提供水合所需的空设置；其余 IPC 一律是可调用占位，避免副作用真的跑到主进程。
   * settings / sessions store 在 import 阶段就读 sourceAuthority，桩必须先装好。
   */
  const placeholder: unknown = new Proxy(() => {}, {
    get: (_target, key) => {
      // 被当成 Promise 用时立即以 undefined 兑现，.then(...).catch(...) 也能继续链下去。
      if (key === 'then')
        return (resolve: (value: unknown) => void) => {
          resolve?.(undefined);
          return placeholder;
        };
      if (key === 'catch' || key === 'finally') return () => placeholder;
      return placeholder;
    },
    apply: () => placeholder,
  });
  /** 已知字段用真实回包，其余字段递归落到占位，避免缺一个方法就整棵渲染失败。 */
  const withFallback = (target: object): unknown =>
    new Proxy(target, {
      get: (inner, key) => {
        if (key === 'then') return undefined;
        const own = Reflect.get(inner, key);
        if (own === undefined) return placeholder;
        return typeof own === 'object' && own !== null && !Array.isArray(own)
          ? withFallback(own)
          : own;
      },
    });
  const openWindow = vi.fn(async () => ({ ok: true }));
  const api = withFallback({
    design: { resolveRoot: async (ref: unknown) => ({ ok: true, root: { ref, path: '/p' } }) },
    designWindow: { open: openWindow },
    env: { platform: 'darwin' },
    browser: { listSearchableTabs: async () => [] },
    sshConnections: { list: async () => [] },
    settings: { read: async () => ({}), writeKey: async () => true },
    sourceAuthority: {
      read: async () => ({ projects: [], conversations: [] }),
      onChanged: () => () => {},
    },
  });
  (window as unknown as { electronAPI: unknown }).electronAPI = api;
  return {
    openWindow,
    search: vi.fn(),
    sidebar: { width: undefined as number | undefined, collapsed: false, mounts: 0 },
    mark: (slot: string) => () => <div data-slot={slot} />,
  };
});

vi.mock('@/components/chat/Sidebar', () => ({
  Sidebar: (props: {
    width?: number;
    collapsed: boolean;
    workspaceLinks?: React.ReactNode;
    navigationFooter?: React.ReactNode;
    onToggleExtensions: () => void;
  }) => {
    shell.sidebar = {
      width: props.width,
      collapsed: props.collapsed,
      mounts: shell.sidebar.mounts + 1,
    };
    return (
      <div data-slot="project-sidebar">
        {props.workspaceLinks}
        <button type="button" data-slot="extensions-nav" onClick={props.onToggleExtensions} />
        {props.navigationFooter}
      </div>
    );
  },
}));
vi.mock('@/components/chat/ChatView', () => ({
  ChatView: ({ windowDragRegion }: { windowDragRegion?: boolean }) => (
    <div data-slot="chat-view" data-window-drag-region={windowDragRegion ? '' : undefined} />
  ),
}));
vi.mock('@/components/sidepanel/SidePanel', () => ({
  SidePanel: shell.mark('side-panel'),
}));
vi.mock('@/components/app/StatusBar', () => ({ StatusBar: shell.mark('status-bar') }));
vi.mock('@/components/app/TitleBar', () => ({
  TitleBar: ({
    alignTrafficLights,
    leading,
    actions,
  }: {
    alignTrafficLights?: boolean;
    leading?: React.ReactNode;
    actions?: React.ReactNode;
  }) => (
    <div data-slot="title-bar" data-align-traffic-lights={alignTrafficLights ? '' : undefined}>
      {leading}
      {actions}
    </div>
  ),
}));
vi.mock('@/components/app/BackgroundLayer', () => ({ BackgroundLayer: () => null }));
vi.mock('@/components/app/UpdateRailItem', () => ({ UpdateRailItem: shell.mark('update-rail') }));
vi.mock('@/components/extensions/ExtensionsPage', () => ({
  ExtensionsPage: shell.mark('extensions-page'),
}));
vi.mock('@/components/oauth/OauthCredentialBootstrap', () => ({
  OauthCredentialBootstrap: () => null,
}));
vi.mock('@/components/onboarding/Onboarding', () => ({ Onboarding: () => null }));
vi.mock('@/components/search/WorkspaceSearchDialog', async (original) => {
  const { WorkspaceSearchDialog } =
    await original<typeof import('@/components/search/WorkspaceSearchDialog')>();
  return {
    WorkspaceSearchDialog: (props: React.ComponentProps<typeof WorkspaceSearchDialog>) => {
      shell.search(props.open);
      return <WorkspaceSearchDialog {...props} />;
    },
  };
});
vi.mock('@/features/imageStudio/ImageStudio', () => ({ ImageStudio: shell.mark('image-studio') }));
vi.mock('@/features/design/DesignRuntimeHost', () => ({ DesignRuntimeHost: () => null }));
vi.mock('@/features/design/DesignWindowRelay', () => ({ DesignWindowRelay: () => null }));
vi.mock('@/features/design/mounts/DesignGlobalSlots', () => ({ DesignGlobalSlots: () => null }));
vi.mock('@/features/design/mounts/DesignGallery', () => ({
  DesignGallery: shell.mark('design-gallery'),
  DesignGalleryHeader: () => null,
}));
vi.mock('@/features/design/studio/DesignWorkbench', () => ({
  DesignWorkbench: shell.mark('design-workbench'),
}));
vi.mock('@/plugins/PluginNotices', () => ({ PluginNotices: () => null }));
vi.mock('@/plugins/PluginThemeHost', () => ({ PluginThemeHost: () => null }));
vi.mock('@/plugins/PluginUiHost', () => ({ PluginUiHost: () => null }));
vi.mock('@/components/ui/toast', () => ({ ToastProvider: () => null, addToast: vi.fn() }));
vi.mock('@/components/ui/alert-dialog', () => {
  const Pass = () => null;
  return {
    AlertDialog: Pass,
    AlertDialogPopup: Pass,
    AlertDialogHeader: Pass,
    AlertDialogTitle: Pass,
    AlertDialogDescription: Pass,
    AlertDialogFooter: Pass,
    AlertDialogClose: Pass,
  };
});

let container: HTMLDivElement;
let root: Root;
const sidebarSlot = () => container.querySelector('[data-slot="project-sidebar"]');
/** Code 视图里唯一的分栏拖拽手柄；画廊不该保留它，否则右侧仍留一条可拖的 1px 缝。 */
const sidebarHandle = () => container.querySelector('[data-slot="resize-hit"]');
const gallery = () => container.querySelector('[data-slot="design-gallery"]');
const setGallery = (open: boolean) =>
  act(() => {
    useDesignRegistry.setState({ ui: { workspaceView: open ? GALLERY_VIEW_ID : null } });
  });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  shell.sidebar = { width: undefined, collapsed: false, mounts: 0 };
  localStorage.setItem('enso-sidebar-width', '264');
  localStorage.removeItem('enso-sidebar-collapsed');
  useSessionsStore.setState({ activeId: null });
  useSidePanelStore.setState({ uiByConversation: {}, fullscreen: false, lastWidth: 360 });
  useSidebarStore.setState({ collapsed: false, auto: false });
  useSettingsStore.setState({ workspaceLayout: 'classic' });
  useImageStudioStore.setState({ open: false });
  useDesignRegistry.setState({ contributions: [], ui: {}, canvasSessionId: null });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  useDesignRegistry.setState({ contributions: [], ui: {}, canvasSessionId: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountApp(): Promise<void> {
  await act(() => root.render(<App />));
}

describe('工作台分隔条', () => {
  const mouse = (type: string, x: number, target: EventTarget = document) =>
    act(() => {
      target.dispatchEvent(
        new MouseEvent(type, { bubbles: true, clientX: x, buttons: type === 'mouseup' ? 0 : 1 })
      );
    });

  it('左栏锁在 200，严格低于 100 才收起；回拉到 200 后继续跟手，松手不再响应', async () => {
    await mountApp();
    await mouse('mousedown', 264, sidebarHandle()!);
    await mouse('mousemove', 100);
    expect(shell.sidebar).toMatchObject({ width: 200, collapsed: false });
    await mouse('mousemove', 150);
    expect(shell.sidebar.width).toBe(200);
    await mouse('mousemove', 99);
    expect(useSidebarStore.getState()).toMatchObject({ collapsed: true, auto: false });
    await mouse('mousemove', 199);
    expect(shell.sidebar.collapsed).toBe(true);
    await mouse('mousemove', 200);
    expect(shell.sidebar).toMatchObject({ width: 200, collapsed: false });
    await mouse('mousemove', 236);
    await mouse('mouseup', 236);
    await mouse('mousemove', 40);
    expect(shell.sidebar).toMatchObject({ width: 236, collapsed: false });
    expect(localStorage.getItem('enso-sidebar-width')).toBe('236');
  });

  it('分栏模式一次快速拖过半宽并松手，保留手动折叠，按钮可再次展开', async () => {
    useSettingsStore.setState({ workspaceLayout: 'panes' });
    await mountApp();
    await mouse('mousedown', 264, sidebarHandle()!);
    await mouse('mousemove', 80);
    await mouse('mouseup', 80);
    await mouse('mousemove', 300);
    expect(localStorage.getItem('enso-sidebar-collapsed')).toBe('1');
    expect(sidebarHandle()).toBeNull();
    await act(() =>
      container.querySelector<HTMLButtonElement>('[data-slot="title-bar"] button')?.click()
    );
    expect(shell.sidebar).toMatchObject({ width: 200, collapsed: false });
  });

  async function startRightDrag(workspaceWidth = 1200) {
    useSessionsStore.setState({ activeId: 'a' });
    useSidePanelStore.setState({ uiByConversation: { a: { width: 360, open: true } } });
    await mountApp();
    const workspace = container.querySelector('[data-slot="workbench-main"]')!;
    Object.defineProperty(workspace, 'clientWidth', { value: workspaceWidth });
    // happy-dom 不做布局；App 会把动画中的左栏实测宽度换算成收展后的宽度。
    vi.spyOn(sidebarSlot()!.parentElement!, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 264, 800)
    );
    await mouse('mousedown', 640, workspace.querySelector('[data-slot="resize-hit"]')!);
  }

  const right = () => useSidePanelStore.getState().uiByConversation.a;

  it('右栏反向拖动，半宽 140 不收，回到 280 才展开，允许同一手势再次收起', async () => {
    await startRightDrag();
    await mouse('mousemove', 860);
    expect(right()).toMatchObject({ open: true, width: 280 });
    await mouse('mousemove', 861);
    expect(right().open).toBe(false);
    await mouse('mousemove', 721);
    expect(right().open).toBe(false);
    await mouse('mousemove', 694);
    expect(right()).toMatchObject({ open: true, width: 306 });
    await mouse('mousemove', 900);
    await mouse('mouseup', 900);
    await mouse('mousemove', 640);
    expect(right()).toMatchObject({ open: false, width: 280 });
    expect(useSidebarStore.getState().collapsed).toBe(false);
  });

  it('窄窗口按实际可用的最小宽度判定，不覆盖右栏宽度偏好', async () => {
    await startRightDrag(501); // 聊天区与手柄预留 361，面板只能显示 140。
    await mouse('mousemove', 710);
    expect(right().open).toBe(true);
    await mouse('mousemove', 711);
    expect(right().open).toBe(false);
    await mouse('mousemove', 640);
    await mouse('mouseup', 640);
    expect(right()).toMatchObject({ open: true, width: 360 });
  });

  it('拖动中切换会话不会把后续移动写到新会话', async () => {
    await startRightDrag();
    await act(() => useSessionsStore.setState({ activeId: 'b' }));
    await mouse('mousemove', 400);
    await mouse('mouseup', 400);
    expect(useSidePanelStore.getState().uiByConversation.b).toBeUndefined();
  });
});

describe('设计画廊占用整块工作区', () => {
  it('后台设计窗口懒建聊天不会把主窗口从画廊切回 Code', async () => {
    await mountApp();
    await setGallery(true);
    await act(() => useSessionsStore.setState({ activeId: 'background' }));
    expect(container.querySelector('[data-slot="design-gallery"]')).not.toBeNull();
  });
  it.each(['classic', 'panes'] as const)(
    '打开独立编辑器时保留画廊和原有侧栏布局，不挂内嵌工作台（%s）',
    async (workspaceLayout) => {
      useSettingsStore.setState({
        workspaceLayout,
        projects: [{ id: 'p', name: 'Project', path: '/p' }],
      });
      await mountApp();
      await setGallery(true);
      const original = { gallery: gallery(), sidebar: sidebarSlot(), handle: sidebarHandle() };
      expect(original.gallery).not.toBeNull();
      shell.openWindow.mockClear();
      await act(async () =>
        openStudioProject('/p', { target: 'design-studio', cwd: '/p', vetdPath: '/p/a.vetd' })
      );
      expect(shell.openWindow).toHaveBeenCalledExactlyOnceWith({
        projectId: 'p',
        launch: { kind: 'document', folder: 'root', name: 'a.vetd' },
      });
      expect(container.querySelector('[data-slot="design-workbench"]')).toBeNull();
      expect(gallery()).toBe(original.gallery);
      expect(sidebarSlot()).toBe(original.sidebar);
      expect(sidebarHandle()).toBe(original.handle);
    }
  );

  it('画廊打开时不渲染聊天项目侧栏，也不留侧栏拖拽手柄和留白', async () => {
    await mountApp();
    expect(sidebarSlot()).not.toBeNull();
    expect(shell.sidebar.width).toBe(264);

    await setGallery(true);
    expect(gallery()).not.toBeNull();
    expect(sidebarSlot()).toBeNull();
    expect(sidebarHandle()).toBeNull();
    // 图标轨继续承载全局状态，最底部不再保留独立状态栏。
    expect(container.querySelector('[data-slot="app-rail"]')).not.toBeNull();
    expect(
      container.querySelector('[data-slot="app-rail"] [data-slot="status-bar"]')
    ).not.toBeNull();
    expect(container.querySelectorAll('[data-slot="status-bar"]')).toHaveLength(1);
  });

  it('从画廊切回 Code 恢复原来的侧栏宽度和展开状态', async () => {
    await mountApp();
    const mountsBefore = shell.sidebar.mounts;
    await setGallery(true);
    expect(sidebarSlot()).toBeNull();

    await setGallery(false);
    expect(gallery()).toBeNull();
    expect(sidebarSlot()).not.toBeNull();
    expect(sidebarHandle()).not.toBeNull();
    expect(shell.sidebar.mounts).toBeGreaterThan(mountsBefore);
    expect(shell.sidebar).toMatchObject({ width: 264, collapsed: false });
  });

  it('原本折叠侧栏时，画廊同样不占位，返回后仍是折叠偏好', async () => {
    act(() => useSidebarStore.setState({ collapsed: true, auto: false }));
    await mountApp();
    expect(shell.sidebar.collapsed).toBe(true);
    // 折叠态本来就没有手柄，画廊不能把它“恢复”成展开。
    expect(sidebarHandle()).toBeNull();

    await setGallery(true);
    expect(sidebarSlot()).toBeNull();

    await setGallery(false);
    expect(shell.sidebar.collapsed).toBe(true);
    expect(shell.sidebar.width).toBeUndefined();
    expect(sidebarHandle()).toBeNull();
    expect(useSidebarStore.getState()).toMatchObject({ collapsed: true, auto: false });
  });

  it('画廊状态只由运行时路由决定，不改写持久化的侧栏折叠偏好', async () => {
    await mountApp();
    await setGallery(true);
    expect(useSidebarStore.getState().collapsed).toBe(false);
    await setGallery(false);
    expect(useSidebarStore.getState().collapsed).toBe(false);
    expect(localStorage.getItem('enso-sidebar-collapsed')).not.toBe('1');
  });
});

it('分栏模式切换图片、设计与扩展时，项目导航始终留在原位', async () => {
  useSettingsStore.setState({ workspaceLayout: 'panes' });
  await mountApp();
  const sidebar = sidebarSlot();
  const links = sidebar?.querySelector('[data-slot="workspace-links"]');
  expect(links).not.toBeNull();
  expect(container.querySelector('[data-rail-view="code"]')).toBeNull();

  for (const [selector, activeSlot] of [
    ['[data-rail-view="images"]', 'image-studio'],
    ['[data-rail-view="design"]', 'design-gallery'],
    ['[data-slot="extensions-nav"]', 'extensions-page'],
    ['[data-slot="extensions-nav"]', 'chat-view'],
  ]) {
    const destination = sidebar?.querySelector<HTMLButtonElement>(selector);
    expect(destination).not.toBeNull();
    await act(() => destination?.click());
    expect(container.querySelector('[data-workspace-layout="panes"]')).not.toBeNull();
    expect(sidebarSlot()).toBe(sidebar);
    expect(sidebar?.querySelector('[data-slot="workspace-links"]')).toBe(links);
    expect(container.querySelector(`[data-slot="${activeSlot}"]`)?.closest('.hidden')).toBeNull();
  }
});

it('分栏模式收起导航时不显示图标轨，可从左上角重新展开', async () => {
  useSettingsStore.setState({ workspaceLayout: 'panes' });
  await mountApp();
  const sidebar = sidebarSlot();
  const links = sidebar?.querySelector('[data-slot="workspace-links"]');
  expect(links).not.toBeNull();
  const chat = container.querySelector('[data-slot="chat-view"]');
  const toggle = container.querySelector<HTMLButtonElement>('[data-slot="title-bar"] button');
  const titleBar = toggle?.closest('[data-slot="title-bar"]');
  expect(chat?.hasAttribute('data-window-drag-region')).toBe(true);
  expect(toggle?.getAttribute('aria-pressed')).toBe('true');
  expect(titleBar?.hasAttribute('data-align-traffic-lights')).toBe(true);

  await act(() => toggle?.click());
  expect(toggle?.getAttribute('aria-pressed')).toBe('false');
  expect(titleBar?.hasAttribute('data-align-traffic-lights')).toBe(true);
  expect(container.querySelector('[data-slot="app-rail"]')).toBeNull();
  expect(container.querySelector('[data-slot="chat-view"]')).toBe(chat);
  expect(sidebarSlot()).toBe(sidebar);
  // 收起时内容仍在淡出，不能先切到经典布局的会话列表。
  expect(sidebar?.querySelector('[data-slot="workspace-links"]')).toBe(links);

  await act(() => toggle?.click());
  expect(toggle?.getAttribute('aria-pressed')).toBe('true');
  expect(sidebar?.querySelector('[data-slot="workspace-links"]')).not.toBeNull();
});

it('分栏布局把更新入口放在标题栏，折叠侧栏时保留同一个入口', async () => {
  useSettingsStore.setState({ workspaceLayout: 'panes' });
  await mountApp();
  const titleBar = container.querySelector('[data-slot="title-bar"]');
  const update = titleBar?.querySelector('[data-slot="update-rail"]');
  expect(update).not.toBeNull();
  expect(container.querySelectorAll('[data-slot="update-rail"]')).toHaveLength(1);
  expect(container.querySelector('[data-slot="status-bar"]')).toBeNull();

  await act(() => titleBar?.querySelector<HTMLButtonElement>('button[aria-pressed]')?.click());
  expect(titleBar?.querySelector('[data-slot="update-rail"]')).toBe(update);
});

it('仅在 macOS 分栏右面板打开时启用面板顶栏留白拖动', async () => {
  useSessionsStore.setState({ activeId: 'a' });
  useSidePanelStore.setState({ uiByConversation: { a: { width: 360, open: true } } });
  useSettingsStore.setState({ workspaceLayout: 'panes' });
  await mountApp();
  const panel = container.querySelector('[data-slot="side-panel"]')!;
  const dragEnabled = () => panel.closest('[data-side-panel-window-drag]') !== null;
  expect(dragEnabled()).toBe(true);
  await act(() => useSidePanelStore.getState().toggleOpen());
  expect(dragEnabled()).toBe(false);
  await act(() => useSidePanelStore.getState().toggleOpen());
  expect(dragEnabled()).toBe(true);
  await act(() => useSettingsStore.setState({ workspaceLayout: 'classic' }));
  expect(dragEnabled()).toBe(false);
});

it('经典布局保留独立标题栏，不把会话页签条当作窗口标题栏', async () => {
  await mountApp();
  expect(container.querySelector('[data-slot="chat-view"][data-window-drag-region]')).toBeNull();
  expect(
    container.querySelector('[data-slot="app-rail"] [data-slot="update-rail"]')
  ).not.toBeNull();
  expect(container.querySelectorAll('[data-slot="update-rail"]')).toHaveLength(1);
});

it('关闭时不挂载搜索，Mod+K 直接打开，Escape 卸载后重新打开为空查询', async () => {
  shell.search.mockClear();
  await mountApp();
  expect(shell.search).not.toHaveBeenCalled();
  const key = (key: string) =>
    act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          metaKey: IS_MAC && key === 'k',
          ctrlKey: !IS_MAC && key === 'k',
        })
      );
    });
  const input = () => document.querySelector<HTMLInputElement>('[role="dialog"] input');
  await key('k');
  expect(shell.search).toHaveBeenCalledWith(true);
  const first = input()!;
  expect(first.value).toBe('');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      first,
      'needle'
    );
    first.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(first.value).toBe('needle');
  await key('Escape');
  expect(input()).toBeNull();
  expect(shell.search).not.toHaveBeenCalledWith(false);
  await key('k');
  expect(input()).not.toBe(first);
  expect(input()?.value).toBe('');
});
