import {
  type CompanionAgentEvent,
  type CompanionHostMessage,
  type CompanionMessage,
  type CompanionModelOption,
  type CompanionModelRef,
  type CompanionSnapshot,
  type CompanionTabSummary,
  isActivity,
  isApproval,
  isApprovalDecision,
  isAsk,
  isCompanionMessage,
  isIndex,
  isNonEmptyString,
  isRecord,
  parseCompanionTabSummary,
  parseModelOption,
  parseModelRef,
} from '@shared/chromeCompanion/protocol';
import type { ApprovalDecision, ApprovalRequestInfo, AskRequestInfo } from '@shared/types/agent';

export interface CompanionSettings {
  token: string;
  assistantName: string;
  avatarEmoji: string;
  autoAdoptCurrentTab: boolean;
  selectedModel?: CompanionModelRef;
}

export interface BrowserActivityState {
  turnId?: string;
  active: boolean;
  label?: string;
  tabId?: number;
  url?: string;
  title?: string;
}

export interface CompanionUiState {
  connection: 'unpaired' | 'connecting' | 'connected' | 'disconnected';
  connectionError?: string;
  port: number | null;
  hostName: string;
  settings: CompanionSettings;
  models: CompanionModelOption[];
  defaultModel?: CompanionModelRef;
  sessionId: string | null;
  generation?: string;
  seq: number;
  baseIndex: number;
  needsSnapshot?: boolean;
  submitting: boolean;
  sessionModel?: CompanionModelRef;
  running: boolean;
  lastError?: string;
  messages: CompanionMessage[];
  pendingApprovals: ApprovalRequestInfo[];
  pendingAsks: AskRequestInfo[];
  browserActivity: BrowserActivityState | null;
  browserPreviewUrl?: string;
  browserPreviewTabId?: number;
  browserPreviewTurnId?: string;
  managedTabs: CompanionTabSummary[];
  currentBrowserTab: CompanionTabSummary | null;
}

export type PanelToBackgroundMessage =
  | { type: 'get_state' }
  | { type: 'save_settings'; patch: Partial<CompanionSettings> }
  | { type: 'reconnect' }
  | {
      type: 'send_prompt';
      text: string;
      requestId: string;
      includeCurrentPage?: boolean;
      contextTab?: { tabId: number; url: string };
    }
  | { type: 'new_chat' }
  | { type: 'abort' }
  | { type: 'set_model'; providerId: string; modelId: string }
  | { type: 'respond_approval'; requestId: string; decision: ApprovalDecision }
  | { type: 'respond_ask'; requestId: string; answer: string }
  | { type: 'adopt_active_tab' }
  | { type: 'focus_tab'; tabId: number }
  | { type: 'close_tab'; tabId: number }
  | { type: 'open_tab'; url?: string }
  | { type: 'takeover_now' };

export type BackgroundToPanelMessage =
  | { type: 'prompt_result'; requestId: string; ok: boolean }
  | { type: 'preview'; turnId: string; tabId: number; url: string }
  | {
      type: 'state';
      state: CompanionUiState;
    };

export const DEFAULT_SETTINGS: CompanionSettings = {
  token: '',
  assistantName: '小满',
  avatarEmoji: '✨',
  autoAdoptCurrentTab: true,
};

export function sanitizeAssistantName(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_SETTINGS.assistantName;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_SETTINGS.assistantName;
  return trimmed.slice(0, 24);
}

export function isAdoptableTabUrl(url: string | undefined): boolean {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url);
    return (
      !parsed.username &&
      !parsed.password &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    );
  } catch {
    return false;
  }
}

export function createInitialCompanionState(
  settings: CompanionSettings = DEFAULT_SETTINGS
): CompanionUiState {
  return {
    connection: settings.token ? 'connecting' : 'unpaired',
    port: null,
    hostName: 'CodeKiln',
    settings,
    models: [],
    sessionId: null,
    seq: 0,
    baseIndex: 0,
    submitting: false,
    running: false,
    messages: [],
    pendingApprovals: [],
    pendingAsks: [],
    browserActivity: null,
    managedTabs: [],
    currentBrowserTab: null,
  };
}

export function resetSession(state: CompanionUiState): CompanionUiState {
  return {
    ...state,
    sessionId: null,
    generation: undefined,
    seq: 0,
    baseIndex: 0,
    needsSnapshot: false,
    submitting: false,
    sessionModel: undefined,
    running: false,
    lastError: undefined,
    messages: [],
    pendingApprovals: [],
    pendingAsks: [],
    browserActivity: null,
    browserPreviewUrl: undefined,
    browserPreviewTabId: undefined,
    browserPreviewTurnId: undefined,
  };
}

export function restoreSnapshot(state: CompanionUiState, s: CompanionSnapshot): CompanionUiState {
  return {
    ...resetSession(state),
    sessionId: s.sessionId,
    generation: s.generation,
    sessionModel: { providerId: s.providerId, modelId: s.modelId },
    seq: s.seq,
    baseIndex: s.baseIndex,
    messages: s.messages,
    pendingApprovals: s.pendingApprovals,
    pendingAsks: s.pendingAsks,
    running: s.status === 'running',
    lastError: s.lastError,
    browserActivity: s.turnId
      ? {
          active: s.status === 'running',
          turnId: s.turnId,
          tabId: s.messages.at(-1)?.companionTabId,
        }
      : null,
  };
}

export type AgentFrame = Extract<CompanionHostMessage, { type: 'agent_event' }>;
export function reduceFrame(state: CompanionUiState, frame: AgentFrame): CompanionUiState {
  if (frame.sessionId !== state.sessionId || frame.generation !== state.generation) return state;
  // Activity comes from Main, not the worker sequence. Never use it to grant a turn.
  if (frame.event.type === 'browser-activity') {
    if (!state.running || frame.event.turnId !== state.browserActivity?.turnId) return state;
    return applyCompanionEvent(state, frame.sessionId, frame.event);
  }
  if (frame.seq <= state.seq && frame.event.type !== 'session-ended') return state;
  const next = applyCompanionEvent(state, frame.sessionId, frame.event);
  return next.sessionId ? { ...next, seq: frame.seq } : next;
}

export function parsePanelMessage(raw: unknown): PanelToBackgroundMessage | null {
  if (!isRecord(raw)) return null;
  const { type, requestId } = raw;
  switch (type) {
    case 'get_state':
    case 'new_chat':
    case 'abort':
    case 'reconnect':
    case 'adopt_active_tab':
    case 'takeover_now':
      return { type };
    case 'focus_tab':
    case 'close_tab':
      return isIndex(raw.tabId) ? { type, tabId: raw.tabId } : null;
    case 'open_tab':
      return raw.url === undefined
        ? { type }
        : typeof raw.url === 'string' && isAdoptableTabUrl(raw.url)
          ? { type, url: raw.url }
          : null;
    case 'send_prompt': {
      if (
        !isNonEmptyString(requestId, 128) ||
        !isNonEmptyString(raw.text, 200000) ||
        (raw.includeCurrentPage !== undefined && typeof raw.includeCurrentPage !== 'boolean')
      )
        return null;
      let contextTab: { tabId: number; url: string } | undefined;
      if (raw.contextTab !== undefined) {
        if (
          !isRecord(raw.contextTab) ||
          !isIndex(raw.contextTab.tabId) ||
          typeof raw.contextTab.url !== 'string' ||
          raw.contextTab.url.length > 8192 ||
          !isAdoptableTabUrl(raw.contextTab.url)
        )
          return null;
        contextTab = { tabId: raw.contextTab.tabId, url: new URL(raw.contextTab.url).href };
      }
      return {
        type,
        requestId,
        text: raw.text,
        includeCurrentPage: raw.includeCurrentPage,
        ...(raw.includeCurrentPage === false || !contextTab ? {} : { contextTab }),
      };
    }
    case 'set_model': {
      const model = parseModelRef(raw);
      return model ? { type, ...model } : null;
    }
    case 'respond_approval':
      return isNonEmptyString(requestId, 256) && isApprovalDecision(raw.decision)
        ? { type, requestId, decision: raw.decision }
        : null;
    case 'respond_ask':
      return isNonEmptyString(requestId, 256) &&
        typeof raw.answer === 'string' &&
        raw.answer.length <= 50000
        ? { type, requestId, answer: raw.answer }
        : null;
    case 'save_settings': {
      if (!isRecord(raw.patch)) return null;
      const { token, assistantName, avatarEmoji, autoAdoptCurrentTab } = raw.patch;
      const patch: Partial<CompanionSettings> = {};
      if (token !== undefined) {
        if (typeof token !== 'string' || token.length > 256) return null;
        patch.token = token;
      }
      if (assistantName !== undefined) {
        if (typeof assistantName !== 'string') return null;
        patch.assistantName = sanitizeAssistantName(assistantName);
      }
      if (avatarEmoji !== undefined) {
        if (typeof avatarEmoji !== 'string') return null;
        patch.avatarEmoji = avatarEmoji.slice(0, 8);
      }
      if (autoAdoptCurrentTab !== undefined) {
        if (typeof autoAdoptCurrentTab !== 'boolean') return null;
        patch.autoAdoptCurrentTab = autoAdoptCurrentTab;
      }
      return { type, patch };
    }
    default:
      return null;
  }
}
function validState(s: unknown): s is CompanionUiState {
  return (
    isRecord(s) &&
    ['unpaired', 'connecting', 'connected', 'disconnected'].some((c) => s.connection === c) &&
    typeof s.running === 'boolean' &&
    typeof s.submitting === 'boolean' &&
    typeof s.hostName === 'string' &&
    (s.port === null || isIndex(s.port)) &&
    isIndex(s.seq) &&
    isIndex(s.baseIndex) &&
    (s.generation === undefined || isNonEmptyString(s.generation)) &&
    (s.connectionError === undefined || typeof s.connectionError === 'string') &&
    (s.lastError === undefined || typeof s.lastError === 'string') &&
    isRecord(s.settings) &&
    (s.settings.token === 'paired' || s.settings.token === '') &&
    typeof s.settings.assistantName === 'string' &&
    typeof s.settings.avatarEmoji === 'string' &&
    typeof s.settings.autoAdoptCurrentTab === 'boolean' &&
    [s.settings.selectedModel, s.sessionModel, s.defaultModel].every(
      (m) => m === undefined || parseModelRef(m)
    ) &&
    (s.sessionId === null || isNonEmptyString(s.sessionId)) &&
    Array.isArray(s.models) &&
    s.models.every(parseModelOption) &&
    Array.isArray(s.messages) &&
    s.messages.every(isCompanionMessage) &&
    Array.isArray(s.pendingApprovals) &&
    s.pendingApprovals.every(isApproval) &&
    Array.isArray(s.pendingAsks) &&
    s.pendingAsks.every(isAsk) &&
    (s.browserActivity === null || isActivity(s.browserActivity)) &&
    s.browserPreviewUrl === undefined &&
    Array.isArray(s.managedTabs) &&
    s.managedTabs.every(parseCompanionTabSummary) &&
    (s.currentBrowserTab === null || !!parseCompanionTabSummary(s.currentBrowserTab))
  );
}
export function parseBackgroundMessage(v: unknown): BackgroundToPanelMessage | null {
  if (!isRecord(v)) return null;
  if (v.type === 'state' && validState(v.state)) return { type: 'state', state: v.state };
  if (v.type === 'prompt_result' && isNonEmptyString(v.requestId, 128) && typeof v.ok === 'boolean')
    return { type: 'prompt_result', requestId: v.requestId, ok: v.ok };
  if (
    v.type === 'preview' &&
    isIndex(v.tabId) &&
    isNonEmptyString(v.turnId, 128) &&
    typeof v.url === 'string' &&
    v.url.length < 1000000 &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(v.url)
  )
    return { type: 'preview', turnId: v.turnId, tabId: v.tabId, url: v.url };
  return null;
}

export function applyCompanionEvent(
  state: CompanionUiState,
  sessionId: string,
  event: CompanionAgentEvent
): CompanionUiState {
  if (state.sessionId !== sessionId) return state;

  switch (event.type) {
    case 'session-ready':
      return {
        ...state,
        sessionModel: { providerId: event.providerId, modelId: event.modelId },
      };
    case 'session-ended':
      return {
        ...resetSession(state),
        lastError: event.reason,
      };
    case 'status':
      return {
        ...state,
        running: event.status === 'running' || state.running,
        ...(event.error ? { lastError: event.error } : {}),
      };
    case 'message-upsert': {
      const index = event.index - state.baseIndex;
      if (index < 0) return state;
      if (index > state.messages.length) return { ...state, needsSnapshot: true };
      const next = state.messages.slice();
      next[index] = event.message;
      const extra = Math.max(0, next.length - 500);
      return {
        ...state,
        messages: extra ? next.slice(extra) : next,
        baseIndex: state.baseIndex + extra,
      };
    }
    case 'messages-truncated':
      if (event.length < state.baseIndex || event.length > state.baseIndex + state.messages.length)
        return { ...state, needsSnapshot: true };
      return { ...state, messages: state.messages.slice(0, event.length - state.baseIndex) };
    case 'turn-completed':
    case 'turn-failed': {
      const messages = state.messages.slice(),
        last = messages.at(-1);
      if (last && (!event.turnId || last.companionTurnId === event.turnId))
        messages[messages.length - 1] = {
          ...last,
          ...(event.type === 'turn-failed'
            ? { companionError: event.error }
            : { companionAborted: event.aborted }),
        };
      return {
        ...state,
        running: false,
        submitting: false,
        messages,
        pendingApprovals: [],
        pendingAsks: [],
        lastError: event.type === 'turn-failed' ? event.error : undefined,
        browserActivity: state.browserActivity ? { ...state.browserActivity, active: false } : null,
      };
    }
    case 'approval-request': {
      const filtered = state.pendingApprovals.filter(
        (item) => item.requestId !== event.request.requestId
      );
      return { ...state, pendingApprovals: [...filtered, event.request] };
    }
    case 'approval-resolved':
      return {
        ...state,
        pendingApprovals: state.pendingApprovals.filter(
          (item) => item.requestId !== event.requestId
        ),
      };
    case 'ask-request': {
      const filtered = state.pendingAsks.filter((item) => item.requestId !== event.ask.requestId);
      return { ...state, pendingAsks: [...filtered, event.ask] };
    }
    case 'ask-resolved':
      return {
        ...state,
        pendingAsks: state.pendingAsks.filter((item) => item.requestId !== event.requestId),
      };
    case 'browser-activity': {
      const messages = state.messages.slice(),
        last = messages.at(-1);
      if (last && event.tabId !== undefined && last.companionTurnId === event.turnId)
        messages[messages.length - 1] = { ...last, companionTabId: event.tabId };
      return {
        ...state,
        messages,
        browserActivity: {
          turnId: event.turnId,
          active: event.active,
          ...(event.label ? { label: event.label } : {}),
          ...(event.tabId !== undefined ? { tabId: event.tabId } : {}),
          ...(event.url ? { url: event.url } : {}),
          ...(event.title ? { title: event.title } : {}),
        },
      };
    }
    default:
      return state;
  }
}
