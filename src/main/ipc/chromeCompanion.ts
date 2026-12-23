import { IPC_CHANNELS } from '@shared/types';
import { clipboard, type IpcMainInvokeEvent, ipcMain } from 'electron';
import {
  chromeCompanionPairingToken,
  getChromeCompanionStatus,
  onChromeCompanionStatus,
  regenerateChromeCompanionToken,
} from '../services/chromeCompanion';
import { sendToAllWindows } from '../windows/createAppWindow';
import { isMainWebContents } from '../windows/MainWindow';
import { isSettingsWebContents } from '../windows/SettingsWindow';

const allowedSender = ({ sender, senderFrame }: IpcMainInvokeEvent): boolean =>
  !!senderFrame &&
  senderFrame === sender.mainFrame &&
  (isMainWebContents(sender.id) || isSettingsWebContents(sender.id));

export function registerChromeCompanionHandlers(): void {
  onChromeCompanionStatus((status) => {
    sendToAllWindows(IPC_CHANNELS.CHROME_COMPANION_STATUS_CHANGED, status);
  });

  ipcMain.handle(IPC_CHANNELS.CHROME_COMPANION_STATUS, (event) => {
    if (!allowedSender(event)) {
      return {
        listening: false,
        port: null,
        connected: false,
        activeTabs: 0,
        sessionCount: 0,
      };
    }
    return getChromeCompanionStatus();
  });

  ipcMain.handle(IPC_CHANNELS.CHROME_COMPANION_COPY_TOKEN, (event) => {
    if (!allowedSender(event)) return { ok: false };
    try {
      const token = chromeCompanionPairingToken();
      if (!token) return { ok: false };
      clipboard.writeText(token);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });
  ipcMain.handle(IPC_CHANNELS.CHROME_COMPANION_REGENERATE_TOKEN, (event) => {
    if (!allowedSender(event)) {
      return { ok: false, error: 'forbidden' };
    }
    try {
      const status = regenerateChromeCompanionToken();
      return { ok: true, status };
    } catch {
      return {
        ok: false,
        error: 'Failed to regenerate token',
      };
    }
  });
}
