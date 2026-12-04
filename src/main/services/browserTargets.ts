/**
 * 每个会话用哪个浏览器。这里只存选择，不判断可用性 ——
 * 外置是否连得上由 bridge 回答。
 */

import type { BrowserTarget } from '@shared/browser/target';

/**
 * 切到外置前的可用性判定。返回 null 表示可以。
 *
 * 不可用时必须拒绝，绝不静默落回内置：用户会以为操作发生在自己的浏览器里，
 * 而实际落在了另一个浏览器里。
 */
export function externalBrowserUnavailableReason(state: {
  bridgeRunning: boolean;
  connected: boolean;
}): string | null {
  if (!state.bridgeRunning) return 'The external browser bridge is not running. Restart CodeKiln.';
  if (!state.connected)
    return 'No browser is connected to CodeKiln. Install the extension, paste the pairing token, and keep the browser open.';
  return null;
}

export class BrowserTargetRegistry {
  private readonly bySession = new Map<string, BrowserTarget>();

  get(sessionId: string): BrowserTarget {
    return this.bySession.get(sessionId) ?? 'builtin';
  }

  set(sessionId: string, target: BrowserTarget): void {
    if (target === 'builtin') {
      this.bySession.delete(sessionId);
      return;
    }
    this.bySession.set(sessionId, target);
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
  }

  externalSessions(): string[] {
    return [...this.bySession.entries()]
      .filter(([, target]) => target === 'external')
      .map(([sessionId]) => sessionId);
  }
}
