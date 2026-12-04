import { join } from 'node:path';
import type { BrowserTarget, ExternalBrowserUiState } from '@shared/browser/target';
import { app } from 'electron';
import {
  BrowserTargetRegistry,
  externalBrowserUnavailableReason as unavailableReasonFor,
} from './browserTargets';
import { ExternalBrowserBridge } from './externalBrowserBridge';
import { ExternalBrowserHost } from './externalBrowserHost';

/**
 * 外置浏览器在 Main 的单例：桥、后端与会话选择。
 * 只有这里知道令牌文件在哪，worker / renderer 都拿不到路径。
 */

let bridge: ExternalBrowserBridge | null = null;
let host: ExternalBrowserHost | null = null;
const connectionListeners = new Set<(connected: boolean) => void>();

export const browserTargets = new BrowserTargetRegistry();

/** 连接状态变化：渲染层据此刷新开关与提示。 */
export function onExternalBrowserChange(listener: (connected: boolean) => void): () => void {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
}

export function startExternalBrowserBridge(): void {
  if (bridge) return;
  const created = new ExternalBrowserBridge({
    tokenPath: join(app.getPath('userData'), 'browser-bridge-token'),
  });
  const createdHost = new ExternalBrowserHost(() => (created.isConnected() ? created : null));
  // 断开即作废：ref、tab 记忆、会话绑定都属于上一代连接。
  created.onConnectionChange((connected) => {
    createdHost.reset();
    for (const listener of connectionListeners) listener(connected);
  });
  bridge = created;
  host = createdHost;
  void created.start().catch((error: unknown) => {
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

export function externalBrowserBridge(): ExternalBrowserBridge | null {
  return bridge;
}

export function externalBrowserHost(): ExternalBrowserHost | null {
  return host;
}

export function externalBrowserUnavailableReason(): string | null {
  return unavailableReasonFor({
    bridgeRunning: bridge !== null,
    connected: bridge?.isConnected() ?? false,
  });
}

export function setBrowserTarget(sessionId: string, target: BrowserTarget): BrowserTarget {
  if (target === 'external') {
    const reason = externalBrowserUnavailableReason();
    if (reason) throw new Error(reason);
  }
  browserTargets.set(sessionId, target);
  return browserTargets.get(sessionId);
}

export function externalBrowserState(sessionId: string): ExternalBrowserUiState {
  const hello = bridge?.hello() ?? null;
  return {
    target: browserTargets.get(sessionId),
    connected: bridge?.isConnected() ?? false,
    browser: hello?.browser || null,
    engine: hello?.engine || null,
    pairingToken: bridge?.pairingToken() ?? null,
    unavailableReason: externalBrowserUnavailableReason(),
  };
}
