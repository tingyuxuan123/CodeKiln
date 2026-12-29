// @vitest-environment happy-dom
import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TerminalView } from './TerminalView';

const h = vi.hoisted(() => ({ attach: vi.fn(), detach: vi.fn() }));
vi.mock('@/lib/terminalRegistry', () => ({
  attachTerminal: h.attach,
  detachTerminal: h.detach,
  updateTerminalAppearance: vi.fn(),
  clearTerminalSearch: vi.fn(),
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({ useSettingsStore: () => undefined }));
vi.mock('@/plugins/themeBridge', () => ({
  observePluginTheme: () => () => {},
  readPluginTheme: () => ({ variables: {} }),
}));
vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: ReactNode }) => children,
  ContextMenuTrigger: ({ render }: { render: ReactElement }) => render,
  ContextMenuPopup: () => null,
  ContextMenuItem: () => null,
}));

it('零尺寸终端不排动画帧；有尺寸时只创建一次，后续仅按尺寸调整', async () => {
  const terminal = { create: vi.fn(), resize: vi.fn() };
  const instance = {
    opened: true,
    onTitle: undefined as ((title: string) => void) | undefined,
    fit: { fit: vi.fn() },
    term: { cols: 80, rows: 24, focus: vi.fn() },
  };
  h.attach.mockReturnValue(instance);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('electronAPI', { terminal });
  const disconnect = vi.fn();
  let resize = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(update: () => void) {
        resize = update;
      }
      observe() {}
      disconnect = disconnect;
    }
  );
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<TerminalView termId="t" conversationId="c" projectId="p" />)
    );
    const wrapper = container.querySelector('[data-slot="terminal-pane"]')!;
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(h.attach).not.toHaveBeenCalled();
    Object.defineProperty(wrapper, 'clientWidth', { value: 600 });
    resize();
    expect(h.attach).not.toHaveBeenCalled();
    Object.defineProperty(wrapper, 'clientHeight', { value: 300, configurable: true });
    resize();
    expect(terminal.create).toHaveBeenCalledWith({
      termId: 't',
      conversationId: 'c',
      projectId: 'p',
      cols: 80,
      rows: 24,
    });
    resize();
    expect(terminal.create).toHaveBeenCalledOnce();
    expect(h.attach).toHaveBeenCalledOnce();
    expect(instance.onTitle).toBeTypeOf('function');
    expect(instance.term.focus).toHaveBeenCalledOnce();
    expect(terminal.resize).toHaveBeenCalledTimes(2);
    Object.defineProperty(wrapper, 'clientHeight', { value: 0 });
    resize();
    expect(terminal.resize).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, 'fonts');
    vi.unstubAllGlobals();
  }
  expect(disconnect).toHaveBeenCalled();
  expect(h.detach).toHaveBeenCalledWith('t');
  expect(instance.onTitle).toBeUndefined();
});
