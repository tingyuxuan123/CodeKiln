import { IPC_CHANNELS } from '@shared/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerRemoteHandlers } from './remote';

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  on: vi.fn(),
  host: vi.fn(),
  status: vi.fn(),
  catalog: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle, on: mocks.on } }));
vi.mock('../services/remoteHost', () => ({
  remoteHost: mocks.host,
  getRemoteStatus: mocks.status,
  onRemoteStatus: vi.fn(),
}));
vi.mock('../services/remoteHost/catalog', () => ({ updateRemoteCatalog: mocks.catalog }));
vi.mock('../services/remoteHost/rpc', () => ({
  setRemoteFilePort: vi.fn(),
  setRemoteImagePort: vi.fn(),
}));
vi.mock('./pairFiles', () => ({ createPairFilesPort: vi.fn() }));
vi.mock('./pairImages', () => ({ createPairImagesPort: vi.fn() }));
vi.mock('./remoteRenderer', () => ({ registerRemoteRendererAck: vi.fn() }));
vi.mock('../windows/MainWindow', () => ({ isMainWebContents: (id: number) => id === 2 }));
vi.mock('../windows/SettingsWindow', () => ({ isSettingsWebContents: (id: number) => id === 3 }));
vi.mock('../windows/createAppWindow', () => ({ sendToAllWindows: vi.fn() }));
function invoke(channel: string, senderId: number, ...args: unknown[]) {
  const fn = mocks.handle.mock.calls.find(([name]) => name === channel)?.[1];
  return fn({ sender: { id: senderId } }, ...args);
}
describe('远程设备管理 IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.host.mockReturnValue({ confirmPairing: mocks.confirm });
    registerRemoteHandlers();
  });
  it.each([1, 4])('shell、插件或网页 %s 不能批准配对及读取管理状态', async (senderId) => {
    expect(await invoke(IPC_CHANNELS.REMOTE_CONFIRM, senderId, 'id', true)).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(await invoke(IPC_CHANNELS.REMOTE_STATUS, senderId)).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(mocks.host).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
  });
  it.each([2, 3])('主界面和设置窗口 %s 可以显式确认，坏参数不操作 Host', async (senderId) => {
    expect(await invoke(IPC_CHANNELS.REMOTE_CONFIRM, senderId, 'request-id', true)).toEqual({
      ok: true,
    });
    expect(mocks.confirm).toHaveBeenCalledWith('request-id', true);
    mocks.confirm.mockClear();
    expect(await invoke(IPC_CHANNELS.REMOTE_CONFIRM, senderId, {}, 'yes')).toMatchObject({
      ok: false,
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
  it('目录只接受主界面来源，不信任设置窗口或插件投影', () => {
    const on = mocks.on.mock.calls.find(([name]) => name === IPC_CHANNELS.REMOTE_CATALOG)?.[1];
    on({ sender: { id: 3 } }, {});
    expect(mocks.catalog).not.toHaveBeenCalled();
    on({ sender: { id: 2 } }, {});
    expect(mocks.catalog).toHaveBeenCalledWith({});
  });
});
