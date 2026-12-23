import path from 'node:path';
import type { ChromeCompanionStatus } from '@shared/chromeCompanion/protocol';
import type { BrowserOp, RendererAgentEvent } from '@shared/types/agent';
import { app } from 'electron';
import { ChromeCompanionBridge } from './bridge';
import { ChromeCompanionBrowserHost } from './browserHost';
import { ChromeCompanionSessionController, type CompanionAgentRuntime } from './sessionController';

let bridge: ChromeCompanionBridge | null = null;
let companionBrowserHost: ChromeCompanionBrowserHost | null = null;
let sessionController: ChromeCompanionSessionController | null = null;
let runtimeRef: CompanionAgentRuntime | null = null;

const statusListeners = new Set<(status: ChromeCompanionStatus) => void>();

function notifyStatus(status: ChromeCompanionStatus): void {
  for (const listener of statusListeners) listener(status);
}

function ensureInitialized(): {
  bridge: ChromeCompanionBridge;
  browserHost: ChromeCompanionBrowserHost;
  controller: ChromeCompanionSessionController;
} {
  if (bridge && companionBrowserHost && sessionController) {
    return { bridge, browserHost: companionBrowserHost, controller: sessionController };
  }

  const tokenPath = path.join(app.getPath('userData'), 'chrome-companion', 'token');
  const nextBridge = new ChromeCompanionBridge({
    tokenPath,
    onDisconnect: (reset) => {
      nextBrowserHost.invalidateTab();
      nextController.disconnected(reset);
    },
    getAuthPayload: async () => {
      const catalog = runtimeRef ? await runtimeRef.listModels() : { models: [] };
      return {
        hostName: 'CodeKiln',
        ...(catalog.defaultModel ? { defaultModel: catalog.defaultModel } : {}),
        models: catalog.models,
      };
    },
    getSessionCount: () => sessionController?.sessionCount() ?? 0,
  });

  const nextController = new ChromeCompanionSessionController({
    pushEvent: (sessionId, event, generation, seq) =>
      nextBridge.pushAgentEvent(sessionId, event, generation, seq),
    onTurnStarted: (sessionId, turnId, tabId) => {
      if (tabId !== undefined) {
        if (!nextBridge.tabs().some((t) => t.tabId === tabId)) throw new Error('No longer managed');
        nextBrowserHost.setSessionTab(sessionId, tabId);
      }
      nextBridge.setTurn(turnId);
    },
    onSessionsChanged: () => nextBridge.notifyStatusChanged(),
    onTurnFinished: (sessionId) => {
      void nextBrowserHost.finishTurn(sessionId);
      nextBridge.setTurn(undefined);
    },
  });
  if (runtimeRef) nextController.setRuntime(runtimeRef);

  const nextBrowserHost = new ChromeCompanionBrowserHost(nextBridge, {
    assistantName: () => nextBridge.currentAssistantName(),
    onActivity: (activity) => {
      nextController.pushBrowserActivity(activity.sessionId, activity);
    },
  });

  nextBridge.onTabsChanged((tabs) => nextBrowserHost.syncTabs(tabs));
  nextBridge.setRequestHandler((method, params, signal) =>
    nextController.handleRequest(method, params, signal)
  );
  nextBridge.onTakeover((event) => {
    nextBrowserHost.invalidateTab(event.tabId);
    void nextController.handleTakeover(event);
  });
  nextBridge.onStatusChange(notifyStatus);

  bridge = nextBridge;
  companionBrowserHost = nextBrowserHost;
  sessionController = nextController;
  return { bridge: nextBridge, browserHost: nextBrowserHost, controller: nextController };
}

export function configureChromeCompanionAgent(runtime: CompanionAgentRuntime): void {
  runtimeRef = runtime;
  sessionController?.setRuntime(runtime);
}

export async function startChromeCompanion(): Promise<void> {
  try {
    const { bridge: activeBridge } = ensureInitialized();
    await activeBridge.start();
  } catch (error) {
    console.warn('[chrome-companion] bridge failed to start:', error);
  }
}

export async function stopChromeCompanion(): Promise<void> {
  if (!bridge) return;
  const active = bridge;
  bridge = null;
  companionBrowserHost = null;
  sessionController = null;
  await active.stop();
}

export function getChromeCompanionStatus(): ChromeCompanionStatus {
  if (!bridge) {
    return {
      listening: false,
      port: null,
      connected: false,
      activeTabs: 0,
      sessionCount: 0,
    };
  }
  return bridge.status();
}

export function chromeCompanionPairingToken() {
  return bridge?.pairingToken();
}

export function regenerateChromeCompanionToken(): ChromeCompanionStatus {
  const { bridge: activeBridge } = ensureInitialized();
  activeBridge.regenerateToken();
  return activeBridge.status();
}

export function onChromeCompanionStatus(
  listener: (status: ChromeCompanionStatus) => void
): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

export function isChromeCompanionSession(sessionId: string): boolean {
  return sessionController?.isCompanionSession(sessionId) ?? false;
}

export function clearChromeCompanionSession(sessionId: string): void {
  companionBrowserHost?.clearSession(sessionId);
}

export function invokeChromeCompanionBrowser(
  sessionId: string,
  op: BrowserOp,
  params: unknown,
  options?: { signal?: AbortSignal; guard?: () => void }
): Promise<unknown> {
  if (!companionBrowserHost || !sessionController?.canInvoke(sessionId)) {
    return Promise.reject(new Error('Chrome Companion host is not initialized'));
  }
  return companionBrowserHost.invoke(sessionId, op, params, options);
}

export function forwardChromeCompanionAgentEvent(event: RendererAgentEvent): void {
  sessionController?.observeAgentEvent(event);
}
