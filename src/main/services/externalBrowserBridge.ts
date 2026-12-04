import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname } from 'node:path';
import type { Duplex } from 'node:stream';
import {
  EXTERNAL_BRIDGE_PROTOCOL,
  type ExternalBridgeHello,
  normalizePairingToken,
  parseExternalBridgeMessage,
  serializeExternalBridgeRequest,
} from '@shared/browser/externalBridge';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import type { ExternalBridgeTransport } from './externalBrowserHost';

/**
 * 用户浏览器里的扩展与 Main 之间的 loopback 通道。
 *
 * 只绑 127.0.0.1，且第一帧必须是配对令牌：本机任意进程都能连本地端口，
 * 没有令牌就等于把用户的浏览器交给任何程序。令牌只留在 Main 的文件里，
 * 通过一个只读 IPC 通道交给设置页显示。
 */

/** 与 background.js 的 PORTS 一致：扩展按这个范围逐个试。 */
export const EXTERNAL_BRIDGE_PORTS = [45871, 45872, 45873, 45874, 45875] as const;

const DEFAULT_TIMEOUT_MS = 30_000;
const AUTH_TIMEOUT_MS = 2_000;
const TOKEN_BYTES = 32;

export interface ExternalBrowserBridgeOptions {
  /** 令牌文件路径；目录不存在时创建。 */
  tokenPath: string;
  ports?: readonly number[];
  timeoutMs?: number;
  authTimeoutMs?: number;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

/** 令牌文件坏了就重新生成：配对失败比带着一个读不出来的文件更容易解释。 */
export function readOrCreatePairingToken(tokenPath: string): string {
  try {
    if (existsSync(tokenPath)) {
      const existing = normalizePairingToken(readFileSync(tokenPath, 'utf8'));
      if (existing) return existing;
    }
  } catch {
    // 读不出来：下面重新写一份。
  }
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  mkdirSync(dirname(tokenPath), { recursive: true });
  writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  try {
    // 已存在的文件不会被 writeFileSync 的 mode 收紧。
    chmodSync(tokenPath, 0o600);
  } catch {
    // 非 POSIX 平台没有这个概念。
  }
  return token;
}

const isLoopback = (address: string | undefined): boolean =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';

export class ExternalBrowserBridge implements ExternalBridgeTransport {
  private readonly token: string;
  private readonly ports: readonly number[];
  private readonly timeoutMs: number;
  private readonly authTimeoutMs: number;
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(connected: boolean) => void>();
  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private helloValue: ExternalBridgeHello | null = null;
  private counter = 0;
  private boundPort: number | null = null;

  constructor(options: ExternalBrowserBridgeOptions) {
    this.token = readOrCreatePairingToken(options.tokenPath);
    this.ports = options.ports ?? EXTERNAL_BRIDGE_PORTS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.authTimeoutMs = options.authTimeoutMs ?? AUTH_TIMEOUT_MS;
  }

  /** 设置页显示给用户抄进扩展的那串。 */
  pairingToken(): string {
    return this.token;
  }

  port(): number | null {
    return this.boundPort;
  }

  isConnected(): boolean {
    return this.socket !== null;
  }

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hello(): ExternalBridgeHello | null {
    return this.helloValue;
  }

  async start(): Promise<number> {
    if (this.boundPort !== null) return this.boundPort;
    for (const port of this.ports) {
      const started = await this.listen(port);
      if (started) return started;
    }
    throw new Error(
      `No loopback port in ${this.ports.join(', ')} is free; close the app holding it and restart CodeKiln.`
    );
  }

  private async listen(port: number): Promise<number | null> {
    const server = createServer((_request, response) => {
      // 这个端口只服务扩展；普通 HTTP 请求得到一个空响应。
      response.writeHead(426, { 'content-type': 'text/plain' });
      response.end('CodeKiln browser bridge: WebSocket only\n');
    });
    const wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (request, socket, head) => {
      if (!isLoopback(request.socket.remoteAddress)) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket as Duplex, head, (client) => this.accept(client));
    });
    const bound = await new Promise<number | null>((resolve) => {
      const onError = () => resolve(null);
      server.once('error', onError);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', onError);
        const address = server.address();
        resolve(typeof address === 'object' && address ? address.port : null);
      });
    });
    if (bound === null) {
      server.close();
      wss.close();
      return null;
    }
    this.server = server;
    this.wss = wss;
    this.boundPort = bound;
    return bound;
  }

  private accept(client: WebSocket): void {
    let authenticated = false;
    const authTimer = setTimeout(() => {
      if (!authenticated) client.close(4401, 'pairing token required');
    }, this.authTimeoutMs);
    authTimer.unref?.();
    client.on('message', (data: RawData) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        client.close(4400, 'malformed frame');
        return;
      }
      if (!authenticated) {
        authenticated = this.checkAuth(parsed);
        if (!authenticated) {
          client.close(4403, 'pairing token rejected');
          return;
        }
        clearTimeout(authTimer);
        this.adopt(client);
        return;
      }
      this.receive(parsed);
    });
  }

  private checkAuth(raw: unknown): boolean {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const message = raw as Record<string, unknown>;
    if (message.type !== 'auth') return false;
    const offered = normalizePairingToken(message.token);
    if (!offered) return false;
    const expected = Buffer.from(this.token, 'hex');
    const actual = Buffer.from(offered, 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  private adopt(client: WebSocket): void {
    // 新连接顶掉旧的：用户重装扩展后旧 socket 可能还半开着。
    if (this.socket && this.socket !== client) {
      const previous = this.socket;
      this.socket = null;
      try {
        previous.close(4409, 'replaced by a newer connection');
      } catch {
        // 已经走了。
      }
    }
    this.socket = client;
    this.helloValue = null;
    client.on('close', () => {
      if (this.socket !== client) return;
      this.socket = null;
      this.helloValue = null;
      this.failAll(new Error('Your browser disconnected from CodeKiln'));
      this.notify();
    });
    client.on('error', () => {
      // close 随后就到。
    });
    client.send(JSON.stringify({ type: 'bridge', connected: true }));
    this.notify();
  }

  private notify(): void {
    const connected = this.isConnected();
    for (const listener of this.listeners) {
      try {
        listener(connected);
      } catch {
        // 一个监听器坏了不能影响通道本身。
      }
    }
  }

  private receive(raw: unknown): void {
    const message = parseExternalBridgeMessage(raw);
    if (!message) return;
    if (message.kind === 'hello') {
      // 协议号对不上就断开：老版本不该被当成能用的通道。
      if (message.protocol !== EXTERNAL_BRIDGE_PROTOCOL) {
        this.helloValue = null;
        this.socket?.close(4426, `unsupported bridge protocol ${message.protocol}`);
        return;
      }
      this.helloValue = message;
      return;
    }
    if (message.kind === 'event') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (pending.onAbort) pending.signal?.removeEventListener('abort', pending.onAbort);
    if (message.kind === 'error') pending.reject(new Error(message.error));
    else pending.resolve(message.result);
  }

  private failAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (pending.onAbort) pending.signal?.removeEventListener('abort', pending.onAbort);
      pending.reject(error);
    }
  }

  async send(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN)
      throw new Error('Your browser is not connected to CodeKiln');
    if (signal?.aborted) throw new Error('Browser action aborted');
    const id = `r${++this.counter}`;
    const frame = serializeExternalBridgeRequest(id, method, params);
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (pending.onAbort) pending.signal?.removeEventListener('abort', pending.onAbort);
      pending.reject(new Error(`Your browser did not answer ${method} in time`));
    }, this.timeoutMs);
    timer.unref?.();
    const onAbort = signal
      ? () => {
          const pending = this.pending.get(id);
          if (!pending) return;
          this.pending.delete(id);
          clearTimeout(pending.timer);
          pending.reject(new Error('Browser action aborted'));
        }
      : undefined;
    signal?.addEventListener('abort', onAbort!, { once: true });
    this.pending.set(id, { resolve, reject, timer, signal, onAbort });
    try {
      socket.send(frame);
    } catch (error) {
      const pending = this.pending.get(id);
      if (pending) {
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (pending.onAbort) pending.signal?.removeEventListener('abort', pending.onAbort);
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return promise;
  }

  async stop(): Promise<void> {
    this.failAll(new Error('CodeKiln stopped the browser bridge'));
    const socket = this.socket;
    this.socket = null;
    this.helloValue = null;
    try {
      socket?.close(1001, 'CodeKiln is shutting down');
    } catch {
      // 已经走了。
    }
    const wss = this.wss;
    this.wss = null;
    const server = this.server;
    this.server = null;
    this.boundPort = null;
    await new Promise<void>((resolve) => {
      if (!server) {
        wss?.close();
        resolve();
        return;
      }
      server.close(() => resolve());
      wss?.close();
    });
  }
}
