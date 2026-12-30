import { IPC_CHANNELS } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  win: {
    isDestroyed: () => false,
    isVisible: vi.fn(() => true),
    isFocused: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    on: vi.fn(),
    setTitleBarOverlay: vi.fn(),
    setBackgroundColor: vi.fn(),
    isFullScreen: () => false,
    setWindowButtonPosition: vi.fn(),
    setWindowButtonVisibility: vi.fn(),
  },
  contents: { id: 2 },
}));

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => mocks.win) },
  ipcMain: { handle: vi.fn() },
  dialog: {},
  Menu: {},
}));
vi.mock('../windows/createAppWindow', () => ({
  getWindowWebContents: () => mocks.contents,
  sendToWindow: vi.fn(),
  TRAFFIC_LIGHT_POSITION: { x: 16, y: 16 },
}));
vi.mock('../services/agentHost', () => ({ agentTypeRegistrySnapshot: vi.fn() }));
vi.mock('../windows/MainWindow', () => ({
  focusMainWindow: vi.fn(),
  getMainWindow: () => mocks.win,
  isMainWebContents: (id: number) => id === mocks.contents.id,
}));
vi.mock('../windows/SettingsWindow', () => ({ openSettingsWindow: vi.fn() }));
vi.mock('./searchAnything', () => ({ parseOpenSettingsRequest: vi.fn() }));

import { ipcMain } from 'electron';
import { sendToWindow } from '../windows/createAppWindow';
import { attachWindowStateEvents, registerWindowHandlers } from './window';

describe('macOS 收起时对齐窗口按钮与标题栏中心', () => {
  const centerChannel = IPC_CHANNELS.WINDOW_SET_TRAFFIC_LIGHTS_CENTER;
  function invoke(channel: string, value: unknown, senderId = 2) {
    const handler = vi.mocked(ipcMain.handle).mock.calls.find(([key]) => key === channel)?.[1];
    if (!handler) throw new Error(`Missing window handler: ${channel}`);
    return handler({ sender: { id: senderId } } as Electron.IpcMainInvokeEvent, value);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    registerWindowHandlers();
  });
  afterEach(() => vi.restoreAllMocks());

  it('红绿灯跟随收起后的标题栏，弹窗收回时恢复到最新位置，展开后复位', () => {
    const visibility = IPC_CHANNELS.WINDOW_SET_TRAFFIC_LIGHTS_VISIBLE;
    invoke(centerChannel, 29);
    expect(mocks.win.setWindowButtonPosition).toHaveBeenLastCalledWith({ x: 16, y: 22 });
    invoke(visibility, false);
    invoke(centerChannel, 31.4);
    expect(mocks.win.setWindowButtonPosition).toHaveBeenCalledTimes(1);
    invoke(visibility, true);
    expect(mocks.win.setWindowButtonPosition).toHaveBeenLastCalledWith({ x: 16, y: 24 });
    invoke(centerChannel, null);
    expect(mocks.win.setWindowButtonPosition).toHaveBeenLastCalledWith({ x: 16, y: 16 });
  });

  it('忽略越界的中心位置和非主窗口请求', () => {
    invoke(centerChannel, 1000);
    invoke(centerChannel, Number.NaN);
    invoke(centerChannel, 29, 1);
    expect(mocks.win.setWindowButtonPosition).not.toHaveBeenCalled();
  });
});

describe('Windows 标题栏背景', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    registerWindowHandlers();
  });
  afterEach(() => vi.restoreAllMocks());

  function update(senderId: number, appearance: unknown) {
    const handler = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(
        ([channel]) => channel === IPC_CHANNELS.WINDOW_SET_TITLE_BAR_APPEARANCE
      )?.[1];
    if (!handler) throw new Error('Missing title bar handler');
    return handler({ sender: { id: senderId } } as Electron.IpcMainInvokeEvent, appearance);
  }

  it.each(['#eaf1f5', '#20262c', '#f3f6f4'])(
    '主题 %s 更新后按钮底板仍透明，窗口本身仍是不透明主题底色',
    (color) => {
      expect(update(2, { color, symbolColor: '#ffffff' })).toEqual({ ok: true });
      expect(mocks.win.setTitleBarOverlay).toHaveBeenCalledExactlyOnceWith({
        color: '#00000000',
        symbolColor: '#ffffff',
      });
      expect(mocks.win.setBackgroundColor).toHaveBeenCalledExactlyOnceWith(color);
    }
  );

  it('拒绝空壳或其它 renderer 改写按钮外观', () => {
    expect(update(1, { color: '#20262c', symbolColor: '#ffffff' })).toMatchObject({ ok: false });
    expect(mocks.win.setTitleBarOverlay).not.toHaveBeenCalled();
    expect(mocks.win.setBackgroundColor).not.toHaveBeenCalled();
  });

  it('拒绝借主题同步把整个窗口改透明', () => {
    expect(update(2, { color: '#00000000', symbolColor: '#ffffff' })).toMatchObject({
      ok: false,
    });
    expect(mocks.win.setTitleBarOverlay).not.toHaveBeenCalled();
    expect(mocks.win.setBackgroundColor).not.toHaveBeenCalled();
  });
});

describe('工作台活动状态只跟随宿主窗口', () => {
  it('首读验证发送者，最小化、还原、焦点和显隐变化发给工作台', () => {
    vi.clearAllMocks();
    registerWindowHandlers();
    const query = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([key]) => key === IPC_CHANNELS.WINDOW_GET_ACTIVITY)?.[1];
    expect(query).toBeTypeOf('function');
    const read = (id: number) => query?.({ sender: { id } } as Electron.IpcMainInvokeEvent);
    expect(read(2)).toBe('focused');
    expect(read(42)).toBe('hidden');
    attachWindowStateEvents(mocks.win as unknown as Electron.BrowserWindow);
    const fire = (name: string) => mocks.win.on.mock.calls.find(([event]) => event === name)?.[1]();
    mocks.win.isFocused.mockReturnValue(false);
    fire('blur');
    mocks.win.isMinimized.mockReturnValue(true);
    fire('minimize');
    expect(read(2)).toBe('hidden');
    mocks.win.isMinimized.mockReturnValue(false);
    fire('restore');
    mocks.win.isFocused.mockReturnValue(true);
    fire('focus');
    mocks.win.isVisible.mockReturnValue(false);
    fire('hide');
    mocks.win.isVisible.mockReturnValue(true);
    fire('show');
    expect(vi.mocked(sendToWindow).mock.calls).toEqual(
      ['blurred', 'hidden', 'blurred', 'focused', 'hidden', 'focused'].map((state) => [
        mocks.win,
        IPC_CHANNELS.WINDOW_ACTIVITY_CHANGED,
        state,
      ])
    );
  });
});
