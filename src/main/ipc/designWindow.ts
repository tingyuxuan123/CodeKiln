import { randomUUID } from 'node:crypto';
import type {
  DesignWindowActivityEvent,
  DesignWindowChat,
  DesignWindowInfo,
  DesignWindowLaunch,
  DesignWindowPromptRequest,
  DesignWindowPromptResult,
  DesignWindowResult,
  DesignWindowState,
} from '@shared/types/design';
import { IPC_CHANNELS } from '@shared/types/ipc';
import { ipcMain } from 'electron';
import { isDesignWindowTarget } from '../services/design/windowTarget';
import { getWindowWebContents, sendToWindow } from '../windows/createAppWindow';
import {
  bindDesignProjectSession,
  designWindowFor,
  designWindowOpenedRoot,
  designWindowProject,
  designWindowSession,
  designWindowSessions,
  onDesignWindowsChanged,
  openDesignProjectWindow,
  openDesignWindow,
  takeDesignWindowLaunch,
} from '../windows/DesignWindow';
import { getMainWindow, isMainWebContents } from '../windows/MainWindow';
import { designSessionRoot, designWindowSessionId } from './agent';

const MAX_SESSION_ID = 200;
const MAX_PROMPT_CHARS = 256 * 1024;
const MAX_EVENTS = 500;
const MAX_ERROR_CHARS = 1000;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const sessionId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_SESSION_ID;
const onlyKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const shortString = (value: unknown, max = 4096): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

function parseEvent(raw: unknown): DesignWindowActivityEvent | null {
  if (!record(raw) || !shortString(raw.toolCallId, 512)) return null;
  const toolName = raw.toolName;
  if (toolName !== 'read' && toolName !== 'edit' && toolName !== 'write') return null;
  if (raw.type === 'tool-call-args') {
    if (!onlyKeys(raw, ['type', 'toolCallId', 'toolName', 'args'])) return null;
    if (!record(raw.args) || !onlyKeys(raw.args, ['path']) || !shortString(raw.args.path))
      return null;
    return { type: raw.type, toolCallId: raw.toolCallId, toolName, args: { path: raw.args.path } };
  }
  if (raw.type === 'tool-call-end') {
    if (!onlyKeys(raw, ['type', 'toolCallId', 'toolName', 'isError'])) return null;
    if (typeof raw.isError !== 'boolean') return null;
    return { type: raw.type, toolCallId: raw.toolCallId, toolName, isError: raw.isError };
  }
  return null;
}

function parseLaunch(raw: unknown): DesignWindowLaunch | null {
  if (!record(raw)) return null;
  if (
    raw.kind === 'document' &&
    onlyKeys(raw, ['kind', 'folder', 'name']) &&
    (raw.folder === 'root' || raw.folder === 'designs') &&
    shortString(raw.name, 255) &&
    raw.name.endsWith('.vetd') &&
    !/[\\/\0:]/.test(raw.name)
  ) {
    return { kind: 'document', folder: raw.folder, name: raw.name };
  }
  if (
    (raw.kind === 'draft' || raw.kind === 'prompt') &&
    onlyKeys(raw, ['kind', 'text']) &&
    shortString(raw.text, MAX_PROMPT_CHARS) &&
    raw.text.trim()
  )
    return { kind: raw.kind, text: raw.text };
  return null;
}

function parseChat(raw: unknown): DesignWindowChat | null {
  if (
    !record(raw) ||
    !onlyKeys(raw, ['title', 'messages', 'needsAttention', 'model']) ||
    typeof raw.title !== 'string' ||
    raw.title.length > 256 ||
    typeof raw.needsAttention !== 'boolean' ||
    (raw.model !== undefined && !shortString(raw.model, 256)) ||
    !Array.isArray(raw.messages) ||
    raw.messages.length > 40
  )
    return null;
  const messages: DesignWindowChat['messages'] = [];
  let remaining = 32768;
  for (const item of raw.messages) {
    if (
      !record(item) ||
      !onlyKeys(item, ['role', 'text']) ||
      (item.role !== 'user' && item.role !== 'assistant' && item.role !== 'tool') ||
      !shortString(item.text, Math.min(8192, remaining))
    )
      return null;
    remaining -= item.text.length;
    messages.push({ role: item.role, text: item.text });
  }
  return {
    title: raw.title,
    messages,
    needsAttention: raw.needsAttention,
    ...(raw.model ? { model: raw.model } : {}),
  };
}

function parseState(raw: unknown): DesignWindowState | null {
  if (!record(raw) || !onlyKeys(raw, ['sessionId', 'streaming', 'events', 'chat'])) return null;
  if (!sessionId(raw.sessionId) || typeof raw.streaming !== 'boolean') return null;
  if (!Array.isArray(raw.events) || raw.events.length > MAX_EVENTS) return null;
  const events: DesignWindowActivityEvent[] = [];
  for (const item of raw.events) {
    const event = parseEvent(item);
    if (!event) return null;
    events.push(event);
  }
  const chat = raw.chat === undefined ? undefined : parseChat(raw.chat);
  if (chat === null) return null;
  return { sessionId: raw.sessionId, streaming: raw.streaming, events, ...(chat ? { chat } : {}) };
}

const failed = (error: string): DesignWindowPromptResult => ({ status: 'failed', error });

interface Pending {
  origin: number;
  senderId: number;
  projectId: string | null;
  resolve(result: DesignWindowPromptResult): void;
}

/**
 * 独立设计窗口的 Main 侧协调：打开窗口、主窗口 → 设计窗口的运行状态转发、
 * 设计窗口 → 主窗口的派活转发。会话一律以 Main 绑定为准，不采信 Renderer 上报。
 */
export function createDesignWindowHandlers(deps: {
  isMain(senderId: number): boolean;
  mainId(): number | null;
  /** 独立设计窗口绑定的根会话；其它 sender 返回 null。 */
  boundSession(senderId: number): string | null;
  boundProject(senderId: number): string | null;
  projectTarget(projectId: string, sessionId?: string): Promise<boolean>;
  openProject(projectId: string, launch?: DesignWindowLaunch): void;
  showChat(sessionId: string): void | Promise<void>;
  bindProject(senderId: number, sessionId: string): boolean;
  /** Main 权威：本机、未结束会话的根会话 id；不合格返回 null。 */
  target(sessionId: string): string | null | Promise<string | null>;
  root(sessionId: string): string | null;
  openedRoot(senderId: number): string | null;
  open(sessionId: string, openedRoot: string): void;
  sessions(): string[];
  sendToSession(sessionId: string, channel: string, payload: unknown): void;
  sendToMain(channel: string, payload: unknown): boolean;
  timeoutMs?: number;
}) {
  const streaming = new Map<string, boolean>();
  const chats = new Map<string, DesignWindowChat>();
  const activeTools = new Map<
    string,
    Map<string, Extract<DesignWindowActivityEvent, { type: 'tool-call-args' }>>
  >();
  const pending = new Map<string, Pending>();
  return {
    async open(senderId: number, raw: unknown): Promise<DesignWindowResult> {
      if (!deps.isMain(senderId)) return { ok: false, error: 'forbidden' };
      if (record(raw) && onlyKeys(raw, ['projectId', 'launch']) && sessionId(raw.projectId)) {
        const launch = raw.launch === undefined ? undefined : parseLaunch(raw.launch);
        if (launch === null) return { ok: false, error: 'Invalid design target' };
        if (!(await deps.projectTarget(raw.projectId)))
          return { ok: false, error: 'Local design project unavailable' };
        try {
          if (launch) deps.openProject(raw.projectId, launch);
          else deps.openProject(raw.projectId);
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : 'Unable to open design window',
          };
        }
        return { ok: true };
      }
      if (!sessionId(raw)) return { ok: false, error: 'invalid' };
      const root = await deps.target(raw);
      if (!root) return { ok: false, error: '该会话不支持独立设计窗口（仅限本机项目的普通会话）' };
      const cwd = deps.root(root);
      if (!cwd) return { ok: false, error: 'Design workspace unavailable' };
      try {
        deps.open(root, cwd);
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'Unable to open design window',
        };
      }
      return { ok: true };
    },
    list(senderId: number): string[] {
      return deps.isMain(senderId) ? deps.sessions() : [];
    },
    async showChat(senderId: number): Promise<DesignWindowResult> {
      const bound = deps.boundSession(senderId);
      const projectId = deps.boundProject(senderId);
      if (
        !bound ||
        !(projectId
          ? await deps.projectTarget(projectId, bound)
          : (await deps.target(bound)) === bound) ||
        deps.boundSession(senderId) !== bound
      )
        return { ok: false, error: 'Design conversation unavailable' };
      await deps.showChat(bound);
      return { ok: true };
    },
    info(senderId: number): DesignWindowInfo {
      const bound = deps.boundSession(senderId);
      const projectId = deps.boundProject(senderId);
      if (!bound && projectId) return { ok: true, projectId, sessionId: null, streaming: false };
      if (!bound) return { ok: false, error: 'forbidden' };
      // The receiver subscribes before info(). Initial pushes may predate its listener.
      const events = [...(activeTools.get(bound)?.values() ?? [])];
      const chat = chats.get(bound);
      if (streaming.get(bound) && events.length)
        deps.sendToSession(bound, IPC_CHANNELS.DESIGN_WINDOW_STATE, {
          sessionId: bound,
          streaming: true,
          events,
        });
      return {
        ok: true,
        sessionId: bound,
        ...(projectId ? { projectId } : {}),
        streaming: streaming.get(bound) ?? false,
        ...(chat ? { chat } : {}),
      };
    },
    state(senderId: number, raw: unknown): DesignWindowResult {
      if (!deps.isMain(senderId)) return { ok: false, error: 'forbidden' };
      const state = parseState(raw);
      if (!state || !deps.sessions().includes(state.sessionId))
        return { ok: false, error: 'invalid' };
      streaming.set(state.sessionId, state.streaming);
      if (state.chat) chats.set(state.sessionId, state.chat);
      if (!state.streaming) activeTools.delete(state.sessionId);
      else {
        const active = activeTools.get(state.sessionId) ?? new Map();
        for (const event of state.events) {
          if (event.type === 'tool-call-end') active.delete(event.toolCallId);
          else if (active.size < MAX_EVENTS || active.has(event.toolCallId))
            active.set(event.toolCallId, event);
        }
        activeTools.set(state.sessionId, active);
      }
      deps.sendToSession(state.sessionId, IPC_CHANNELS.DESIGN_WINDOW_STATE, state);
      return { ok: true };
    },
    prompt(senderId: number, raw: unknown): Promise<DesignWindowPromptResult> {
      const bound = deps.boundSession(senderId);
      const projectId = deps.boundProject(senderId);
      if (!bound && !projectId) return Promise.resolve(failed('forbidden'));
      if (bound && !projectId) {
        const opened = deps.openedRoot(senderId);
        if (!opened || deps.root(bound) !== opened)
          return Promise.resolve(failed('Design workspace moved. Reopen this design window.'));
      }
      if (!record(raw)) return Promise.resolve(failed('invalid'));
      let text = '';
      if (raw.connect === true) {
        if (
          !onlyKeys(raw, ['connect', 'newChat']) ||
          (raw.newChat !== undefined && (raw.newChat !== true || bound || !projectId))
        )
          return Promise.resolve(failed('invalid'));
      } else {
        if (
          !onlyKeys(raw, ['text', 'skipIfStreaming']) ||
          !shortString(raw.text, MAX_PROMPT_CHARS) ||
          !raw.text.trim() ||
          (raw.skipIfStreaming !== undefined && typeof raw.skipIfStreaming !== 'boolean')
        )
          return Promise.resolve(failed('invalid'));
        text = raw.text;
      }
      const origin = deps.mainId();
      if (origin === null) return Promise.resolve(failed('主窗口不可用，请先打开CodeKiln主窗口'));
      const requestId = randomUUID();
      const { promise, resolve } = Promise.withResolvers<DesignWindowPromptResult>();
      const timer = setTimeout(() => {
        // 主窗口可能仍在冷启动会话后发出；不能断言没发，只说明结果未知。
        if (pending.delete(requestId))
          resolve(
            failed(
              'Main window did not respond in time; the prompt may still be sent. Check the conversation before retrying.'
            )
          );
      }, deps.timeoutMs ?? 120_000);
      timer.unref?.();
      pending.set(requestId, {
        origin,
        senderId,
        projectId,
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
      });
      const request: DesignWindowPromptRequest = {
        requestId,
        sessionId: bound,
        ...(projectId ? { projectId, windowId: senderId } : {}),
        ...(raw.connect === true ? { connect: true } : {}),
        ...(raw.newChat === true ? { newChat: true } : {}),
        text,
        skipIfStreaming: raw.skipIfStreaming === true,
      };
      if (!deps.sendToMain(IPC_CHANNELS.DESIGN_WINDOW_PROMPT_REQUEST, request)) {
        pending.delete(requestId);
        clearTimeout(timer);
        return Promise.resolve(failed('主窗口不可用，请先打开CodeKiln主窗口'));
      }
      return promise;
    },
    async bind(senderId: number, raw: unknown): Promise<DesignWindowResult> {
      const denied = { ok: false as const, error: 'Project chat no longer available' };
      if (
        !deps.isMain(senderId) ||
        !record(raw) ||
        !onlyKeys(raw, ['requestId', 'sessionId']) ||
        !sessionId(raw.sessionId) ||
        !sessionId(raw.requestId)
      )
        return denied;
      const entry = pending.get(raw.requestId);
      if (
        !entry?.projectId ||
        entry.origin !== senderId ||
        !(await deps.projectTarget(entry.projectId, raw.sessionId))
      )
        return denied;
      if (
        pending.get(raw.requestId) !== entry ||
        deps.boundProject(entry.senderId) !== entry.projectId
      )
        return denied;
      const existing = deps.boundSession(entry.senderId);
      if (existing) return existing === raw.sessionId ? { ok: true } : denied;
      if (!deps.bindProject(entry.senderId, raw.sessionId)) return denied;
      deps.sendToSession(raw.sessionId, IPC_CHANNELS.DESIGN_WINDOW_STATE, {
        sessionId: raw.sessionId,
        streaming: false,
        events: [],
      });
      return { ok: true };
    },
    promptResponse(senderId: number, raw: unknown): boolean {
      if (!record(raw) || typeof raw.requestId !== 'string') return false;
      const entry = pending.get(raw.requestId);
      if (!entry || entry.origin !== senderId) return false;
      if (raw.status !== 'sent' && raw.status !== 'queued' && raw.status !== 'failed') return false;
      pending.delete(raw.requestId);
      const error =
        typeof raw.error === 'string' && raw.error
          ? raw.error.slice(0, MAX_ERROR_CHARS)
          : undefined;
      entry.resolve({ status: raw.status, ...(error ? { error } : {}) });
      return true;
    },
    windowsChanged(sessions: string[]): void {
      for (const id of streaming.keys()) if (!sessions.includes(id)) streaming.delete(id);
      for (const id of chats.keys()) if (!sessions.includes(id)) chats.delete(id);
      for (const id of activeTools.keys()) if (!sessions.includes(id)) activeTools.delete(id);
      for (const [id, entry] of pending) {
        if (deps.boundProject(entry.senderId) || deps.boundSession(entry.senderId)) continue;
        pending.delete(id);
        entry.resolve(failed('Design window closed'));
      }
    },
  };
}

export function registerDesignWindowHandlers(): void {
  const handlers = createDesignWindowHandlers({
    isMain: isMainWebContents,
    mainId: () => {
      const main = getMainWindow();
      if (!main || main.isDestroyed()) return null;
      const contents = getWindowWebContents(main);
      return contents.isDestroyed() ? null : contents.id;
    },
    boundSession: designWindowSession,
    boundProject: designWindowProject,
    projectTarget: isDesignWindowTarget,
    openProject: openDesignProjectWindow,
    showChat: async (id) => (await import('../services/notifications')).focusSession(id),
    bindProject: bindDesignProjectSession,
    target: designWindowSessionId,
    root: (id) => (designWindowSessionId(id) === id ? designSessionRoot(id) : null),
    openedRoot: designWindowOpenedRoot,
    open: openDesignWindow,
    sessions: designWindowSessions,
    sendToSession: (id, channel, payload) => {
      const win = designWindowFor(id);
      if (win) sendToWindow(win, channel, payload);
    },
    sendToMain: (channel, payload) => {
      const main = getMainWindow();
      if (!main || main.isDestroyed()) return false;
      sendToWindow(main, channel, payload);
      return true;
    },
  });
  onDesignWindowsChanged((sessions) => {
    handlers.windowsChanged(sessions);
    const main = getMainWindow();
    if (main && !main.isDestroyed())
      sendToWindow(main, IPC_CHANNELS.DESIGN_WINDOWS_CHANGED, sessions);
  });
  // 设计窗口发起的请求同样只认顶层 frame（引擎 iframe 没有 preload，这里再兜一层）。
  const topFrame = (event: Electron.IpcMainInvokeEvent) =>
    event.senderFrame !== null && event.senderFrame === event.sender.mainFrame;
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_OPEN, (event, raw: unknown) =>
    topFrame(event) ? handlers.open(event.sender.id, raw) : { ok: false, error: 'forbidden' }
  );
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_TAKE_LAUNCH, (event, raw: unknown) =>
    topFrame(event) && raw === undefined ? takeDesignWindowLaunch(event.sender.id) : null
  );
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_SHOW_CHAT, (event, raw: unknown) =>
    topFrame(event) && raw === undefined
      ? handlers.showChat(event.sender.id)
      : { ok: false, error: 'forbidden' }
  );
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_BIND, (event, raw: unknown) =>
    topFrame(event) ? handlers.bind(event.sender.id, raw) : { ok: false, error: 'forbidden' }
  );
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_LIST, (event) =>
    topFrame(event) ? handlers.list(event.sender.id) : []
  );
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_INFO, (event) =>
    topFrame(event) ? handlers.info(event.sender.id) : { ok: false, error: 'forbidden' }
  );
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_PUSH_STATE, (event, raw: unknown) =>
    topFrame(event) ? handlers.state(event.sender.id, raw) : { ok: false, error: 'forbidden' }
  );
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_PROMPT, (event, raw: unknown) =>
    topFrame(event)
      ? handlers.prompt(event.sender.id, raw)
      : { status: 'failed', error: 'forbidden' }
  );
  ipcMain.handle(IPC_CHANNELS.DESIGN_WINDOW_PROMPT_RESPONSE, (event, raw: unknown) => ({
    ok: topFrame(event) && handlers.promptResponse(event.sender.id, raw),
  }));
}
