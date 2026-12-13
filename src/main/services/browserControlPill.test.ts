import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { BrowserControlPill, controlBounds } from './browserControlPill';

vi.mock('electron', () => ({
  WebContentsView: class {
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      loadURL: vi.fn(async () => {}),
      executeJavaScript: vi.fn(async () => {}),
      setWindowOpenHandler: vi.fn(),
      close: vi.fn(),
    });
    setBackgroundColor = vi.fn();
    setBounds = vi.fn();
    setVisible = vi.fn();
  },
}));

describe('browser control pill', () => {
  const page = { x: 114, y: 72, width: 670, height: 580 };
  const target = { tabId: 'tab-a', conversationId: 'A', manual: false };
  const model = {
    ...target,
    phase: 'agent' as const,
    locale: 'zh' as const,
    dark: false,
    progress: '',
  };
  it('is bottom centered, constrained to the guest when dragged/resized, and hides if it will not fit', () => {
    const initial = controlBounds(page, 'zh')!;
    expect(Math.abs(initial.x + initial.width / 2 - page.x - page.width / 2)).toBeLessThanOrEqual(
      1
    );
    expect(page.y + page.height - initial.y - initial.height).toBeGreaterThanOrEqual(8);
    for (const width of [250, 310, 670]) {
      const moved = controlBounds({ ...page, width }, 'en', { x: 9999, y: -9999 })!;
      expect(moved.x).toBeGreaterThanOrEqual(page.x);
      expect(moved.y).toBeGreaterThanOrEqual(page.y);
      expect(moved.x + moved.width).toBeLessThanOrEqual(page.x + width);
      expect(moved.y + moved.height).toBeLessThanOrEqual(page.y + page.height);
    }
    expect(controlBounds({ ...page, height: 40 }, 'zh')).toBeNull();
  });
  it('accepts a press and release on the same visible button only, never a drag or stale tab', async () => {
    const toggle = vi.fn();
    const pill = new BrowserControlPill(toggle);
    const view = pill.show(page, model)!;
    await vi.waitFor(() => expect(view.webContents.executeJavaScript).toHaveBeenCalled());
    const bounds = controlBounds(page, 'zh')!;
    const send = (type: string, x: number, y = 24) =>
      view.webContents.emit(
        'before-mouse-event',
        { preventDefault: vi.fn() },
        { type, button: 'left', x: x + bounds.x - page.x, y: y + bounds.y - page.y }
      );
    const right = bounds.width - 42;
    send('mouseDown', right);
    send('mouseUp', right);
    expect(toggle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(target));
    send('mouseDown', 35);
    send('mouseMove', 80, 60);
    send('mouseUp', right);
    expect(view.setBounds).toHaveBeenLastCalledWith(page);
    expect(vi.mocked(view.webContents.executeJavaScript).mock.calls.at(-1)?.[0]).toContain(
      `${bounds.x + 45 - page.x}px`
    );
    send('mouseDown', right);
    pill.show(page, { ...model, tabId: 'tab-b' });
    send('mouseUp', right);
    pill.hide();
    send('mouseDown', right);
    send('mouseUp', right);
    expect(toggle).toHaveBeenCalledOnce();
    pill.dispose();
    expect(view.webContents.close).toHaveBeenCalledOnce();
  });
  it('only covers the guest during Agent control; clicking the page cannot drag or transfer control', async () => {
    const toggle = vi.fn();
    const pill = new BrowserControlPill(toggle);
    const view = pill.show(page, model)!;
    expect(view.setBounds).toHaveBeenLastCalledWith(page);
    await vi.waitFor(() => expect(view.setVisible).toHaveBeenCalledWith(true));
    const preventDefault = vi.fn();
    for (const type of ['mouseDown', 'mouseMove', 'mouseUp', 'mouseWheel']) {
      view.webContents.emit(
        'before-mouse-event',
        { preventDefault },
        { type, x: 230, y: 24, button: 'left' }
      );
    }
    expect(preventDefault).toHaveBeenCalled();
    expect(toggle).not.toHaveBeenCalled();
    pill.show(page, { ...model, phase: 'manual' });
    expect(view.setBounds).toHaveBeenLastCalledWith(controlBounds(page, 'zh'));
    pill.show(page, { ...model, phase: 'recheck' });
    expect(view.setBounds).toHaveBeenLastCalledWith(page);
    pill.dispose();
  });
  it('keeps a tiny emulated viewport shielded even when the pill cannot fit', () => {
    const pill = new BrowserControlPill(vi.fn());
    const tiny = { ...page, width: 165, height: 54 };
    const view = pill.show(tiny, model);
    expect(view?.setBounds).toHaveBeenCalledWith(tiny);
    expect(pill.show(tiny, { ...model, phase: 'manual' })).toBeUndefined();
    pill.dispose();
  });
  it('does not hand control back with space after dragging, or after switching tabs during a focus check', async () => {
    const toggle = vi.fn();
    const pill = new BrowserControlPill(toggle);
    const view = pill.show(page, { ...model, phase: 'manual' })!;
    await vi.waitFor(() => expect(view.setVisible).toHaveBeenCalledWith(true));
    const wc = view.webContents;
    const space = () =>
      wc.emit('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key: ' ' });
    vi.mocked(wc.executeJavaScript).mockResolvedValueOnce(false);
    space();
    await Promise.resolve();
    expect(toggle).not.toHaveBeenCalled();
    vi.mocked(wc.executeJavaScript).mockResolvedValueOnce(true);
    space();
    await vi.waitFor(() =>
      expect(toggle).toHaveBeenCalledExactlyOnceWith({ ...target, manual: true })
    );
    const focus = Promise.withResolvers<boolean>();
    vi.mocked(wc.executeJavaScript).mockReturnValueOnce(focus.promise);
    space();
    pill.show(page, { ...model, phase: 'manual', tabId: 'different' });
    focus.resolve(true);
    await Promise.resolve();
    expect(toggle).toHaveBeenCalledOnce();
    pill.dispose();
  });
});
