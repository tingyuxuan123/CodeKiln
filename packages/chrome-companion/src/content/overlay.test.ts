// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = Parameters<typeof chrome.runtime.onMessage.addListener>[0];
const listeners = new Set<Listener>();
const roots: ShadowRoot[] = [];
const cleanup = () => Reflect.get(globalThis, '__codekilnCompanionOverlayCleanup')?.();

function send(payload: Record<string, unknown>) {
  const reply = vi.fn();
  for (const fn of listeners) fn({ type: 'codekiln_overlay_state', ...payload }, {}, reply);
  return reply.mock.calls.at(-1)?.[0];
}

describe('页面覆层', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async () => ({})),
        onMessage: {
          addListener: (fn: Listener) => listeners.add(fn),
          removeListener: (fn: Listener) => listeners.delete(fn),
        },
      },
    });
    const attach = HTMLElement.prototype.attachShadow;
    vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (
      this: HTMLElement,
      init
    ) {
      const root = attach.call(this, init);
      roots.push(root);
      return root;
    });
    await import('./overlay');
    send({ active: true });
  });

  afterEach(() => {
    cleanup();
    roots.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('仅停止可点击；临时隐藏立即确认，不切换工作状态或重播动画', () => {
    const root = roots[0];
    const shell = root.querySelector<HTMLElement>('.ck-shell');
    const button = root.querySelector<HTMLButtonElement>('.ck-close');
    expect(getComputedStyle(root.querySelector('.ck-notch')!).pointerEvents).toBe('none');
    expect(getComputedStyle(button!).pointerEvents).toBe('auto');
    expect(send({ active: false, capture: true })).toMatchObject({ ok: true, hidden: true });
    expect(shell?.classList.contains('active')).toBe(true);
    expect(getComputedStyle(shell!).visibility).toBe('hidden');
    send({ active: true, capture: true });
    expect(getComputedStyle(shell!).visibility).not.toBe('hidden');
    send({ active: false });
    expect(button?.disabled).toBe(true);
  });

  it('重注不保留上一代 listener，页面合成的 Escape/点击不接管', async () => {
    vi.resetModules();
    await import('./overlay');
    send({ active: true });
    expect(listeners.size).toBe(1);
    expect(document.querySelectorAll('#codekiln-companion-overlay-host')).toHaveLength(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    roots.at(-1)?.querySelector('button')?.click();
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('重载后首条就是截图时，先清理失效扩展遗留的旧覆层再确认隐藏', async () => {
    cleanup();
    const stale = document.createElement('div');
    stale.id = 'codekiln-companion-overlay-host';
    document.documentElement.append(stale);
    vi.resetModules();
    await import('./overlay');
    expect(send({ active: false, capture: true })).toMatchObject({ hidden: true });
    expect(stale.isConnected).toBe(false);
  });

  it('只忽略一个由 CDP 预告的可信 Escape，下一次用户按键仍能立即接管', () => {
    send({ type: 'codekiln_overlay_escape', armed: true });
    const press = () => {
      const event = new KeyboardEvent('keydown', { key: 'Escape' });
      Object.defineProperty(event, 'isTrusted', { value: true });
      window.dispatchEvent(event);
    };
    press();
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    press();
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'overlay_takeover',
      reason: 'user-esc',
    });
  });
});
