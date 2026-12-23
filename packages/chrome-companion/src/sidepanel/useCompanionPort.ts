import type { CompanionTabSummary } from '@shared/chromeCompanion/protocol';
import * as React from 'react';
import {
  type CompanionUiState,
  createInitialCompanionState,
  isAdoptableTabUrl,
  type PanelToBackgroundMessage,
  parseBackgroundMessage,
  resetSession,
} from '../background/state';

export const MAX_PROMPT_LENGTH = 200_000;

function sameSession(prev: CompanionUiState, next: CompanionUiState) {
  return prev.sessionId === next.sessionId && prev.generation === next.generation;
}

function ownsPreview(state: CompanionUiState, tabId?: number, turnId?: string) {
  return (
    state.connection === 'connected' &&
    state.running &&
    tabId !== undefined &&
    !!turnId &&
    state.browserActivity?.tabId === tabId &&
    state.browserActivity.turnId === turnId &&
    state.managedTabs.some((tab) => tab.tabId === tabId)
  );
}

function canSubmit(state: CompanionUiState) {
  return state.connection === 'connected' && !state.running && !state.submitting;
}

interface AttachmentState {
  attached: CompanionTabSummary | null;
  manual: boolean;
  autoPaused: boolean;
  lastActiveTabId: number | null;
  lastAutoAdopt: boolean;
}

const INITIAL_ATTACHMENT: AttachmentState = {
  attached: null,
  manual: false,
  autoPaused: false,
  lastActiveTabId: null,
  lastAutoAdopt: false,
};

function reduceAttachment(
  prev: AttachmentState,
  next: CompanionUiState,
  sessionChanged: boolean
): AttachmentState {
  if (sessionChanged || next.connection !== 'connected') {
    return { ...INITIAL_ATTACHMENT, lastAutoAdopt: next.settings.autoAdoptCurrentTab };
  }
  const cur = next.currentBrowserTab;
  const shareable = cur !== null && isAdoptableTabUrl(cur.url);
  const activeTabId = cur?.tabId ?? null;
  const autoPaused =
    prev.autoPaused &&
    activeTabId === prev.lastActiveTabId &&
    next.settings.autoAdoptCurrentTab === prev.lastAutoAdopt;
  let attached = prev.attached;
  let manual = prev.manual;
  if (attached !== null) {
    if (!manual) {
      // 自动挂载的芯片跟随当前活动标签页；手动点击挂载的芯片在用户点 × 前保持不变。
      if (!next.settings.autoAdoptCurrentTab || !shareable) attached = null;
      else attached = cur;
    }
  } else if (!autoPaused && next.settings.autoAdoptCurrentTab && shareable) {
    attached = cur;
    manual = false;
  }
  return {
    attached,
    manual,
    autoPaused,
    lastActiveTabId: activeTabId,
    lastAutoAdopt: next.settings.autoAdoptCurrentTab,
  };
}

// The Port may have already delivered a replacement request before React commits the next view.
function isCurrentResponse(
  message: Extract<PanelToBackgroundMessage, { type: 'respond_ask' | 'respond_approval' }>,
  rendered: CompanionUiState,
  current: CompanionUiState
) {
  if (
    !current.sessionId ||
    !sameSession(rendered, current) ||
    rendered.browserActivity?.turnId !== current.browserActivity?.turnId ||
    current.connection !== 'connected'
  )
    return false;
  const key = message.type === 'respond_ask' ? 'pendingAsks' : 'pendingApprovals';
  const shown = rendered[key].find((req) => req.requestId === message.requestId);
  const matches = current[key].filter((req) => req.requestId === message.requestId);
  const req = matches[0];
  if (!req || matches.length !== 1 || JSON.stringify(shown) !== JSON.stringify(req)) return false;
  if (req.expiresAt !== undefined && req.expiresAt <= Date.now()) return false;
  if (message.type === 'respond_approval') {
    return (
      'tool' in req &&
      req.phase !== 'reviewing' &&
      !(req.protected && message.decision === 'allowSession')
    );
  }
  return 'question' in req && (!req.selectionOnly || req.options?.includes(message.answer));
}

export function useCompanionPort() {
  const [state, setState] = React.useState(() => createInitialCompanionState());
  const latest = React.useRef(state);
  const [input, setInput] = React.useState('');
  const [waiting, setWaiting] = React.useState(false);
  const [attachment, setAttachment] = React.useState<AttachmentState>(INITIAL_ATTACHMENT);
  const attachmentRef = React.useRef(attachment);
  const pending = React.useRef<{ requestId: string; clearDraft: boolean } | null>(null);
  const post = React.useRef<((message: PanelToBackgroundMessage) => boolean) | null>(null);

  const updateAttachment = React.useCallback((next: AttachmentState) => {
    attachmentRef.current = next;
    setAttachment(next);
  }, []);

  const resetPending = React.useCallback(() => {
    pending.current = null;
    setWaiting(false);
  }, []);

  const snapshot = React.useCallback(
    (next: CompanionUiState) => {
      const prev = latest.current;
      const sessionChanged =
        next.connection !== 'connected' || Boolean(prev.sessionId && !sameSession(prev, next));
      if (sessionChanged) resetPending();
      updateAttachment(reduceAttachment(attachmentRef.current, next, sessionChanged));
      const { browserPreviewUrl, browserPreviewTabId, browserPreviewTurnId } = prev;
      if (
        sameSession(prev, next) &&
        browserPreviewUrl &&
        ownsPreview(next, browserPreviewTabId, browserPreviewTurnId)
      ) {
        next = { ...next, browserPreviewUrl, browserPreviewTabId, browserPreviewTurnId };
      }
      latest.current = next;
      setState(next);
    },
    [resetPending, updateAttachment]
  );

  React.useEffect(() => {
    let timer: number | undefined;
    let cleanup: (() => void) | undefined;

    function reconnect() {
      cleanup?.();
      const prev = latest.current;
      snapshot({
        ...prev,
        connection: 'disconnected',
        connectionError: '侧边栏连接已断开，正在重连…',
        running: false,
        submitting: false,
        pendingAsks: [],
        pendingApprovals: [],
        browserActivity: null,
        browserPreviewUrl: undefined,
        browserPreviewTabId: undefined,
        browserPreviewTurnId: undefined,
      });
      timer = window.setTimeout(connect, 400);
    }

    function connect() {
      try {
        const port = chrome.runtime.connect({ name: 'codekiln-sidepanel' });
        const onMessage = (raw: unknown) => {
          const msg = parseBackgroundMessage(raw);
          if (!msg) return;
          if (msg.type === 'state') {
            snapshot(msg.state);
          } else if (msg.type === 'preview') {
            const prev = latest.current;
            if (!ownsPreview(prev, msg.tabId, msg.turnId)) return;
            latest.current = {
              ...prev,
              browserPreviewUrl: msg.url,
              browserPreviewTabId: msg.tabId,
              browserPreviewTurnId: msg.turnId,
            };
            setState(latest.current);
          } else if (msg.type === 'prompt_result' && msg.requestId === pending.current?.requestId) {
            if (msg.ok && pending.current.clearDraft) setInput('');
            resetPending();
          }
        };
        cleanup = () => {
          cleanup = undefined;
          post.current = null;
          port.onMessage.removeListener(onMessage);
          port.onDisconnect.removeListener(reconnect);
          port.disconnect();
        };
        port.onMessage.addListener(onMessage);
        port.onDisconnect.addListener(reconnect);
        post.current = (message) => {
          try {
            port.postMessage(message);
            return true;
          } catch {
            // Rehydrate first. Never replay prompts or decisions against another session.
            reconnect();
            return false;
          }
        };
        post.current({ type: 'get_state' });
      } catch {
        reconnect();
      }
    }
    connect();
    return () => {
      window.clearTimeout(timer);
      cleanup?.();
    };
  }, [resetPending, snapshot]);

  function send(message: PanelToBackgroundMessage) {
    if (
      (message.type === 'respond_approval' || message.type === 'respond_ask') &&
      !isCurrentResponse(message, state, latest.current)
    )
      return false;
    if (!post.current?.(message)) return false;
    if (message.type === 'new_chat') {
      resetPending();
      setInput('');
      snapshot(resetSession(latest.current));
    }
    return true;
  }

  function submit(suggestion?: string) {
    const text = (suggestion ?? input).trim();
    if (!text || text.length > MAX_PROMPT_LENGTH || pending.current || !canSubmit(latest.current))
      return;
    const target = attachmentRef.current.attached;
    const includeTab = target !== null && isAdoptableTabUrl(target.url);
    const requestId = crypto.randomUUID();
    pending.current = { requestId, clearDraft: suggestion === undefined };
    setWaiting(true);
    const message: PanelToBackgroundMessage =
      includeTab && target
        ? {
            type: 'send_prompt',
            requestId,
            text,
            includeCurrentPage: true,
            contextTab: { tabId: target.tabId, url: target.url },
          }
        : { type: 'send_prompt', requestId, text, includeCurrentPage: false };
    if (!send(message)) resetPending();
  }

  function attachCurrentTab() {
    const cur = latest.current.currentBrowserTab;
    if (!cur || !isAdoptableTabUrl(cur.url)) return;
    updateAttachment({
      attached: cur,
      manual: true,
      autoPaused: false,
      lastActiveTabId: cur.tabId,
      lastAutoAdopt: latest.current.settings.autoAdoptCurrentTab,
    });
  }

  function detachAttachment() {
    updateAttachment({
      attached: null,
      manual: false,
      autoPaused: true,
      lastActiveTabId: latest.current.currentBrowserTab?.tabId ?? null,
      lastAutoAdopt: latest.current.settings.autoAdoptCurrentTab,
    });
  }

  function editInput(value: string) {
    if (pending.current) pending.current.clearDraft = false;
    setInput(value);
  }

  return {
    state,
    send,
    input,
    editInput,
    submit,
    ready: canSubmit(state) && !waiting,
    attachedTab: attachment.attached,
    attachCurrentTab,
    detachAttachment,
  };
}
