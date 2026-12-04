import { homedir } from 'node:os';
import type {
  BrowserTarget,
  ExternalBrowserChange,
  ExternalBrowserUiState,
} from '@shared/browser/target';
import { app } from 'electron';
import { nativeBrowserEndpointPath, registerBrowserNativeHost } from './browserNativeRegistration';
import {
  BrowserTargetRegistry,
  externalBrowserUnavailableReason as unavailableReasonFor,
} from './browserTargets';
import { ExternalBrowserBridge } from './externalBrowserBridge';
import { ExternalBrowserHost } from './externalBrowserHost';

/**
 * 外置浏览器在 Main 的单例：桥、后端与会话选择。
 * 只有原生宿主与 Main 共享本用户的连接端点，worker / renderer 不接触。
 */

let bridge: ExternalBrowserBridge | null = null;
let host: ExternalBrowserHost | null = null;
const connectionListeners = new Set<(event: ExternalBrowserChange) => void>();

export const browserTargets = new BrowserTargetRegistry();

/** 连接状态或任一会话的选择变化：其他窗口和模型切换也会同步。 */
export function onExternalBrowserChange(
  listener: (event: ExternalBrowserChange) => void
): () => void {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
}

function notify(event: ExternalBrowserChange): void {
  for (const listener of connectionListeners) listener(event);
}

export function startExternalBrowserBridge(): void {
  // Dev can run alongside a packaged install; never replace its registered host.
  if (bridge || !app.isPackaged) return;
  const platform = process.platform;
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') return;
  const home = homedir();
  void (async () => {
    const created = new ExternalBrowserBridge({
      endpointPath: nativeBrowserEndpointPath(platform, home, process.env),
    });
    const createdHost = new ExternalBrowserHost(() => (created.isConnected() ? created : null));
    // 断开即作废：ref、tab 记忆、会话绑定都属于上一代连接。
    created.onConnectionChange((connected) => {
      createdHost.reset();
      notify({ connected });
    });
    bridge = created;
    host = createdHost;
    await registerBrowserNativeHost({
      platform,
      home,
      env: process.env,
      resources: process.resourcesPath,
    });
    if (bridge !== created) return;
    await created.start();
    if (bridge === created) notify({ connected: created.isConnected() });
  })().catch((error: unknown) => {
    console.warn('[browser] external bridge did not start:', error);
  });
}

export async function stopExternalBrowserBridge(): Promise<void> {
  const current = bridge;
  bridge = null;
  host = null;
  for (const sessionId of browserTargets.externalSessions()) browserTargets.clear(sessionId);
  await current?.stop();
}

export function externalBrowserHost(): ExternalBrowserHost | null {
  return host;
}

export function externalBrowserUnavailableReason(): string | null {
  if (!app.isPackaged) return 'Use the installed CodeKiln app to connect your browser.';
  return unavailableReasonFor({
    bridgeRunning: bridge?.isListening() ?? false,
    connected: bridge?.isConnected() ?? false,
  });
}

export function setBrowserTarget(sessionId: string, target: BrowserTarget): BrowserTarget {
  if (target === 'external') {
    const reason = externalBrowserUnavailableReason();
    if (reason) throw new Error(reason);
  }
  const previous = browserTargets.get(sessionId);
  browserTargets.set(sessionId, target);
  if (target !== previous) notify({ sessionId, connected: bridge?.isConnected() ?? false });
  return browserTargets.get(sessionId);
}

export function externalBrowserState(sessionId: string): ExternalBrowserUiState {
  const hello = bridge?.hello() ?? null;
  return {
    target: browserTargets.get(sessionId),
    connected: bridge?.isConnected() ?? false,
    browser: hello?.browser || null,
    engine: hello?.engine || null,
    unavailableReason: externalBrowserUnavailableReason(),
  };
}
