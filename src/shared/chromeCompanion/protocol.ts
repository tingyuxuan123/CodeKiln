import type {
  ApprovalDecision,
  ApprovalRequestInfo,
  AskRequestInfo,
  ProjectedMessage,
} from '../types/agent';

/** Chrome Side Panel 伴生扩展与 CodeKiln Main 之间的本机 loopback 桥协议版本。 */
export const CHROME_COMPANION_PROTOCOL = 2;

/** 避开已退役外置浏览器端口 (45871-45875) 与 RemoteHost 直连端口 (8799)。 */
export const CHROME_COMPANION_PORTS = [45971, 45972, 45973, 45974, 45975] as const;

export const COMPANION_CLIENT_METHODS = [
  'session.list',
  'session.snapshot',
  'session.create',
  'session.prompt',
  'session.abort',
  'session.close',
  'session.setModel',
  'approval.respond',
  'ask.respond',
] as const;
export type CompanionClientMethod = (typeof COMPANION_CLIENT_METHODS)[number];

export const COMPANION_BROWSER_METHODS = [
  'tabs.list',
  'tabs.open',
  'tabs.focus',
  'tabs.close',
  'tabs.navigate',
  'tabs.goBack',
  'tabs.goForward',
  'tabs.reload',
  'tabs.stop',
  'cdp',
  'overlay.update',
  'detach',
] as const;
export type CompanionBrowserMethod = (typeof COMPANION_BROWSER_METHODS)[number];

export interface CompanionModelRef {
  providerId: string;
  modelId: string;
}

/** 仅包含展示用元信息，严禁携带 apiKey 或敏感凭证。 */
export interface CompanionModelOption {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  virtual?: boolean;
}

export interface CompanionTabSummary {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  active: boolean;
  loading: boolean;
  favIconUrl?: string;
}

export interface CompanionSessionSummary {
  sessionId: string;
  generation: string;
  assistantName: string;
  providerId: string;
  modelId: string;
  status: 'idle' | 'running' | 'error';
  createdAt: number;
}

export interface ChromeCompanionStatus {
  listening: boolean;
  port: number | null;
  connected: boolean;
  extensionId?: string;
  activeTabs: number;
  sessionCount: number;
}

export interface CompanionMessage extends ProjectedMessage {
  companionTabId?: number;
  companionTurnId?: string;
  companionAborted?: boolean;
  companionError?: string;
}
export interface CompanionSnapshot extends CompanionSessionSummary {
  seq: number;
  baseIndex: number;
  messages: CompanionMessage[];
  pendingApprovals: ApprovalRequestInfo[];
  pendingAsks: AskRequestInfo[];
  turnId?: string;
  lastError?: string;
}
export type CompanionAgentEvent =
  | { type: 'status'; status: string; error?: string }
  | { type: 'message-upsert'; index: number; message: CompanionMessage }
  | { type: 'messages-truncated'; length: number }
  | { type: 'turn-completed'; turnId?: string; aborted?: boolean }
  | { type: 'turn-failed'; turnId?: string; error: string }
  | { type: 'approval-request'; request: ApprovalRequestInfo }
  | { type: 'approval-resolved'; requestId: string }
  | { type: 'ask-request'; ask: AskRequestInfo }
  | { type: 'ask-resolved'; requestId: string }
  | {
      type: 'browser-activity';
      turnId?: string;
      active: boolean;
      label?: string;
      tabId?: number;
      url?: string;
      title?: string;
    }
  | { type: 'session-ready'; providerId: string; modelId: string }
  | { type: 'session-ended'; reason: string };

export type CompanionClientMessage =
  | {
      type: 'auth';
      assistantName?: string;
    }
  | {
      type: 'req';
      id: string;
      method: CompanionClientMethod;
      params: Record<string, unknown>;
    }
  | { type: 'browser_res'; id: string; ok: true; result?: unknown }
  | { type: 'browser_res'; id: string; ok: false; error: string }
  | {
      type: 'tabs_changed';
      tabs: CompanionTabSummary[];
      activeTabId?: number | null;
    }
  | {
      type: 'takeover';
      sessionId?: string;
      tabId?: number;
      reason: string;
    }
  | { type: 'ping' };

export type CompanionHostMessage =
  | {
      type: 'auth_result';
      ok: true;
      protocol: number;
      hostName: string;
      defaultModel?: CompanionModelRef;
      models: CompanionModelOption[];
    }
  | { type: 'auth_result'; ok: false; error: string }
  | { type: 'res'; id: string; ok: true; result?: unknown }
  | { type: 'res'; id: string; ok: false; error: string }
  | {
      type: 'browser_req';
      turnId: string;
      id: string;
      method: CompanionBrowserMethod;
      params: Record<string, unknown>;
    }
  | { type: 'browser_cancel'; id: string }
  | {
      type: 'agent_event';
      sessionId: string;
      generation: string;
      seq: number;
      event: CompanionAgentEvent;
    }
  | { type: 'pong' };

const HEX_TOKEN = /^[0-9a-f]{64}$/;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const isNonEmptyString = (value: unknown, max = 512): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

export function normalizeCompanionToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return HEX_TOKEN.test(trimmed) ? trimmed : null;
}

/** 仅允许 Chrome 扩展 Origin 发起本机 WebSocket 升级，防止普通网页 CSWSH。 */
export function isAllowedCompanionOrigin(origin: string | undefined): boolean {
  if (typeof origin !== 'string') return false;
  return EXTENSION_ORIGIN.test(origin.trim());
}

export function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function isApprovalDecision(value: unknown): value is ApprovalDecision {
  return value === 'allow' || value === 'allowSession' || value === 'deny';
}

export function parseCompanionTabSummary(raw: unknown): CompanionTabSummary | null {
  if (!isRecord(raw)) return null;
  const { tabId, windowId, title, url, active, loading, favIconUrl } = raw;
  if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) return null;
  if (typeof windowId !== 'number' || !Number.isInteger(windowId)) return null;
  if (typeof title !== 'string' || typeof url !== 'string') return null;
  if (typeof active !== 'boolean' || typeof loading !== 'boolean') return null;
  if (favIconUrl !== undefined && typeof favIconUrl !== 'string') return null;
  return {
    tabId,
    windowId,
    title: title.slice(0, 2048),
    url: url.slice(0, 8192),
    active,
    loading,
    ...(typeof favIconUrl === 'string' && favIconUrl
      ? { favIconUrl: favIconUrl.slice(0, 4096) }
      : {}),
  };
}

export function parseModelOption(raw: unknown): CompanionModelOption | null {
  if (!isRecord(raw)) return null;
  if (
    !isNonEmptyString(raw.providerId, 256) ||
    !isNonEmptyString(raw.providerName, 256) ||
    !isNonEmptyString(raw.modelId, 256) ||
    !isNonEmptyString(raw.modelName, 256)
  ) {
    return null;
  }
  return {
    providerId: raw.providerId,
    providerName: raw.providerName,
    modelId: raw.modelId,
    modelName: raw.modelName,
    ...(raw.virtual === true ? { virtual: true } : {}),
  };
}

export function parseModelRef(raw: unknown): CompanionModelRef | undefined {
  if (!isRecord(raw)) return undefined;
  if (!isNonEmptyString(raw.providerId, 256) || !isNonEmptyString(raw.modelId, 256)) {
    return undefined;
  }
  return { providerId: raw.providerId, modelId: raw.modelId };
}

export function parseCompanionClientMessage(raw: unknown): CompanionClientMessage | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') return null;
  switch (raw.type) {
    case 'ping':
      return { type: 'ping' };
    case 'auth': {
      if (
        Object.keys(raw).some((key) => key !== 'type' && key !== 'assistantName') ||
        (raw.assistantName !== undefined && !isNonEmptyString(raw.assistantName, 64))
      )
        return null;
      const assistantName =
        typeof raw.assistantName === 'string' && raw.assistantName.trim()
          ? raw.assistantName.trim().slice(0, 64)
          : undefined;
      return {
        type: 'auth',
        ...(assistantName ? { assistantName } : {}),
      };
    }
    case 'req': {
      if (!isNonEmptyString(raw.id, 128)) return null;
      const method = COMPANION_CLIENT_METHODS.find((m) => m === raw.method);
      if (!method) return null;
      const params = raw.params === undefined ? {} : raw.params;
      if (!isRecord(params) || !validRequest(method, params)) return null;
      return {
        type: 'req',
        id: raw.id,
        method,
        params,
      };
    }
    case 'browser_res': {
      if (!isNonEmptyString(raw.id, 128)) return null;
      if (raw.ok === true) {
        return {
          type: 'browser_res',
          id: raw.id,
          ok: true,
          ...(raw.result !== undefined ? { result: raw.result } : {}),
        };
      }
      if (raw.ok === false && typeof raw.error === 'string' && raw.error.length > 0) {
        return {
          type: 'browser_res',
          id: raw.id,
          ok: false,
          error: raw.error.slice(0, 4096),
        };
      }
      return null;
    }
    case 'tabs_changed': {
      if (!Array.isArray(raw.tabs) || raw.tabs.length > 200) return null;
      const tabs: CompanionTabSummary[] = [];
      for (const item of raw.tabs) {
        const parsed = parseCompanionTabSummary(item);
        if (!parsed) return null;
        tabs.push(parsed);
      }
      const activeTabId =
        raw.activeTabId === null
          ? null
          : typeof raw.activeTabId === 'number' &&
              Number.isInteger(raw.activeTabId) &&
              raw.activeTabId >= 0
            ? raw.activeTabId
            : undefined;
      return {
        type: 'tabs_changed',
        tabs,
        ...(activeTabId !== undefined ? { activeTabId } : {}),
      };
    }
    case 'takeover': {
      if (!isNonEmptyString(raw.reason, 128)) return null;
      if (
        (raw.sessionId !== undefined && !isNonEmptyString(raw.sessionId, 128)) ||
        (raw.tabId !== undefined && !isIndex(raw.tabId))
      )
        return null;
      const sessionId = isNonEmptyString(raw.sessionId, 128) ? raw.sessionId : undefined;
      const tabId =
        typeof raw.tabId === 'number' && Number.isInteger(raw.tabId) && raw.tabId >= 0
          ? raw.tabId
          : undefined;
      return {
        type: 'takeover',
        reason: raw.reason,
        ...(sessionId ? { sessionId } : {}),
        ...(tabId !== undefined ? { tabId } : {}),
      };
    }
    default:
      return null;
  }
}

export function parseCompanionHostMessage(raw: unknown): CompanionHostMessage | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') return null;
  switch (raw.type) {
    case 'pong':
      return { type: 'pong' };
    case 'auth_result': {
      if (raw.ok === true) {
        if (
          raw.protocol !== CHROME_COMPANION_PROTOCOL ||
          !isNonEmptyString(raw.hostName, 128) ||
          !Array.isArray(raw.models)
        ) {
          return null;
        }
        const models: CompanionModelOption[] = [];
        for (const item of raw.models) {
          const parsed = parseModelOption(item);
          if (!parsed) return null;
          models.push(parsed);
        }
        const defaultModel = parseModelRef(raw.defaultModel);
        return {
          type: 'auth_result',
          ok: true,
          protocol: raw.protocol,
          hostName: raw.hostName,
          ...(defaultModel ? { defaultModel } : {}),
          models,
        };
      }
      if (raw.ok === false && typeof raw.error === 'string' && raw.error.length > 0) {
        return { type: 'auth_result', ok: false, error: raw.error.slice(0, 2048) };
      }
      return null;
    }
    case 'res': {
      if (!isNonEmptyString(raw.id, 128)) return null;
      if (raw.ok === true) {
        return {
          type: 'res',
          id: raw.id,
          ok: true,
          ...(raw.result !== undefined ? { result: raw.result } : {}),
        };
      }
      if (raw.ok === false && typeof raw.error === 'string' && raw.error.length > 0) {
        return { type: 'res', id: raw.id, ok: false, error: raw.error.slice(0, 4096) };
      }
      return null;
    }
    case 'browser_cancel':
      return isNonEmptyString(raw.id, 128) ? { type: 'browser_cancel', id: raw.id } : null;
    case 'browser_req': {
      if (!isNonEmptyString(raw.id, 128)) return null;
      const method = COMPANION_BROWSER_METHODS.find((m) => m === raw.method);
      if (!method || !isNonEmptyString(raw.turnId, 128)) return null;
      const params = raw.params === undefined ? {} : raw.params;
      if (!isRecord(params)) return null;
      if (method !== 'tabs.list' && method !== 'tabs.open' && !isIndex(params.tabId)) return null;
      if (method === 'cdp' && (!isNonEmptyString(params.method) || !isRecord(params.params)))
        return null;
      if (method === 'tabs.navigate' && !isNonEmptyString(params.url, 8192)) return null;
      if (
        method === 'tabs.open' &&
        ((params.url !== undefined && !isNonEmptyString(params.url, 8192)) ||
          (params.active !== undefined && typeof params.active !== 'boolean'))
      )
        return null;
      if (method === 'overlay.update' && typeof params.active !== 'boolean') return null;
      return {
        type: 'browser_req',
        id: raw.id,
        method,
        turnId: raw.turnId,
        params,
      };
    }
    case 'agent_event': {
      if (!isNonEmptyString(raw.sessionId, 128)) return null;
      if (!isNonEmptyString(raw.generation, 128) || !isIndex(raw.seq) || !isAgentEvent(raw.event))
        return null;
      return {
        type: 'agent_event',
        sessionId: raw.sessionId,
        generation: raw.generation,
        seq: raw.seq,
        event: raw.event,
      };
    }
    default:
      return null;
  }
}

export function isIndex(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}
function optionalString(v: unknown, max = 4096) {
  return v === undefined || (typeof v === 'string' && v.length <= max);
}
function optionalBool(v: unknown) {
  return v === undefined || typeof v === 'boolean';
}
function validRequest(method: CompanionClientMethod, p: Record<string, unknown>) {
  if (method === 'session.list') return true;
  if (method === 'session.create')
    return (
      optionalString(p.assistantName, 64) &&
      ((p.providerId === undefined && p.modelId === undefined) || !!parseModelRef(p))
    );
  if (!isNonEmptyString(p.sessionId, 128)) return false;
  switch (method) {
    case 'session.prompt':
      return (
        isNonEmptyString(p.text, 200000) &&
        isNonEmptyString(p.turnId, 128) &&
        (p.pageContext === undefined ||
          (isRecord(p.pageContext) &&
            isIndex(p.pageContext.tabId) &&
            isNonEmptyString(p.pageContext.url, 8192) &&
            optionalString(p.pageContext.title, 2048)))
      );
    case 'session.setModel':
      return !!parseModelRef(p);
    case 'ask.respond':
      return (
        isNonEmptyString(p.requestId, 256) &&
        typeof p.answer === 'string' &&
        p.answer.length <= 50000
      );
    case 'approval.respond':
      return isNonEmptyString(p.requestId, 256) && isApprovalDecision(p.decision);
    default:
      return true;
  }
}

export function isApproval(v: unknown): v is ApprovalRequestInfo {
  return (
    isRecord(v) &&
    isNonEmptyString(v.requestId, 256) &&
    isNonEmptyString(v.tool) &&
    typeof v.summary === 'string' &&
    v.summary.length <= 4096 &&
    (v.kind === 'mcp' ||
      v.kind === 'command' ||
      v.kind === 'file-edit' ||
      v.kind === 'file-write') &&
    (v.phase === undefined || v.phase === 'reviewing') &&
    (v.protected === undefined ||
      ['external-send', 'delete', 'payment', 'deploy', 'secret', 'desktop-control'].some(
        (k) => k === v.protected
      )) &&
    (v.expiresAt === undefined || isIndex(v.expiresAt)) &&
    Object.keys(v).every((k) =>
      ['requestId', 'tool', 'summary', 'kind', 'phase', 'protected', 'expiresAt'].includes(k)
    )
  );
}
export function isAsk(v: unknown): v is AskRequestInfo {
  return (
    isRecord(v) &&
    isNonEmptyString(v.requestId, 256) &&
    isNonEmptyString(v.question, 50000) &&
    optionalBool(v.selectionOnly) &&
    (v.expiresAt === undefined || isIndex(v.expiresAt)) &&
    (v.options === undefined ||
      (Array.isArray(v.options) &&
        v.options.length <= 100 &&
        v.options.every((s) => isNonEmptyString(s, 4096)))) &&
    Object.keys(v).every((k) =>
      ['requestId', 'question', 'options', 'selectionOnly', 'expiresAt'].includes(k)
    )
  );
}
export function isCompanionMessage(v: unknown): v is CompanionMessage {
  if (
    !isRecord(v) ||
    !isNonEmptyString(v.role, 64) ||
    !Array.isArray(v.content) ||
    v.content.length > 512
  )
    return false;
  if (
    !Object.keys(v).every((k) =>
      [
        'role',
        'content',
        'toolName',
        'toolCallId',
        'isError',
        'errorMessage',
        'stopReason',
        'companionTurnId',
        'companionTabId',
        'companionAborted',
        'companionError',
      ].includes(k)
    )
  )
    return false;
  return (
    optionalString(v.toolName) &&
    optionalString(v.toolCallId) &&
    optionalBool(v.isError) &&
    optionalString(v.errorMessage) &&
    optionalString(v.stopReason) &&
    optionalString(v.companionTurnId, 128) &&
    optionalBool(v.companionAborted) &&
    optionalString(v.companionError) &&
    (v.companionTabId === undefined || isIndex(v.companionTabId)) &&
    v.content.every(
      (p) =>
        isRecord(p) &&
        ((p.type === 'text' &&
          typeof p.text === 'string' &&
          p.text.length <= 200000 &&
          Object.keys(p).length === 2) ||
          (p.type === 'toolCall' &&
            isNonEmptyString(p.id, 1024) &&
            isNonEmptyString(p.name) &&
            Object.keys(p).length === 3))
    )
  );
}
function isAgentEvent(e: unknown): e is CompanionAgentEvent {
  if (!isRecord(e)) return false;
  switch (e.type) {
    case 'status':
      return (
        (e.status === 'running' || e.status === 'idle' || e.status === 'failed') &&
        optionalString(e.error)
      );
    case 'message-upsert':
      return isIndex(e.index) && isCompanionMessage(e.message);
    case 'messages-truncated':
      return isIndex(e.length);
    case 'turn-failed':
      return optionalString(e.turnId, 128) && isNonEmptyString(e.error, 4096);
    case 'turn-completed':
      return optionalString(e.turnId, 128) && optionalBool(e.aborted);
    case 'approval-request':
      return isApproval(e.request);
    case 'ask-request':
      return isAsk(e.ask);
    case 'approval-resolved':
    case 'ask-resolved':
      return isNonEmptyString(e.requestId, 256);
    case 'browser-activity':
      return isActivity(e);
    case 'session-ready':
      return !!parseModelRef(e);
    case 'session-ended':
      return typeof e.reason === 'string' && e.reason.length <= 4096;
    default:
      return false;
  }
}
export function isActivity(
  e: unknown
): e is Omit<Extract<CompanionAgentEvent, { type: 'browser-activity' }>, 'type'> {
  return (
    isRecord(e) &&
    typeof e.active === 'boolean' &&
    optionalString(e.label) &&
    optionalString(e.turnId, 128) &&
    optionalString(e.url, 8192) &&
    optionalString(e.title) &&
    (e.tabId === undefined || isIndex(e.tabId))
  );
}
export function isSession(v: unknown): v is CompanionSessionSummary {
  return (
    isRecord(v) &&
    isNonEmptyString(v.sessionId, 128) &&
    isNonEmptyString(v.generation, 128) &&
    isNonEmptyString(v.assistantName, 64) &&
    !!parseModelRef(v) &&
    isIndex(v.createdAt) &&
    (v.status === 'running' || v.status === 'idle' || v.status === 'error')
  );
}
export function isSnapshot(v: unknown): v is CompanionSnapshot {
  return (
    isRecord(v) &&
    isSession(v) &&
    isIndex(v.seq) &&
    isIndex(v.baseIndex) &&
    optionalString(v.turnId, 128) &&
    optionalString(v.lastError) &&
    Array.isArray(v.messages) &&
    v.messages.length <= 500 &&
    v.messages.every(isCompanionMessage) &&
    Array.isArray(v.pendingApprovals) &&
    v.pendingApprovals.every(isApproval) &&
    Array.isArray(v.pendingAsks) &&
    v.pendingAsks.every(isAsk)
  );
}
