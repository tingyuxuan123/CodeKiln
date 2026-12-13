import type { BrowserAutomation } from '@shared/types/browser';
import { useSyncExternalStore } from 'react';

// A short-lived projection, indexed by tab so closure or the next call removes the
// previous entry. Never write progress to the conversation or its persisted history.
interface LiveTab {
  owner: string;
  tabId: string;
  state: BrowserAutomation;
}
const tabs = new Map<string, LiveTab>();
const subscribers = new Set<() => void>();
const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
};
const idle = () => () => {};

export function updateBrowserProgress(owner: string, tabId: string, state?: BrowserAutomation) {
  if (state?.toolCallId) tabs.set(tabId, { owner, tabId, state });
  else if (tabs.get(tabId)?.owner !== owner || !tabs.delete(tabId)) return;
  for (const notify of subscribers) notify();
}

export function useBrowserProgress(owner: string | null, callId?: string) {
  const current = () => {
    if (!owner || !callId) return undefined;
    for (const tab of tabs.values()) {
      if (tab.owner === owner && tab.state.toolCallId === callId) return tab;
    }
  };
  return useSyncExternalStore(owner && callId ? subscribe : idle, current, current);
}
