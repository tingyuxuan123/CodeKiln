import { IPC_CHANNELS } from '@shared/types';
import { expect, it, vi } from 'vitest';
import { registerChromeCompanionHandlers } from './chromeCompanion';

const f = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown) => unknown>(),
  copy: vi.fn(),
  rotate: vi.fn(),
  send: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, fn: (event: unknown) => unknown) => f.handlers.set(name, fn) },
  clipboard: { writeText: f.copy },
}));
vi.mock('../windows/createAppWindow', () => ({ sendToAllWindows: f.send }));
vi.mock('../windows/MainWindow', () => ({ isMainWebContents: (id: number) => id === 5 }));
vi.mock('../windows/SettingsWindow', () => ({ isSettingsWebContents: () => false }));
vi.mock('../services/chromeCompanion', () => ({
  getChromeCompanionStatus: () => ({ listening: true }),
  onChromeCompanionStatus: vi.fn(),
  regenerateChromeCompanionToken: f.rotate,
  chromeCompanionPairingToken: () => 'test token',
}));
it('only the permitted top frame can copy or rotate; the token never crosses IPC', () => {
  registerChromeCompanionHandlers();
  const mainFrame = {};
  const sender = { id: 5, mainFrame };
  const rotate = f.handlers.get(IPC_CHANNELS.CHROME_COMPANION_REGENERATE_TOKEN)!;
  const copy = f.handlers.get(IPC_CHANNELS.CHROME_COMPANION_COPY_TOKEN)!;
  for (const event of [
    { sender, senderFrame: {} },
    { sender, senderFrame: null },
    { sender: { id: 6, mainFrame }, senderFrame: mainFrame },
  ]) {
    expect(rotate(event)).toMatchObject({ ok: false });
    expect(copy(event)).toMatchObject({ ok: false });
  }
  expect(f.rotate).not.toHaveBeenCalled();
  expect(f.copy).not.toHaveBeenCalled();
  expect(copy({ sender, senderFrame: mainFrame })).toEqual({ ok: true });
  expect(f.copy).toHaveBeenCalledWith('test token');
});
