import type { BrowserDesignModeEvent, BrowserTabState } from '@shared/types/browser';
import { parseHTML } from 'linkedom';
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BrowserSurface, BrowserView } from './BrowserView';
import {
  annotationScopeKey,
  annotationsFor,
  resetAnnotationsForTest,
  updateAnnotationNote,
} from './browserAnnotations';

const harness = vi.hoisted(() => ({
  onState: null as
    | ((event: { conversationId: string; tabId: string; state: BrowserTabState }) => void)
    | null,
  onDesignMode: null as ((event: BrowserDesignModeEvent) => void) | null,
  navigate: vi.fn(),
  goBack: vi.fn(),
  goForward: vi.fn(),
  stop: vi.fn(),
  reload: vi.fn(),
  setDesignMode: vi.fn(),
  setViewport: vi.fn(),
  setDevToolsViewport: vi.fn(),
  setBrowserHole: vi.fn(),
  setDevice: vi.fn(),
  setManual: vi.fn(),
  frame: null as (() => void) | null,
  t: (key: string) => key,
  insertComposerImage: vi.fn(),
  insertUiElementMention: vi.fn(),
  insertUiElementMentions: vi.fn(),
  requestFocusComposer: vi.fn(),
  openSidePanelFile: vi.fn(),
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: harness.t, locale: 'en' }) }));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (select: (value: unknown) => unknown) =>
    select({ conversations: {}, activeId: 'owner' }),
}));
vi.mock('@/stores/sidePanel', () => ({
  useSidePanelStore: Object.assign(
    (select: (value: unknown) => unknown) =>
      select({ uiByConversation: { owner: { open: true } } }),
    { getState: () => ({ setBrowserHole: harness.setBrowserHole }) }
  ),
}));
vi.mock('@/lib/sidePanelDockId', () => ({ resolveSidePanelDockConversationId: () => 'owner' }));
vi.mock('@/lib/sidePanelDock', () => ({ openSidePanelFile: harness.openSidePanelFile }));
vi.mock('@/lib/overlayGuard', () => ({ syncOverlayGuard: vi.fn() }));
vi.mock('@/components/chat/composerMentionBridge', () => ({
  insertComposerImage: harness.insertComposerImage,
  insertUiElementMention: harness.insertUiElementMention,
  insertUiElementMentions: harness.insertUiElementMentions,
  requestFocusComposer: harness.requestFocusComposer,
}));
vi.mock('@/components/ui/toast', () => ({ addToast: vi.fn() }));
vi.mock('@/components/ui/button', () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<'button'> & { variant?: string; size?: string }) => <button {...props} />,
}));
vi.mock('@/components/ui/menu', () => {
  const Wrap = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Menu: Wrap,
    MenuPopup: Wrap,
    MenuSeparator: () => null,
    MenuGroup: Wrap,
    MenuGroupLabel: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    MenuTrigger: ({ children, ...props }: ComponentProps<'button'>) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    MenuItem: ({
      children,
      onClick,
      disabled,
    }: {
      children?: ReactNode;
      onClick?: () => void;
      disabled?: boolean;
    }) => (
      <button type="button" disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  };
});
vi.mock('./BrowserDeviceToolbar', () => ({
  BrowserDeviceToolbar: ({ scale, disabled }: { scale: number | null; disabled: boolean }) => (
    <div data-testid="device-toolbar">
      {scale === null ? 'fit' : Math.round(scale * 100)}
      <button type="button" aria-label="Change preview size" disabled={disabled} />
    </div>
  ),
  BROWSER_STAGE_BACKGROUNDS: [],
  DEFAULT_BROWSER_DEVICE: { enabled: true, profileId: 'responsive', width: 393, height: 852 },
}));
vi.mock('./BrowserHistoryPanel', () => ({
  BrowserHistoryPanel: ({
    open,
    navigationDisabled,
    onNavigate,
  }: {
    open: boolean;
    navigationDisabled: boolean;
    onNavigate: (url: string) => Promise<boolean>;
  }) =>
    open ? (
      <button
        type="button"
        disabled={navigationDisabled}
        onClick={() => void onNavigate('https://history.example/')}
      >
        Open history page
      </button>
    ) : null,
}));
vi.mock('./BrowserDownloadsPanel', () => ({ BrowserDownloadsPanel: () => null }));
const state: BrowserTabState = {
  tabId: 'exact-tab',
  url: '',
  title: '',
  favicon: null,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  locked: false,
  devtoolsOpen: false,
  designMode: false,
};
let browserState: BrowserTabState;
let root: Root;
let container: HTMLElement;
const surface: BrowserSurface = {
  id: 'exact-tab',
  isActive: true,
  isVisible: true,
  setTitle: vi.fn(),
  getParameters: () => ({}),
  updateParameters: vi.fn(),
};
async function emit(next: Partial<BrowserTabState>) {
  browserState = { ...state, ...next };
  await act(async () =>
    harness.onState?.({ conversationId: 'owner', tabId: 'exact-tab', state: browserState })
  );
}
async function emitDesign(event: BrowserDesignModeEvent) {
  await act(async () => harness.onDesignMode?.(event));
}
const picked = (
  label: string,
  image = 'png'
): Extract<BrowserDesignModeEvent, { type: 'picked' }> => ({
  type: 'picked',
  conversationId: 'owner',
  tabId: 'exact-tab',
  payload: { label, path: `main > ${label.toLowerCase()}`, text: `${label} text` },
  image: { data: image, mimeType: 'image/png' },
});
const annotated = (image = 'region-png'): BrowserDesignModeEvent => ({
  type: 'annotated',
  conversationId: 'owner',
  tabId: 'exact-tab',
  payload: { label: 'annotation', path: 'scribble', text: '' },
  image: { data: image, mimeType: 'image/png' },
});
function annotationRows() {
  return Array.from(container.querySelectorAll('[data-slot="browser-annotation"]'));
}
function getButton(text: string, index = 0) {
  const button = Array.from(container.querySelectorAll('button')).filter(
    (item) => item.textContent === text || item.getAttribute('aria-label') === text
  )[index];
  expect(button).toBeDefined();
  return button;
}
async function click(text: string, index = 0) {
  await act(async () => getButton(text, index).click());
}

beforeEach(async () => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal('window', dom.window);
  Object.defineProperty(dom.window, 'devicePixelRatio', {
    value: 1,
    writable: true,
    configurable: true,
  });
  vi.stubGlobal('document', dom.document);
  Object.defineProperty(dom.document, 'visibilityState', { value: 'visible' });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'isConnected', {
    get: () => true,
    configurable: true,
  });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: 500,
    right: 500,
    width: 500,
    height: 500,
    toJSON: () => ({}),
  });
  harness.frame = null;
  harness.setBrowserHole.mockClear();
  browserState = state;
  harness.setViewport.mockReset().mockImplementation(async () => browserState);
  harness.setDevToolsViewport.mockReset().mockImplementation(async () => browserState);
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: () => void) => {
      harness.frame = callback;
      return 1;
    })
  );
  vi.stubGlobal('cancelAnimationFrame', () => {
    harness.frame = null;
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  harness.navigate.mockReset().mockResolvedValue({ ok: true });
  harness.goBack.mockReset().mockResolvedValue({ ok: true });
  harness.goForward.mockReset().mockResolvedValue({ ok: true });
  harness.stop.mockReset().mockResolvedValue({ ok: true });
  harness.reload.mockReset().mockResolvedValue(undefined);
  harness.setDesignMode.mockReset().mockImplementation(async (_tabId, designMode) => {
    browserState = { ...browserState, designMode };
    return browserState;
  });
  harness.insertComposerImage.mockReset().mockReturnValue(true);
  harness.insertUiElementMention.mockReset().mockReturnValue(true);
  harness.insertUiElementMentions.mockReset().mockReturnValue(true);
  harness.requestFocusComposer.mockReset();
  harness.openSidePanelFile.mockReset();
  resetAnnotationsForTest();
  harness.setDevice.mockReset().mockImplementation(async (_tabId, _conversationId, device) => {
    browserState = { ...browserState, url: 'https://example.com/', device };
    return { ok: true, result: browserState };
  });
  Object.assign(dom.window, {
    electronAPI: {
      browser: {
        onState: (callback: typeof harness.onState) => {
          harness.onState = callback;
          return vi.fn();
        },
        onDesignMode: (callback: typeof harness.onDesignMode) => {
          harness.onDesignMode = callback;
          return vi.fn();
        },
        navigate: harness.navigate,
        goBack: harness.goBack,
        goForward: harness.goForward,
        stop: harness.stop,
        reload: harness.reload,
        setDesignMode: harness.setDesignMode,
        setViewport: harness.setViewport,
        setDevice: harness.setDevice,
        setManual: harness.setManual,
        setDevToolsViewport: harness.setDevToolsViewport,
      },
    },
  });
  container = dom.document.getElementById('root') as unknown as HTMLElement;
  root = createRoot(container);
  await act(async () =>
    root.render(<BrowserView conversationId="owner" panelApi={surface} active />)
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('BrowserView controls', () => {
  it('宿主隐藏后只清一次网页和开发者工具，不留测量帧；恢复时重报相同矩形', async () => {
    await emit({ url: 'https://example.com/', devtoolsOpen: true });
    await act(async () => harness.frame?.());
    const rect = { x: 0, y: 0, width: 500, height: 500 };
    expect(harness.setBrowserHole).toHaveBeenCalledWith('exact-tab:guest', rect);
    harness.setViewport.mockClear();
    harness.setDevToolsViewport.mockClear();
    harness.setBrowserHole.mockClear();
    await act(async () =>
      root.render(<BrowserView conversationId="owner" panelApi={surface} active={false} />)
    );
    await emit({ url: 'https://example.com/', devtoolsOpen: true, title: 'Still attached' });
    expect(harness.frame).toBeNull();
    expect(harness.setViewport).toHaveBeenCalledOnce();
    expect(harness.setViewport).toHaveBeenCalledWith('exact-tab', 'owner', null);
    expect(harness.setDevToolsViewport).toHaveBeenCalledOnce();
    expect(harness.setDevToolsViewport).toHaveBeenCalledWith('exact-tab', 'owner', null);
    expect(harness.setBrowserHole.mock.calls).toEqual([
      ['exact-tab:guest', null],
      ['exact-tab:devtools', null],
    ]);
    await act(async () =>
      root.render(<BrowserView conversationId="owner" panelApi={surface} active />)
    );
    await act(async () => harness.frame?.());
    expect(harness.setViewport.mock.lastCall?.[2]).toEqual(rect);
    expect(harness.setDevToolsViewport.mock.lastCall?.[2]).toEqual(rect);
    expect(harness.setBrowserHole).toHaveBeenCalledWith('exact-tab:guest', rect);
    expect(harness.setBrowserHole).toHaveBeenCalledWith('exact-tab:devtools', rect);
  });
  it('隐藏状态首次挂载也清掉残留视口，不申请测量帧', async () => {
    await act(async () => root.render(null));
    harness.setViewport.mockClear();
    harness.setDevToolsViewport.mockClear();
    harness.setBrowserHole.mockClear();
    await act(async () =>
      root.render(<BrowserView conversationId="owner" panelApi={surface} active={false} />)
    );
    expect(harness.frame).toBeNull();
    await act(async () => root.render(null));
    expect(harness.setViewport).toHaveBeenCalledOnce();
    expect(harness.setDevToolsViewport).toHaveBeenCalledOnce();
    expect(harness.setBrowserHole).toHaveBeenCalledTimes(2);
  });
  it.each(['agent', 'running', 'recheck'] as const)(
    'Agent 持有时禁止导航和页面写操作，但可接管：%s',
    async (phase) => {
      await emit({
        url: 'https://example.com/',
        canGoBack: true,
        canGoForward: true,
        automation: phase === 'running' ? { phase, total: 2, completed: 0 } : { phase },
      });
      for (const title of [
        'Back',
        'Forward',
        'Reload',
        'Toggle Design Mode',
        'Multi-point annotation',
        'Device preview',
        'Toggle Developer Tools',
      ])
        expect(getButton(title).disabled).toBe(true);
      expect(getButton('Take over this tab').disabled).toBe(false);
      const input = container.querySelector<HTMLInputElement>(
        'input[aria-label="Search or enter a URL"]'
      );
      expect(input?.hasAttribute('readOnly')).toBe(true);
      await act(async () =>
        container
          .querySelector('form')
          ?.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
      );
      expect(harness.navigate).not.toHaveBeenCalled();
      await emit({ url: 'https://example.com/', automation: { phase: 'manual' } });
      expect(getButton('Reload').disabled).toBe(false);
      expect(input?.hasAttribute('readOnly')).toBe(false);
    }
  );
  it('接管不再替换导航栏，保留一个可用的备用键盘入口', async () => {
    await emit({ url: 'https://example.com/', automation: { phase: 'manual' } });
    expect(container.querySelector('[data-browser-control]')).toBeNull();
    expect(container.querySelector('input[aria-label="Search or enter a URL"]')).toBeTruthy();
    expect(getButton('Reload').disabled).toBe(false);
    expect(getButton('Return tab to AI').disabled).toBe(false);
    expect(harness.setManual).not.toHaveBeenCalled();
  });
  it('同轮间隙仍有明确的状态与接管按钮，不编造步数；轮次结束恢复工具栏', async () => {
    await emit({ url: 'https://example.com/', automation: { phase: 'agent' } });
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Agent is using this tab');
    expect(getButton('Take over this tab').disabled).toBe(false);
    expect(status?.textContent).not.toContain('/');
    await emit({ url: 'https://example.com/' });
    expect(container.textContent).not.toContain('Agent is using this tab');
    expect(getButton('Take over this tab')).toBeTruthy();
  });
  it('旧 preload 没有手动控制接口时不显示不可用的入口', async () => {
    Object.assign(window.electronAPI.browser, { setManual: undefined });
    await emit({ url: 'https://example.com/' });
    expect(container.querySelector('[aria-label="Take over this tab"]')).toBeNull();
  });
  it('接管和交还按真实 tab 发出，不禁用人工操作，不复用保留标记', async () => {
    harness.setManual.mockReset().mockImplementation(async (_tab, _owner, manual) => ({
      ok: true,
      result: { ...browserState, automation: { phase: manual ? 'manual' : 'recheck' } },
    }));
    await emit({
      url: 'https://example.com/',
      automation: {
        phase: 'running',
        completed: 1,
        total: 3,
        action: 'fill',
        toolCallId: 'call-a',
      },
    });
    expect(container.textContent).toContain('2/3');
    await click('Take over this tab');
    expect(harness.setManual).toHaveBeenLastCalledWith('exact-tab', 'owner', true);
    expect(getButton('Reload').disabled).toBe(false);
    expect(container.textContent).not.toContain('2/3');
    await click('Return tab to AI');
    expect(harness.setManual).toHaveBeenLastCalledWith('exact-tab', 'owner', false);
    expect(container.textContent).toContain('Waiting for a fresh page read');
    await emit({ url: 'https://example.com/' });
    expect(container.textContent).not.toContain('Waiting for a fresh page read');
  });
  it('shows all five capabilities on a new tab', () => {
    for (const text of [
      'Browse the web',
      'Read pages',
      'Interact with pages',
      'Test layouts',
      'Retrace your steps',
    ])
      expect(container.textContent).toContain(text);
  });
  it.each([{ locked: false }, { locked: true }])(
    'has no exclusive control UI for %o',
    async (ownership) => {
      await emit({ ...ownership, url: 'https://example.com/' });
      for (const text of [
        'Take control',
        'Allow agent to continue',
        'Let me take over',
        'Agent is browsing',
        'In control {{time}}',
      ])
        expect(container.textContent).not.toContain(text);
      expect(container.querySelector('.browser-agent-glow')).toBeNull();
    }
  );
  it('keeps navigation and design controls enabled while an agent retains the tab', async () => {
    await emit({
      locked: true,
      url: 'https://example.com/',
      canGoBack: true,
      canGoForward: true,
    });
    const address = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search or enter a URL"]'
    );
    expect(address?.disabled).toBe(false);
    for (const text of ['Back', 'Forward', 'Reload', 'Toggle Design Mode', 'Device preview'])
      expect(getButton(text).disabled).toBe(false);
    const form = container.querySelector('form');
    await act(async () =>
      form?.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    );
    expect(harness.navigate).toHaveBeenCalledWith('exact-tab', 'owner', 'https://example.com/');
    await click('Back');
    expect(harness.goBack).toHaveBeenCalledWith('exact-tab');
    await click('Forward');
    expect(harness.goForward).toHaveBeenCalledWith('exact-tab');
    await click('Reload');
    expect(harness.reload).toHaveBeenCalledWith('exact-tab');
    await click('Toggle Design Mode');
    expect(harness.setDesignMode).toHaveBeenCalledWith('exact-tab', true);
  });
  it('keeps device controls and resize handles available while an agent retains the tab', async () => {
    await emit({
      locked: true,
      url: 'https://example.com/',
      device: { enabled: true, width: 393, height: 852 },
    });
    await act(async () => harness.frame?.());
    expect(getButton('Change preview size').disabled).toBe(false);
    expect(container.querySelectorAll('[class*="cursor-"][aria-hidden]')).toHaveLength(3);
    expect(getButton('Device preview').disabled).toBe(false);
    await click('Device preview');
    expect(harness.setDevice).toHaveBeenLastCalledWith('exact-tab', 'owner', { enabled: false });
    await click('Device preview');
    expect(harness.setDevice).toHaveBeenLastCalledWith(
      'exact-tab',
      'owner',
      expect.objectContaining({ enabled: true })
    );
  });
  it('allows opening history pages while an agent retains the tab', async () => {
    await emit({ locked: true, url: 'https://example.com/' });
    await click('Browsing history');
    expect(getButton('Open history page').disabled).toBe(false);
    await click('Open history page');
    expect(harness.navigate).toHaveBeenCalledWith('exact-tab', 'owner', 'https://history.example/');
  });
  it('opens device preview from the menu and sizes the guest to the centered frame', async () => {
    await emit({ url: 'https://example.com/' });
    await act(async () => harness.frame?.());
    await click('Device preview');
    expect(harness.setDevice).toHaveBeenLastCalledWith(
      'exact-tab',
      'owner',
      expect.objectContaining({ enabled: true, width: 393, height: 852 })
    );
    expect(container.querySelector('[data-testid="device-toolbar"]')?.textContent).toBe(
      String(Math.round((452 / 852) * 100))
    );
    // 舞台底色必须让出设备框：guest 沉到 workbench 之下时才能从洞里透出网页
    expect(
      container.querySelector('[data-slot="browser-stage-backdrop"]')?.getAttribute('style')
    ).toContain('clip-path');
    await click('Device preview');
    expect(harness.setDevice).toHaveBeenLastCalledWith('exact-tab', 'owner', { enabled: false });
    expect(container.querySelector('[data-testid="device-toolbar"]')).toBeNull();
  });
  it('stops loading instead of reloading and retains reload when idle', async () => {
    await emit({ loading: true });
    await click('Stop loading');
    expect(harness.stop).toHaveBeenCalledWith('exact-tab');
    expect(harness.reload).not.toHaveBeenCalled();
    await emit({ loading: false });
    await click('Reload');
    expect(harness.reload).toHaveBeenCalledWith('exact-tab');
  });
  it('keeps the blank guest behind the new tab UI, then raises real pages', async () => {
    await act(async () => harness.frame?.());
    expect(harness.setViewport).toHaveBeenLastCalledWith(
      'exact-tab',
      'owner',
      expect.objectContaining({ width: 500, height: 500 }),
      true,
      { locale: 'en', dark: false }
    );
    await emit({ url: 'https://example.com/' });
    await act(async () => harness.frame?.());
    expect(harness.setViewport).toHaveBeenLastCalledWith(
      'exact-tab',
      'owner',
      expect.any(Object),
      false,
      { locale: 'en', dark: false }
    );
  });
  it('界面缩放变化但 CSS 矩形不变时也重报，DIP 换算仍只由 Main 完成', async () => {
    await emit({ url: 'https://example.com/', devtoolsOpen: true });
    await act(async () => harness.frame?.());
    harness.setViewport.mockClear();
    harness.setDevToolsViewport.mockClear();
    await act(async () => harness.frame?.());
    expect(harness.setViewport).not.toHaveBeenCalled();
    expect(harness.setDevToolsViewport).not.toHaveBeenCalled();
    Object.defineProperty(window, 'devicePixelRatio', { value: 1.5 });
    await act(async () => harness.frame?.());
    expect(harness.setViewport).toHaveBeenCalledOnce();
    expect(harness.setViewport).toHaveBeenCalledWith(
      'exact-tab',
      'owner',
      { x: 0, y: 0, width: 500, height: 500 },
      false,
      { locale: 'en', dark: false }
    );
    expect(harness.setDevToolsViewport).toHaveBeenCalledOnce();
    expect(harness.setDevToolsViewport).toHaveBeenCalledWith(
      'exact-tab',
      'owner',
      { x: 0, y: 0, width: 500, height: 500 },
      false
    );
  });
  it('covers retained real pages only while an overlay intersects them', async () => {
    await emit({ locked: true, url: 'https://example.com/' });
    await act(async () => harness.frame?.());
    expect(harness.setViewport).toHaveBeenLastCalledWith(
      'exact-tab',
      'owner',
      expect.any(Object),
      false,
      { locale: 'en', dark: false }
    );
    const overlay = document.createElement('div');
    overlay.setAttribute('data-slot', 'dialog-popup');
    document.body.append(overlay);
    await act(async () => harness.frame?.());
    expect(harness.setViewport).toHaveBeenLastCalledWith(
      'exact-tab',
      'owner',
      expect.any(Object),
      true,
      { locale: 'en', dark: false }
    );
    overlay.remove();
    await act(async () => harness.frame?.());
    expect(harness.setViewport).toHaveBeenLastCalledWith(
      'exact-tab',
      'owner',
      expect.any(Object),
      false,
      { locale: 'en', dark: false }
    );
  });
  it('does not navigate on state changes or for a blocked address', async () => {
    await emit({ url: 'javascript:alert(1)' });
    const form = container.querySelector('form');
    await act(async () =>
      form?.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    );
    expect(harness.navigate).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      'Only HTTP, HTTPS, or workspace file URLs can be opened here. Workspace files are validated by CodeKiln.'
    );
  });
});

describe('BrowserView design selections', () => {
  it('still inserts a single selection straight into the composer', async () => {
    await emit({ url: 'https://example.com/' });
    await emitDesign(picked('Save'));
    expect(harness.insertUiElementMention).toHaveBeenCalledTimes(1);
    expect(harness.insertUiElementMention).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Save', path: 'main > save', text: 'Save text' }),
      { data: 'png', mimeType: 'image/png' }
    );
    expect(harness.insertUiElementMentions).not.toHaveBeenCalled();
    expect(harness.requestFocusComposer).toHaveBeenCalled();
    expect(annotationRows()).toHaveLength(0);
  });

  it('queues multi-point picks with their own notes and inserts them together', async () => {
    const url = 'https://example.com/pricing';
    const scope = { conversationId: 'owner', tabId: 'exact-tab', url };
    await emit({ url });
    await click('Multi-point annotation');
    expect(harness.setDesignMode).toHaveBeenCalledWith('exact-tab', true);

    await emitDesign(picked('Save'));
    // Main 每次取完都会退出圈选，多点模式要重新进入才能继续选
    expect(harness.setDesignMode).toHaveBeenLastCalledWith('exact-tab', true);
    await emitDesign(annotated());
    await emitDesign(picked('Cancel'));

    expect(harness.insertUiElementMention).not.toHaveBeenCalled();
    expect(harness.insertComposerImage).not.toHaveBeenCalled();
    expect(annotationRows()).toHaveLength(3);

    // 备注由清单渲染成受控输入框：linkdom 下 React onChange 不触发，直接改 store 验证回显
    const [first] = annotationsFor(annotationScopeKey(scope));
    await act(async () => updateAnnotationNote(annotationScopeKey(scope), first.id, '太靠左'));
    expect((annotationRows()[0].querySelector('input') as HTMLInputElement).value).toBe('太靠左');
    await click('Remove annotation', 1);
    expect(annotationRows()).toHaveLength(2);

    await click('Add to conversation');
    expect(harness.insertUiElementMentions).toHaveBeenCalledTimes(1);
    expect(harness.insertUiElementMentions).toHaveBeenCalledWith(
      [
        {
          candidate: expect.objectContaining({
            kind: 'ui-element',
            label: 'Save',
            text: 'Save text',
          }),
          image: { data: 'png', mimeType: 'image/png' },
          note: expect.stringContaining('太靠左'),
        },
        {
          candidate: expect.objectContaining({ kind: 'ui-element', label: 'Cancel' }),
          image: { data: 'png', mimeType: 'image/png' },
          note: expect.stringContaining(url),
        },
      ],
      'owner'
    );
    expect(harness.insertComposerImage).not.toHaveBeenCalled();
    expect(harness.requestFocusComposer).toHaveBeenCalled();
    expect(annotationRows()).toHaveLength(0);
    // 提交后退出圈选层，用户直接写自己的话再发
    expect(harness.setDesignMode).toHaveBeenLastCalledWith('exact-tab', false);
    expect(getButton('Multi-point annotation').getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the queue when no composer can take it', async () => {
    harness.insertUiElementMentions.mockReturnValue(false);
    await emit({ url: 'https://example.com/' });
    await click('Multi-point annotation');
    await emitDesign(picked('Save'));
    await click('Add to conversation');
    expect(harness.insertUiElementMentions).toHaveBeenCalledTimes(1);
    expect(annotationRows()).toHaveLength(1);
  });

  it('ignores a delayed pick from the previous page without reopening selection', async () => {
    await emit({ url: 'https://example.com/new' });
    await click('Multi-point annotation');
    harness.setDesignMode.mockClear();
    await emitDesign({
      ...picked('Previous page'),
      type: 'picked',
      url: 'https://example.com/old',
    });
    expect(annotationRows()).toHaveLength(0);
    expect(harness.setDesignMode).not.toHaveBeenCalled();
  });

  it('does not turn a delayed multi-pick into a single insertion after closing the mode', async () => {
    await emit({ url: 'https://example.com/page' });
    await click('Multi-point annotation');
    await click('Multi-point annotation');
    await emitDesign(picked('Delayed'));
    expect(annotationRows()).toHaveLength(0);
    expect(harness.insertUiElementMention).not.toHaveBeenCalled();
    expect(harness.setDesignMode).toHaveBeenLastCalledWith('exact-tab', false);
  });

  it('drops queued picks when the tab opens another page', async () => {
    await emit({ url: 'https://example.com/pricing' });
    await click('Multi-point annotation');
    await emitDesign(picked('Save'));
    await emitDesign(picked('Cancel'));
    expect(annotationRows()).toHaveLength(2);
    await emit({ url: 'https://example.com/checkout' });
    expect(annotationRows()).toHaveLength(0);
  });
});

describe('BrowserView workspace file preview', () => {
  it('renders clean breadcrumb header, switches to URL input, supports View Source, external open, and live reload', async () => {
    const fileTabId = 'browser:file:owner:site/index.html';
    let onChangeCb:
      | ((event: { conversationId: string; rel: string; type: 'change' | 'rename' }) => void)
      | null = null;
    const watchStart = vi.fn(async () => ({ ok: true as const }));
    const watchStop = vi.fn(async () => ({ ok: true as const }));
    const openExternal = vi.fn(async () => ({ ok: true as const }));
    const reveal = vi.fn(async () => ({ ok: true as const }));
    const copyPath = vi.fn(async () => ({ ok: true as const }));
    const openInApps = vi.fn(async () => []);

    Object.assign(window.electronAPI, {
      workspaceFiles: {
        watchStart,
        watchStop,
        onChange: (cb: typeof onChangeCb) => {
          onChangeCb = cb;
          return vi.fn();
        },
        openExternal,
        reveal,
        copyPath,
      },
      projects: { openInApps },
    });

    const fileSurface: BrowserSurface = {
      id: fileTabId,
      isActive: true,
      isVisible: true,
      setTitle: vi.fn(),
      getParameters: () => ({ projectId: 'project' }),
      updateParameters: vi.fn(),
    };

    await act(async () =>
      root.render(<BrowserView conversationId="owner" projectId="project" panelApi={fileSurface} />)
    );
    await act(async () =>
      harness.onState?.({
        conversationId: 'owner',
        tabId: fileTabId,
        state: {
          ...state,
          tabId: fileTabId,
          url: 'file:///workspace/site/index.html',
          title: '天赋罗盘',
        },
      })
    );

    expect(watchStart).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'site/index.html',
    });

    const breadcrumb = container.querySelector('[data-slot="browser-file-breadcrumb"]');
    expect(breadcrumb).not.toBeNull();
    expect(breadcrumb?.textContent).toContain('site');
    expect(breadcrumb?.textContent).toContain('index.html');
    expect(breadcrumb?.textContent).toContain('天赋罗盘');
    expect(container.querySelector('input[aria-label="Search or enter a URL"]')).toBeNull();

    // View Source -> openSidePanelFile
    await click('View Source');
    expect(harness.openSidePanelFile).toHaveBeenCalledWith('owner', 'site/index.html');

    // External open -> workspaceFiles.openExternal
    await click('Open in External Browser');
    expect(openExternal).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'site/index.html',
    });

    // Click breadcrumb -> switches to address input
    await act(async () => (breadcrumb as HTMLButtonElement).click());
    expect(container.querySelector('input[aria-label="Search or enter a URL"]')).not.toBeNull();

    // Debounced live reload on disk change
    vi.useFakeTimers();
    try {
      await act(async () => {
        onChangeCb?.({ conversationId: 'owner', rel: 'site/index.html', type: 'change' });
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(harness.reload).toHaveBeenCalledWith(fileTabId);
    } finally {
      vi.useRealTimers();
    }

    // Navigating to remote https URL restores normal address bar & standard external open
    await act(async () =>
      harness.onState?.({
        conversationId: 'owner',
        tabId: fileTabId,
        state: {
          ...state,
          tabId: fileTabId,
          url: 'https://example.com/',
          title: 'Example',
        },
      })
    );
    expect(container.querySelector('[data-slot="browser-file-breadcrumb"]')).toBeNull();
    expect(container.querySelector('input[aria-label="Search or enter a URL"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Open in External Browser"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Open in Browser"]')).not.toBeNull();

    await act(async () => root.unmount());
    expect(watchStop).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'site/index.html',
    });
  });
});
