import { randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { dirname } from 'node:path';
import type { Duplex } from 'node:stream';
import {
  createChannel,
  FRAME_LIMIT,
  hello,
  orderedChannel,
  parseHello,
} from '@shared/chromeCompanion/channel';
import {
  CHROME_COMPANION_PORTS,
  CHROME_COMPANION_PROTOCOL,
  type ChromeCompanionStatus,
  type CompanionAgentEvent,
  type CompanionBrowserMethod,
  type CompanionClientMethod,
  type CompanionHostMessage,
  type CompanionModelOption,
  type CompanionModelRef,
  type CompanionTabSummary,
  isAllowedCompanionOrigin,
  isLoopbackAddress,
  isRecord,
  normalizeCompanionToken,
  parseCompanionClientMessage,
  parseCompanionTabSummary,
} from '@shared/chromeCompanion/protocol';
import { WebSocket, WebSocketServer } from 'ws';

const DEFAULT_TIMEOUT_MS = 35_000;
const AUTH_TIMEOUT_MS = 2_500;
const TOKEN_BYTES = 32;

export interface CompanionAuthPayload {
  hostName: string;
  defaultModel?: CompanionModelRef;
  models: CompanionModelOption[];
}

export interface ChromeCompanionBridgeOptions {
  tokenPath: string;
  ports?: readonly number[];
  timeoutMs?: number;
  authTimeoutMs?: number;
  getAuthPayload?: () => Promise<CompanionAuthPayload> | CompanionAuthPayload;
  getSessionCount?: () => number;
  onDisconnect?: (reset: boolean) => void;
}

interface PendingBrowserCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export function writeFreshCompanionToken(tokenPath: string): string {
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  mkdirSync(dirname(tokenPath), { recursive: true, mode: 0o700 });
  const temp = `${tokenPath}.${randomUUID()}`;
  try {
    writeFileSync(temp, `${token}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, tokenPath);
  } finally {
    rmSync(temp, { force: true });
  }
  return token;
}

export function readOrCreateCompanionToken(tokenPath: string): string {
  if (existsSync(tokenPath)) {
    const info = lstatSync(tokenPath);
    if (!info.isFile() || info.nlink !== 1) throw new Error('Invalid pairing token file');
    if (process.platform !== 'win32' && (info.mode & 0o777) !== 0o600) chmodSync(tokenPath, 0o600);
    const existing = normalizeCompanionToken(readFileSync(tokenPath, 'utf8'));
    if (existing) return existing;
  }
  return writeFreshCompanionToken(tokenPath);
}

export type CompanionRequestHandler = (
  method: CompanionClientMethod,
  params: Record<string, unknown>,
  signal: AbortSignal
) => Promise<unknown> | unknown;

export class ChromeCompanionBridge {
  private readonly tokenPath: string;
  private token: string;
  private readonly ports: readonly number[];
  private readonly timeoutMs: number;
  private readonly authTimeoutMs: number;
  private readonly getAuthPayload?: () => Promise<CompanionAuthPayload> | CompanionAuthPayload;
  private readonly getSessionCount?: () => number;
  private readonly onDisconnect?: (reset: boolean) => void;
  private readonly channels = new WeakMap<WebSocket, ReturnType<typeof orderedChannel>>();
  private connection = new AbortController();
  private turnId?: string;
  private pairedOrigin?: string;
  private epoch = 0;

  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private boundPort: number | null = null;
  private extensionId: string | undefined;
  private assistantName = '小满';
  private activeTabs: CompanionTabSummary[] = [];
  private activeTabId: number | null = null;
  private callCounter = 0;

  private readonly pendingBrowser = new Map<string, PendingBrowserCall>();
  private readonly statusListeners = new Set<(status: ChromeCompanionStatus) => void>();
  private readonly tabsListeners = new Set<
    (tabs: CompanionTabSummary[], activeTabId: number | null) => void
  >();
  private readonly takeoverListeners = new Set<
    (event: { sessionId?: string; tabId?: number; reason: string }) => void
  >();
  private requestHandler: CompanionRequestHandler | null = null;

  constructor(options: ChromeCompanionBridgeOptions) {
    this.tokenPath = options.tokenPath;
    this.token = readOrCreateCompanionToken(options.tokenPath);
    this.ports = options.ports ?? CHROME_COMPANION_PORTS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.authTimeoutMs = options.authTimeoutMs ?? AUTH_TIMEOUT_MS;
    this.getAuthPayload = options.getAuthPayload;
    this.getSessionCount = options.getSessionCount;
    this.onDisconnect = options.onDisconnect;
  }

  pairingToken(): string {
    return this.token;
  }

  regenerateToken(): string {
    this.token = writeFreshCompanionToken(this.tokenPath);
    this.epoch++;
    this.pairedOrigin = undefined;
    this.disconnectActiveSocket('Token regenerated', true);
    for (const client of this.wss?.clients ?? []) client.terminate();
    this.emitStatus();
    return this.token;
  }

  port(): number | null {
    return this.boundPort;
  }

  isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  tabs(): CompanionTabSummary[] {
    return this.activeTabs;
  }

  currentActiveTabId(): number | null {
    return this.activeTabId;
  }

  currentAssistantName(): string {
    return this.assistantName;
  }

  status(): ChromeCompanionStatus {
    return {
      listening: this.boundPort !== null,
      port: this.boundPort,
      connected: this.isConnected(),
      ...(this.extensionId ? { extensionId: this.extensionId } : {}),
      activeTabs: this.activeTabs.length,
      sessionCount: this.getSessionCount?.() ?? 0,
    };
  }

  onStatusChange(listener: (status: ChromeCompanionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onTabsChanged(
    listener: (tabs: CompanionTabSummary[], activeTabId: number | null) => void
  ): () => void {
    this.tabsListeners.add(listener);
    return () => this.tabsListeners.delete(listener);
  }

  onTakeover(
    listener: (event: { sessionId?: string; tabId?: number; reason: string }) => void
  ): () => void {
    this.takeoverListeners.add(listener);
    return () => this.takeoverListeners.delete(listener);
  }

  setRequestHandler(handler: CompanionRequestHandler | null): void {
    this.requestHandler = handler;
  }

  notifyStatusChanged(): void {
    this.emitStatus();
  }

  async start(): Promise<number> {
    if (this.boundPort !== null) return this.boundPort;
    for (const candidate of this.ports) {
      const bound = await this.tryListen(candidate);
      if (bound !== null) {
        this.boundPort = bound;
        this.emitStatus();
        return bound;
      }
    }
    throw new Error('Could not bind a loopback port for Chrome Companion bridge');
  }

  async stop(): Promise<void> {
    this.epoch++;
    this.disconnectActiveSocket('Bridge stopped', true);
    const wss = this.wss;
    const server = this.server;
    this.wss = null;
    this.server = null;
    this.boundPort = null;
    if (wss) {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // Ignore close errors during shutdown.
        }
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    this.emitStatus();
  }

  setTurn(id?: string) {
    this.turnId = id;
  }

  pushAgentEvent(
    sessionId: string,
    event: CompanionAgentEvent,
    generation: string,
    seq: number
  ): void {
    if (!this.isConnected()) return;
    this.sendRaw(this.socket!, { type: 'agent_event', sessionId, event, generation, seq });
  }

  callBrowser(
    method: CompanionBrowserMethod,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (!this.isConnected()) {
      return Promise.reject(
        new Error('Chrome 伴生扩展未连接，请先在 Chrome 中打开扩展并完成配对。')
      );
    }
    const turnId = this.turnId;
    const ws = this.socket;
    if (signal?.aborted || !turnId || !ws) {
      return Promise.reject(new Error('Browser action aborted'));
    }
    const id = `cb-${++this.callCounter}`;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        const entry = this.pendingBrowser.get(id);
        if (!entry) return;
        this.pendingBrowser.delete(id);
        clearTimeout(entry.timer);
        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener('abort', entry.onAbort);
        }
      };
      const timer = setTimeout(() => {
        this.sendRaw(ws, { type: 'browser_cancel', id });
        cleanup();
        reject(new Error(`Chrome extension request ${method} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      timer.unref();
      const onAbort = () => {
        this.sendRaw(ws, { type: 'browser_cancel', id });
        cleanup();
        reject(new Error('Browser action aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pendingBrowser.set(id, {
        resolve: (value) => {
          cleanup();
          if (
            method === 'tabs.list' &&
            (!isRecord(value) ||
              !Array.isArray(value.tabs) ||
              value.tabs.length > 200 ||
              !value.tabs.every((t) => parseCompanionTabSummary(t)))
          )
            return reject(new Error('Invalid tab list'));
          if (method === 'tabs.open' && !parseCompanionTabSummary(value))
            return reject(new Error('Invalid tab'));
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
        timer,
        signal,
        onAbort,
      });
      try {
        this.sendRaw(ws, { type: 'browser_req', id, method, params, turnId });
      } catch (error) {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private tryListen(port: number): Promise<number | null> {
    return new Promise((resolve) => {
      const server = createServer((_req, res) => {
        res.statusCode = 426;
        res.end('Upgrade Required');
      });
      const wss = new WebSocketServer({
        noServer: true,
        maxPayload: FRAME_LIMIT,
      });

      server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (
          !isLoopbackAddress(req.socket.remoteAddress) ||
          !isAllowedCompanionOrigin(req.headers.origin)
        ) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          this.handleSocket(ws, req.headers.origin!);
        });
      });

      const onError = () => {
        server.close(() => resolve(null));
      };
      server.once('error', onError);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', onError);
        server.on('error', () => {
          if (this.server === server) void this.stop();
        });
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          server.close(() => resolve(null));
          return;
        }
        this.server = server;
        this.wss = wss;
        resolve(addr.port);
      });
    });
  }

  private handleSocket(ws: WebSocket, origin: string): void {
    const epoch = this.epoch;
    let phase: 'hello' | 'deriving' | 'auth' | 'catalog' | 'ready' = 'hello';
    const fail = () => {
      this.channels.get(ws)?.close();
      ws.terminate();
    };
    const authTimer = setTimeout(fail, this.authTimeoutMs);
    authTimer.unref();
    ws.binaryType = 'arraybuffer';
    ws.on('error', fail);
    const receive = (raw: unknown) => {
      if (epoch !== this.epoch || ws.readyState !== WebSocket.OPEN) return;
      const message = parseCompanionClientMessage(raw);
      if (!message) return fail();
      if (phase === 'auth') {
        if (message.type !== 'auth' || (this.pairedOrigin && origin !== this.pairedOrigin))
          return fail();
        phase = 'catalog';
        this.pairedOrigin = origin;
        if (this.socket && this.socket !== ws) {
          this.disconnectActiveSocket('Replaced by newer extension connection');
        }
        this.connection = new AbortController();
        this.socket = ws;
        this.extensionId = origin.slice('chrome-extension://'.length);
        if (message.assistantName) this.assistantName = message.assistantName;
        void this.sendAuthOk(ws)
          .then(() => {
            clearTimeout(authTimer);
            phase = 'ready';
          })
          .catch(fail);
        return;
      }
      if (phase !== 'ready' || this.socket !== ws) return fail();
      switch (message.type) {
        case 'ping':
          this.sendRaw(ws, { type: 'pong' });
          break;
        case 'browser_res': {
          const pending = this.pendingBrowser.get(message.id);
          if (!pending) break;
          if (message.ok) pending.resolve(message.result);
          else pending.reject(new Error(message.error));
          break;
        }
        case 'tabs_changed': {
          this.activeTabs = message.tabs;
          this.activeTabId =
            message.activeTabId ?? message.tabs.find((t) => t.active)?.tabId ?? null;
          for (const listener of this.tabsListeners) {
            listener(this.activeTabs, this.activeTabId);
          }
          this.emitStatus();
          break;
        }
        case 'takeover': {
          for (const listener of this.takeoverListeners) {
            listener({
              ...(message.sessionId ? { sessionId: message.sessionId } : {}),
              ...(message.tabId !== undefined ? { tabId: message.tabId } : {}),
              reason: message.reason,
            });
          }
          break;
        }
        case 'req': {
          void this.handleClientRequest(ws, message.id, message.method, message.params);
          break;
        }
        case 'auth':
          // Ignore duplicate auth frames on an already-authenticated socket.
          break;
      }
    };
    ws.on('message', (data, binary) => {
      if (epoch !== this.epoch || ws.readyState !== WebSocket.OPEN) return fail();
      if (phase !== 'hello') {
        const channel = this.channels.get(ws);
        if (!channel || !binary || !(data instanceof ArrayBuffer)) return fail();
        channel.read(data);
        return;
      }
      if (binary || !(data instanceof Buffer) || data.byteLength > 512) return fail();
      try {
        const client = parseHello(JSON.parse(data.toString()));
        if (!client) return fail();
        phase = 'deriving';
        const server = hello();
        void createChannel('host', this.token, origin, client, server)
          .then((keys) => {
            if (epoch !== this.epoch || ws.readyState !== WebSocket.OPEN) return fail();
            this.channels.set(
              ws,
              orderedChannel(keys, (frame) => ws.send(frame), receive, fail)
            );
            phase = 'auth';
            ws.send(JSON.stringify(server));
          })
          .catch(fail);
      } catch {
        fail();
      }
    });
    ws.on('close', () => {
      clearTimeout(authTimer);
      this.channels.get(ws)?.close();
      if (this.socket === ws) {
        this.disconnectActiveSocket('Connection closed');
        this.emitStatus();
      }
    });
  }

  private async sendAuthOk(ws: WebSocket): Promise<void> {
    try {
      const payload = (await this.getAuthPayload?.()) ?? {
        hostName: 'CodeKiln',
        models: [],
      };
      if (this.socket !== ws || ws.readyState !== WebSocket.OPEN) return;
      this.sendRaw(ws, {
        type: 'auth_result',
        ok: true,
        protocol: CHROME_COMPANION_PROTOCOL,
        hostName: payload.hostName,
        ...(payload.defaultModel ? { defaultModel: payload.defaultModel } : {}),
        models: payload.models,
      });
      this.emitStatus();
    } catch {
      if (this.socket === ws) {
        ws.close(4006, 'Host initialization failed');
      }
    }
  }

  private async handleClientRequest(
    ws: WebSocket,
    id: string,
    method: CompanionClientMethod,
    params: Record<string, unknown>
  ): Promise<void> {
    if (!this.requestHandler) {
      this.sendRaw(ws, { type: 'res', id, ok: false, error: 'Agent bridge is not ready' });
      return;
    }
    try {
      const result = await this.requestHandler(method, params, this.connection.signal);
      if (this.socket === ws && ws.readyState === WebSocket.OPEN) {
        this.sendRaw(ws, { type: 'res', id, ok: true, result });
      }
    } catch (error) {
      if (this.socket === ws && ws.readyState === WebSocket.OPEN) {
        this.sendRaw(ws, {
          type: 'res',
          id,
          ok: false,
          error:
            error instanceof Error && error.name === 'CompanionRequestError'
              ? error.message
              : '请求未完成，请检查会话、模型和连接状态。',
        });
      }
    }
  }

  private sendRaw(ws: WebSocket, message: CompanionHostMessage): void {
    if (ws === this.socket && ws.readyState === WebSocket.OPEN)
      this.channels.get(ws)?.write(message);
  }

  private disconnectActiveSocket(reason: string, reset = false): void {
    const current = this.socket;
    this.socket = null;
    this.connection.abort();
    this.turnId = undefined;
    this.extensionId = undefined;
    this.activeTabs = [];
    this.activeTabId = null;
    this.rejectAllPending(new Error(reason));
    this.onDisconnect?.(reset);
    if (current) {
      try {
        this.channels.get(current)?.close();
        current.terminate();
      } catch {
        // Ignore close errors.
      }
    }
  }

  private rejectAllPending(error: Error): void {
    for (const entry of [...this.pendingBrowser.values()]) {
      entry.reject(error);
    }
    this.pendingBrowser.clear();
  }

  private emitStatus(): void {
    const next = this.status();
    for (const listener of this.statusListeners) {
      listener(next);
    }
  }
}
