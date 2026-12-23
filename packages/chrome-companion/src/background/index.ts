import {
  CHROME_COMPANION_PORTS,
  type CompanionHostMessage,
  type CompanionTabSummary,
  isRecord,
  isSession,
  isSnapshot,
  normalizeCompanionToken,
  parseModelRef,
} from '@shared/chromeCompanion/protocol';
import { ChromeCdpEngine } from './cdpEngine';
import { HostConnection } from './connection';
import {
  type AgentFrame,
  type BackgroundToPanelMessage,
  type CompanionSettings,
  createInitialCompanionState,
  DEFAULT_SETTINGS,
  isAdoptableTabUrl,
  type PanelToBackgroundMessage,
  parsePanelMessage,
  reduceFrame,
  resetSession,
  restoreSnapshot,
  sanitizeAssistantName,
} from './state';
import { ManagedTabGroup, requireWebUrl } from './tabGroup';

const SETTINGS = 'codekilnCompanionSettings',
  SESSION = 'codekilnCompanionSession';
const group = new ManagedTabGroup();
const ports = new Set<chrome.runtime.Port>();
const requests = new Map<string, AbortController>();
let state = createInitialCompanionState();
let connection: HostConnection | undefined;
let attempt: AbortController | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let delay = 1000;
let submission: AbortController | undefined;
let recovering: AgentFrame[] | undefined;
let refreshEpoch = 0;
let broadcastTimer: ReturnType<typeof setTimeout> | undefined;
let switching = false;
let lastSession: string | undefined;
const engine = new ChromeCdpEngine(
  group,
  (id, reason) => stop(reason, id),
  () => ({ assistantName: state.settings.assistantName, avatarEmoji: state.settings.avatarEmoji }),
  (tabId, url) => {
    const turnId = state.browserActivity?.turnId;
    if (
      !state.running ||
      !turnId ||
      tabId !== state.browserActivity?.tabId ||
      !engine.isTurnActive()
    )
      return;
    broadcast();
    post({ type: 'preview', turnId, tabId, url });
  }
);

function post(message: BackgroundToPanelMessage, only?: chrome.runtime.Port) {
  for (const port of only ? [only] : ports) {
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  }
}
function broadcast() {
  clearTimeout(broadcastTimer);
  broadcastTimer = undefined;
  post({
    type: 'state',
    state: {
      ...state,
      settings: { ...state.settings, token: state.settings.token ? 'paired' : '' },
    },
  });
}
function updateSoon() {
  broadcastTimer ??= setTimeout(broadcast, 50);
}
function remember(id?: string) {
  lastSession = id;
  void (
    id ? chrome.storage.session.set({ [SESSION]: id }) : chrome.storage.session.remove(SESSION)
  ).catch(() => {});
}
function showError(error: unknown) {
  state = { ...state, lastError: error instanceof Error ? error.message : '操作未完成。' };
  broadcast();
}

async function refreshTabs() {
  const epoch = ++refreshEpoch;
  const [tabs, currentBrowserTab] = await Promise.all([
    group.listTabs(),
    group.getCurrentBrowserTab().catch(() => null),
  ]);
  if (epoch !== refreshEpoch) return;
  const managedTabs = tabs.slice(0, 200);
  state = { ...state, managedTabs, currentBrowserTab };
  connection?.send({
    type: 'tabs_changed',
    tabs: managedTabs,
    activeTabId: managedTabs.find((t) => t.active)?.tabId ?? null,
  });
  updateSoon();
}

function revoke() {
  submission?.abort();
  submission = undefined;
  for (const task of requests.values()) task.abort();
  requests.clear();
  void engine.detachAll();
}
function stop(reason: string, tabId?: number) {
  revoke();
  if (state.sessionId)
    connection?.send({ type: 'takeover', sessionId: state.sessionId, reason, tabId });
  state = {
    ...state,
    submitting: false,
    running: false,
    browserActivity: null,
    pendingAsks: [],
    pendingApprovals: [],
  };
  broadcast();
}
function disconnect() {
  const old = attempt;
  attempt = undefined;
  connection = undefined;
  recovering = undefined;
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  old?.abort();
  revoke();
  state = {
    ...state,
    connection: state.settings.token ? 'disconnected' : 'unpaired',
    port: null,
    submitting: false,
    running: false,
    pendingApprovals: [],
    pendingAsks: [],
    browserActivity: null,
  };
}
function retry() {
  disconnect();
  state = {
    ...state,
    connectionError: '未连接到 CodeKiln，请确认桌面端已启动、版本一致且令牌有效。',
  };
  broadcast();
  if (!state.settings.token) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    void connect();
  }, delay);
  delay = Math.min(8000, delay * 2);
}

async function recover(host: HostConnection, sessionId: string) {
  const buffer: AgentFrame[] = [];
  recovering = buffer;
  try {
    const snapshot = await host.request('session.snapshot', { sessionId });
    if (recovering !== buffer || host !== connection) return;
    if (
      !isSnapshot(snapshot) ||
      snapshot.sessionId !== sessionId ||
      snapshot.generation !== state.generation
    )
      throw new Error('会话已更换。');
    state = restoreSnapshot(state, snapshot);
    recovering = undefined;
    for (const frame of buffer) applyFrame(frame);
    if (state.needsSnapshot) throw new Error('会话快照缺少消息。');
    broadcast();
  } finally {
    if (recovering === buffer) recovering = undefined;
  }
}
function applyFrame(frame: AgentFrame) {
  const next = reduceFrame(state, frame);
  if (next === state) return;
  state = next;
  const { event } = frame;
  if (
    event.type === 'session-ended' ||
    event.type === 'turn-completed' ||
    event.type === 'turn-failed'
  ) {
    if (event.type === 'session-ended') {
      remember();
      submission?.abort();
      submission = undefined;
    }
    for (const task of requests.values()) task.abort();
    requests.clear();
    void engine.detachAll();
    broadcast();
  } else updateSoon();
}
function receive(msg: CompanionHostMessage) {
  const host = connection;
  if (!host) return;
  switch (msg.type) {
    case 'agent_event': {
      if (msg.sessionId !== state.sessionId || msg.generation !== state.generation) return;
      if (recovering) {
        if (recovering.length >= 512) return retry();
        recovering.push(msg);
        return;
      }
      applyFrame(msg);
      if (state.needsSnapshot)
        void recover(host, msg.sessionId).catch(() => {
          if (host === connection) retry();
        });
      break;
    }
    case 'browser_cancel':
      requests.get(msg.id)?.abort();
      break;
    case 'browser_req': {
      if (
        !state.running ||
        !engine.isTurnActive() ||
        msg.turnId !== state.browserActivity?.turnId ||
        requests.has(msg.id)
      ) {
        host.send({ type: 'browser_res', id: msg.id, ok: false, error: '该轮浏览器操作已结束。' });
        return;
      }
      const ctl = new AbortController();
      requests.set(msg.id, ctl);
      void engine
        .execute(msg.method, msg.params, ctl.signal)
        .then((result) => {
          if (!ctl.signal.aborted && host === connection)
            host.send({ type: 'browser_res', id: msg.id, ok: true, result });
          if (msg.method.startsWith('tabs.')) void refreshTabs();
        })
        .catch((error) => {
          if (!ctl.signal.aborted && host === connection)
            host.send({
              type: 'browser_res',
              id: msg.id,
              ok: false,
              error: error instanceof Error ? error.message : '浏览器操作失败。',
            });
        })
        .finally(() => {
          if (requests.get(msg.id) === ctl) requests.delete(msg.id);
        });
      break;
    }
  }
}

async function connect() {
  const { token, assistantName } = state.settings;
  if (!token || attempt) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  const ctl = new AbortController();
  attempt = ctl;
  state = { ...state, connection: 'connecting', connectionError: undefined };
  broadcast();
  try {
    for (const port of CHROME_COMPANION_PORTS) {
      const matched = await HostConnection.probe(port, token, assistantName, ctl.signal, {
        message: receive,
        closed: () => {
          if (attempt === ctl) retry();
        },
      });
      if (ctl.signal.aborted) return;
      if (!matched) continue;
      const { connection: host, auth } = matched;
      connection = host;
      const list = await host.request('session.list');
      if (host !== connection) return;
      if (!isRecord(list) || !Array.isArray(list.sessions)) throw new Error('无效会话列表。');
      const sessions = list.sessions.filter(isSession);
      const previous =
        sessions.find((s) => s.sessionId === lastSession) ??
        (sessions.length === 1 ? sessions[0] : undefined);
      state = {
        ...resetSession(state),
        port,
        hostName: auth.hostName,
        defaultModel: auth.defaultModel,
        models: auth.models,
      };
      if (previous) {
        state = { ...state, sessionId: previous.sessionId, generation: previous.generation };
        remember(previous.sessionId);
        await recover(host, previous.sessionId);
      } else remember();
      if (host !== connection) return;
      await refreshTabs();
      if (host !== connection) return;
      delay = 1000;
      state = { ...state, connection: 'connected' };
      broadcast();
      return;
    }
  } catch {
    /* Probe and restoration failures share one backoff and teardown path. */
  }
  if (attempt === ctl) retry();
}

async function submit(
  msg: Extract<PanelToBackgroundMessage, { type: 'send_prompt' }>,
  port: chrome.runtime.Port
) {
  const host = connection;
  const ack = (ok: boolean) => post({ type: 'prompt_result', requestId: msg.requestId, ok }, port);
  if (
    !host ||
    state.connection !== 'connected' ||
    state.running ||
    state.submitting ||
    switching ||
    submission ||
    recovering
  )
    return ack(false);
  const ctl = new AbortController();
  submission = ctl;
  state = { ...state, submitting: true, lastError: undefined };
  broadcast();
  let accepted = false;
  try {
    const { signal } = ctl;
    const includeContext = msg.includeCurrentPage ?? state.settings.autoAdoptCurrentTab;
    const contextRef = msg.contextTab;
    const active = includeContext && !contextRef ? await group.getCurrentBrowserTab() : null;
    signal.throwIfAborted();
    if (!state.sessionId) {
      const preferred = state.settings.selectedModel ?? state.defaultModel ?? state.models[0];
      const created = await host.request('session.create', {
        assistantName: state.settings.assistantName,
        providerId: preferred?.providerId,
        modelId: preferred?.modelId,
      });
      if (!isSession(created)) throw new Error('无法创建会话。');
      if (signal.aborted) {
        if (connection === host)
          await host.request('session.close', { sessionId: created.sessionId });
        return;
      }
      state = {
        ...resetSession(state),
        submitting: true,
        sessionId: created.sessionId,
        generation: created.generation,
        sessionModel: parseModelRef(created),
      };
      remember(created.sessionId);
    }
    let pageContext: { tabId: number; title: string; url: string } | undefined;
    let shared: CompanionTabSummary | null = null;
    if (includeContext && contextRef) {
      shared = await group.shareContextTab(contextRef.tabId, contextRef.url, signal);
    } else if (includeContext && active && isAdoptableTabUrl(active.url)) {
      const targetUrl = requireWebUrl(active.url);
      shared = await group.shareCurrentTab(active.tabId, signal);
      if (!shared || shared.url !== targetUrl) throw new Error('当前标签页已变化，请重新选择。');
    }
    signal.throwIfAborted();
    if (shared) {
      const sharedTab = shared;
      if (!isAdoptableTabUrl(sharedTab.url)) throw new Error('页面地址不可用。');
      pageContext = {
        tabId: sharedTab.tabId,
        title: sharedTab.title.slice(0, 1024),
        url: sharedTab.url,
      };
      if (pageContext.url.length > 8192) throw new Error('页面地址过长。');
      await refreshTabs();
      signal.throwIfAborted();
      if (!state.managedTabs.some((t) => t.tabId === sharedTab.tabId))
        throw new Error('页面尚未成功加入专属分组。');
    }
    const turnId = crypto.randomUUID();
    engine.setTurnActive(true);
    state = {
      ...state,
      running: true,
      browserActivity: { active: true, turnId, tabId: pageContext?.tabId, label: '工作中…' },
    };
    broadcast();
    if (pageContext) void engine.showWorkingOverlay(pageContext.tabId);
    await host.request('session.prompt', {
      sessionId: state.sessionId,
      text: msg.text,
      turnId,
      pageContext,
    });
    accepted = true;
  } catch (error) {
    if (submission === ctl) {
      void engine.detachAll();
      state = { ...state, running: false, browserActivity: null };
      showError(error);
    }
  } finally {
    if (submission === ctl) {
      submission = undefined;
      state = { ...state, submitting: false };
      broadcast();
    }
    ack(accepted);
  }
}

async function panel(msg: PanelToBackgroundMessage, port: chrome.runtime.Port) {
  const host = connection;
  const sessionId = state.sessionId;
  switch (msg.type) {
    case 'get_state':
      broadcast();
      await refreshTabs();
      if (state.connection === 'disconnected') void connect();
      return;
    case 'save_settings': {
      const token =
        msg.patch.token === undefined
          ? state.settings.token
          : msg.patch.token.trim() === ''
            ? ''
            : normalizeCompanionToken(msg.patch.token);
      if (token === null) {
        state = { ...state, connectionError: '配对令牌格式无效。' };
        broadcast();
        return;
      }
      const changed = token !== state.settings.token;
      if (changed) {
        disconnect();
        remember();
        state = resetSession(state);
      }
      const settings = { ...state.settings, ...msg.patch, token };
      state = {
        ...state,
        settings,
        connectionError: undefined,
        connection: token ? state.connection : 'unpaired',
      };
      await chrome.storage.local.set({ [SETTINGS]: settings });
      if (state.settings !== settings) return;
      await group.setTitle(settings.assistantName);
      broadcast();
      void connect();
      return;
    }
    case 'reconnect':
      disconnect();
      void connect();
      return;
    case 'new_chat': {
      revoke();
      recovering = undefined;
      remember();
      state = resetSession(state);
      broadcast();
      if (host && sessionId) await host.request('session.close', { sessionId });
      return;
    }
    case 'send_prompt':
      return submit(msg, port);
    case 'abort':
    case 'takeover_now':
      stop('user-stop');
      return;
    case 'set_model': {
      if (
        switching ||
        state.running ||
        submission ||
        !host ||
        !state.models.some((m) => m.providerId === msg.providerId && m.modelId === msg.modelId)
      )
        return;
      switching = true;
      try {
        const selectedModel = { providerId: msg.providerId, modelId: msg.modelId };
        if (sessionId) await host.request('session.setModel', { sessionId, ...selectedModel });
        if (host !== connection || sessionId !== state.sessionId) return;
        const settings = { ...state.settings, selectedModel };
        state = { ...state, settings, sessionModel: sessionId ? selectedModel : undefined };
        broadcast();
        await chrome.storage.local.set({ [SETTINGS]: settings });
      } finally {
        switching = false;
      }
      return;
    }
    case 'respond_approval':
    case 'respond_ask': {
      if (!sessionId || !host || recovering) return;
      const pending = msg.type === 'respond_approval' ? state.pendingApprovals : state.pendingAsks;
      if (!pending.some((request) => request.requestId === msg.requestId)) return;
      try {
        if (msg.type === 'respond_approval')
          await host.request('approval.respond', {
            sessionId,
            requestId: msg.requestId,
            decision: msg.decision,
          });
        else
          await host.request('ask.respond', {
            sessionId,
            requestId: msg.requestId,
            answer: msg.answer,
          });
      } catch (error) {
        if (host === connection && sessionId === state.sessionId) await recover(host, sessionId);
        throw error;
      }
      return;
    }
    case 'adopt_active_tab':
      await group.shareCurrentTab();
      break;
    case 'open_tab':
      await group.openTab(msg.url);
      break;
    case 'close_tab':
      if (engine.isTracking(msg.tabId)) stop('tab-closed', msg.tabId);
      await group.assertManagedTab(msg.tabId);
      await chrome.tabs.remove(msg.tabId);
      break;
    case 'focus_tab': {
      await group.assertManagedTab(msg.tabId);
      await chrome.tabs.update(msg.tabId, { active: true });
      const tab = await group.assertManagedTab(msg.tabId);
      await chrome.windows.update(tab.windowId, { focused: true });
      break;
    }
  }
  await refreshTabs();
}

async function bootstrap() {
  await chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
  const local = await chrome.storage.local.get(SETTINGS),
    session = await chrome.storage.session.get(SESSION);
  const raw = local[SETTINGS];
  let settings: CompanionSettings = { ...DEFAULT_SETTINGS };
  if (isRecord(raw))
    settings = {
      token: normalizeCompanionToken(raw.token) ?? '',
      assistantName: sanitizeAssistantName(raw.assistantName),
      autoAdoptCurrentTab: raw.autoAdoptCurrentTab !== false,
      avatarEmoji:
        typeof raw.avatarEmoji === 'string' && raw.avatarEmoji.trim()
          ? raw.avatarEmoji.slice(0, 8)
          : DEFAULT_SETTINGS.avatarEmoji,
      selectedModel: parseModelRef(raw.selectedModel),
    };
  if (typeof session[SESSION] === 'string') lastSession = session[SESSION];
  state = createInitialCompanionState(settings);
  await group.restore(settings.assistantName);
  await refreshTabs();
  void connect();
}
const ready = bootstrap().catch(() =>
  showError(new Error('无法读取扩展设置，请检查 Chrome 存储权限。'))
);
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.runtime.onConnect.addListener((port) => {
  if (
    port.name !== 'codekiln-sidepanel' ||
    port.sender?.id !== chrome.runtime.id ||
    port.sender.url !== chrome.runtime.getURL('sidepanel.html')
  ) {
    port.disconnect();
    return;
  }
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener((raw) => {
    const msg = parsePanelMessage(raw);
    if (!msg) return;
    void ready
      .then(() => {
        if (ports.has(port)) return panel(msg, port);
      })
      .catch(showError);
  });
  void ready.then(broadcast);
});
chrome.runtime.onMessage.addListener((raw, sender, respond) => {
  const id = sender.tab?.id;
  if (
    !isRecord(raw) ||
    raw.type !== 'overlay_takeover' ||
    sender.id !== chrome.runtime.id ||
    id === undefined ||
    !engine.isTracking(id)
  )
    return;
  stop(raw.reason === 'user-esc' ? 'user-esc' : 'user-stop', id);
  respond({ ok: true });
});
chrome.tabs.onCreated.addListener((tab) => {
  void group.handleCreatedTab(tab, engine.turnSignal()).then((grouped) => {
    if (grouped) void refreshTabs();
  });
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  const groupId = group.currentGroupId();
  if (
    engine.isTracking(id) &&
    (groupId === null ||
      tab.groupId !== groupId ||
      (change.url !== undefined && change.url !== 'about:blank' && !isAdoptableTabUrl(change.url)))
  )
    stop('tab-ungrouped', id);
  if (change.status === 'complete' && tab.groupId === groupId && engine.isTracking(id))
    void engine.restoreOverlayIfActive(id);
  if (change.status || change.url !== undefined || change.groupId !== undefined) void refreshTabs();
});
chrome.tabs.onRemoved.addListener((id) => {
  if (engine.isTracking(id)) stop('tab-closed', id);
  void refreshTabs();
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (engine.isTracking(tabId)) void engine.restoreOverlayIfActive(tabId);
  void refreshTabs();
});
chrome.tabGroups.onRemoved.addListener(({ id }) => {
  const owned = id === group.currentGroupId();
  group.handleGroupRemoved(id);
  if (owned) {
    if (engine.isTurnActive()) stop('group-removed');
    void refreshTabs();
  }
});
