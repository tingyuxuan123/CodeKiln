import { IPC_CHANNELS } from '@shared/types';
import type { RemoteActionResult } from '@shared/types/remote';
import { type IpcMainInvokeEvent, ipcMain } from 'electron';
import { isPairScope } from '../services/pairScope';
import { getRemoteStatus, onRemoteStatus, remoteHost } from '../services/remoteHost';
import { updateRemoteCatalog } from '../services/remoteHost/catalog';
import { setRemoteFilePort, setRemoteImagePort } from '../services/remoteHost/rpc';
import { sendToAllWindows } from '../windows/createAppWindow';
import { isMainWebContents } from '../windows/MainWindow';
import { isSettingsWebContents } from '../windows/SettingsWindow';
import { createPairFilesPort } from './pairFiles';
import { createPairImagesPort } from './pairImages';
import { registerRemoteRendererAck } from './remoteRenderer';

const text = (value: unknown): value is string =>
  typeof value === 'string' &&
  !!value.trim() &&
  value.length <= 256 &&
  ![...value].some((char) => char.charCodeAt(0) < 32);
async function result(action: () => unknown | Promise<unknown>): Promise<RemoteActionResult> {
  try {
    await action();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Remote action failed' };
  }
}
export function registerRemoteHandlers(): void {
  const handle = (
    channel: string,
    callback: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  ): void => {
    ipcMain.handle(channel, (event, ...args: unknown[]) =>
      isMainWebContents(event.sender.id) || isSettingsWebContents(event.sender.id)
        ? callback(event, ...args)
        : { ok: false, error: 'forbidden' }
    );
  };
  setRemoteFilePort(createPairFilesPort());
  setRemoteImagePort(createPairImagesPort());
  registerRemoteRendererAck();
  onRemoteStatus(() => sendToAllWindows(IPC_CHANNELS.REMOTE_STATUS_CHANGED, getRemoteStatus()));
  handle(IPC_CHANNELS.REMOTE_STATUS, () => getRemoteStatus());
  handle(IPC_CHANNELS.REMOTE_START, () => result(() => remoteHost().beginPairing()));
  handle(IPC_CHANNELS.REMOTE_CANCEL, () => result(() => remoteHost().cancelPairing()));
  handle(IPC_CHANNELS.REMOTE_CONFIRM, (_event, id: unknown, allow: unknown) =>
    result(() => {
      if (!text(id) || typeof allow !== 'boolean') throw new Error('Invalid confirmation');
      remoteHost().confirmPairing(id, allow);
    })
  );
  handle(IPC_CHANNELS.REMOTE_REVOKE, (_event, id: unknown) =>
    result(() => {
      if (!text(id)) throw new Error('Invalid device');
      remoteHost().revoke(id);
    })
  );
  handle(IPC_CHANNELS.REMOTE_RENAME, (_event, id: unknown, name: unknown) =>
    result(() => {
      if (!text(id) || !text(name)) throw new Error('Invalid device name');
      remoteHost().updateDevice(id, { name });
    })
  );
  handle(IPC_CHANNELS.REMOTE_SET_SCOPE, (_event, id: unknown, scope: unknown) =>
    result(() => {
      if (!text(id) || !isPairScope(scope)) throw new Error('Invalid device scope');
      remoteHost().updateDevice(id, { scope });
    })
  );
  handle(IPC_CHANNELS.REMOTE_SET_RELAY, (_event, link: unknown) =>
    result(() => {
      if (typeof link !== 'string' || link.length > 4096) throw new Error('Invalid relay link');
      remoteHost().configureRelay(link);
    })
  );
  handle(IPC_CHANNELS.REMOTE_SET_DIRECT, (_event, enabled: unknown, port: unknown) =>
    result(() => {
      if (
        typeof enabled !== 'boolean' ||
        typeof port !== 'number' ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535
      )
        throw new Error('Invalid direct listener');
      return remoteHost().configureDirect(enabled, port);
    })
  );
  handle(IPC_CHANNELS.REMOTE_HOST_RENAME, (_event, name: unknown) =>
    result(() => {
      if (!text(name)) throw new Error('Invalid host name');
      remoteHost().renameHost(name);
    })
  );
  ipcMain.on(IPC_CHANNELS.REMOTE_CATALOG, (event, payload: unknown) => {
    if (!isMainWebContents(event.sender.id)) return;
    updateRemoteCatalog(payload);
  });
}
