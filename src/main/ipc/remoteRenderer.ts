import { randomUUID } from 'node:crypto';
import { IPC_CHANNELS } from '@shared/types';
import type { RemoteRendererAction } from '@shared/types/remote';
import { ipcMain } from 'electron';
import { sendToWindow } from '../windows/createAppWindow';
import { getMainWindow, isMainWebContents } from '../windows/MainWindow';

const pending = new Map<string, { resolve(): void; reject(error: Error): void }>();
/** A timeout is an unknown outcome: callers must not replay a mutating action with a new id. */
export function requestRemoteRendererAction(action: RemoteRendererAction): Promise<void> {
  const window = getMainWindow();
  if (!window || window.isDestroyed() || pending.size >= 128)
    return Promise.reject(new Error('Desktop UI is unavailable'));
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Desktop acknowledgement timed out; outcome unknown'));
    }, 10_000);
    timer.unref();
    pending.set(id, {
      resolve: () => {
        clearTimeout(timer);
        resolve();
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    sendToWindow(window, IPC_CHANNELS.REMOTE_RENDERER_REQUEST, { id, action });
  });
}
export function registerRemoteRendererAck(): void {
  ipcMain.on(IPC_CHANNELS.REMOTE_RENDERER_ACK, (event, value: unknown) => {
    if (
      !isMainWebContents(event.sender.id) ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    )
      return;
    const row = value as Record<string, unknown>;
    if (
      typeof row.id !== 'string' ||
      typeof row.ok !== 'boolean' ||
      (row.error !== undefined && (typeof row.error !== 'string' || row.error.length > 1024))
    )
      return;
    const request = pending.get(row.id);
    if (!request) return;
    pending.delete(row.id);
    if (row.ok) request.resolve();
    else
      request.reject(
        new Error(typeof row.error === 'string' ? row.error : 'Desktop rejected the action')
      );
  });
}
