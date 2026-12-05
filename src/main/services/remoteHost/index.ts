import path from 'node:path';
import type { RendererAgentEvent } from '@shared/types/agent';
import type { RemoteStatus } from '@shared/types/remote';
import { app, powerSaveBlocker, safeStorage } from 'electron';
import { readTrayPreventDisplaySleep, readTraySleepPolicy } from '../../ipc/settings';
import { setPinnedSessions } from '../agentHost';
import { startPairNetworkWatch } from '../pairNetworkWatch';
import {
  applyPairPowerTaskEvent,
  powerSaveBlockerKind,
  shouldHoldPairPowerKeepAlive,
} from '../pairPowerKeepAlive';
import { RemoteHost } from './server';
import { RemoteStore } from './store';

let host: RemoteHost | undefined;
let startupError: string | undefined;
let stopNetwork: (() => void) | undefined;
let running = new Set<string>();
let blocker: number | undefined;
let blockerKind: string | undefined;
const listeners = new Set<() => void>();
export function onRemoteStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function changed(): void {
  for (const listener of listeners) listener();
}
export function remoteHost(): RemoteHost {
  if (!host) throw new Error(startupError ?? 'Remote host has not started');
  return host;
}
export function getRemoteStatus(): RemoteStatus {
  return (
    host?.status() ?? {
      name: '',
      secureStorage: false,
      ...(startupError ? { error: startupError } : {}),
      relay: { state: 'disconnected', pinned: false },
      direct: { enabled: false, port: 8799, addresses: [] },
      devices: [],
    }
  );
}
export async function startRemoteHost(): Promise<void> {
  if (host) return;
  try {
    const store = new RemoteStore({
      file: path.join(app.getPath('userData'), 'remote', 'host.json'),
      secure: {
        available: () =>
          safeStorage.isEncryptionAvailable() &&
          (process.platform !== 'linux' ||
            safeStorage.getSelectedStorageBackend() !== 'basic_text'),
        encrypt: (value) => safeStorage.encryptString(value),
        decrypt: (value) => safeStorage.decryptString(value),
      },
    });
    host = new RemoteHost(store, { onSubscriptions: (ids) => setPinnedSessions('remote', ids) });
    host.onStatus(changed);
    await host.start();
    stopNetwork = startPairNetworkWatch({ onChange: () => host?.addressesChanged() });
  } catch (error) {
    startupError = error instanceof Error ? error.message : 'Remote host unavailable';
  }
  refreshPowerKeepAlive();
  changed();
}
export function stopRemoteHost(): void {
  stopNetwork?.();
  stopNetwork = undefined;
  const previous = host;
  host = undefined;
  void previous?.stop();
  if (blocker !== undefined) powerSaveBlocker.stop(blocker);
  blocker = undefined;
  blockerKind = undefined;
}
export function forwardAgentEvent(event: RendererAgentEvent): void {
  running = applyPairPowerTaskEvent(running, event);
  refreshPowerKeepAlive();
  host?.forwardAgentEvent(event);
}
export function refreshPowerKeepAlive(): void {
  const hold = shouldHoldPairPowerKeepAlive(readTraySleepPolicy(), running.size);
  const kind = powerSaveBlockerKind(readTrayPreventDisplaySleep());
  if (
    blocker !== undefined &&
    (!hold || kind !== blockerKind || !powerSaveBlocker.isStarted(blocker))
  ) {
    powerSaveBlocker.stop(blocker);
    blocker = undefined;
  }
  if (hold && blocker === undefined) {
    blocker = powerSaveBlocker.start(kind);
    blockerKind = kind;
  }
}
