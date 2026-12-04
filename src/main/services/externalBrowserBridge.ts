import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  EXTERNAL_BRIDGE_MAX_MESSAGE_BYTES,
  EXTERNAL_BRIDGE_PROTOCOL,
  type ExternalBridgeHello,
  parseExternalBridgeMessage,
  serializeExternalBridgeRequest,
} from '@shared/browser/externalBridge';
import type { ExternalBridgeTransport } from './externalBrowserHost';

export interface ExternalBrowserBridgeOptions {
  endpointPath: string;
  /** Windows uses an authenticated loopback connection from the native host. */
  tcp?: boolean;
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

function frame(json: string): Buffer {
  const length = Buffer.byteLength(json);
  if (length > EXTERNAL_BRIDGE_MAX_MESSAGE_BYTES) {
    throw new Error('Browser request is too large for Chrome Native Messaging (1 MiB limit)');
  }
  const data = Buffer.allocUnsafe(4 + length);
  data.writeUInt32LE(length);
  data.write(json, 4);
  return data;
}

/** Chrome's length prefix may span chunks; validate the length before allocating. */
function readFrames(socket: Socket, limit: () => number, receive: (raw: unknown) => void) {
  const header = Buffer.alloc(4);
  let body: Buffer | undefined;
  let offset = 0;
  socket.on('data', (chunk: Buffer) => {
    for (let index = 0; index < chunk.length && !socket.destroyed; ) {
      const buffer = body ?? header;
      const size = Math.min(buffer.length - offset, chunk.length - index);
      chunk.copy(buffer, offset, index, index + size);
      index += size;
      offset += size;
      if (offset !== buffer.length) continue;
      offset = 0;
      if (!body) {
        const length = header.readUInt32LE();
        if (!length || length > limit()) {
          socket.destroy();
          return;
        }
        body = Buffer.allocUnsafe(length);
      } else {
        let value: unknown;
        try {
          value = JSON.parse(body.toString('utf8'));
        } catch {
          socket.destroy();
          return;
        }
        body = undefined;
        receive(value);
      }
    }
  });
}

function publishEndpoint(path: string, descriptor: string): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const directory = lstatSync(parent);
  if (!directory.isDirectory() || (process.getuid && directory.uid !== process.getuid())) {
    throw new Error('The browser host discovery directory is not owned by this user');
  }
  if (process.platform !== 'win32') chmodSync(parent, 0o700);
  const partial = `${path}.${randomBytes(8).toString('hex')}`;
  try {
    writeFileSync(partial, descriptor, { flag: 'wx', mode: 0o600 });
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
}

const HEX32 = /^[a-f0-9]{64}$/;
const signedProof = (key: Buffer, side: 'app' | 'host', challenge: string, nonce: string) =>
  createHmac('sha256', key).update(`${side}:${challenge}:${nonce}`).digest();

/** The extension itself only talks stdio with Chrome's allowed native host. */
export class ExternalBrowserBridge implements ExternalBridgeTransport {
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(connected: boolean) => void>();
  private readonly clients = new Set<Socket>();
  private readonly tcp: boolean;
  private server: Server | null = null;
  private socketDirectory: string | null = null;
  private descriptor: string | null = null;
  private startPromise: Promise<void> | null = null;
  private socket: Socket | null = null;
  private helloValue: ExternalBridgeHello | null = null;
  private readonly requestPrefix = randomBytes(8).toString('hex');
  private counter = 0;

  constructor(private readonly options: ExternalBrowserBridgeOptions) {
    this.tcp = options.tcp ?? process.platform === 'win32';
  }

  isListening(): boolean {
    return this.descriptor !== null;
  }

  isConnected(): boolean {
    return this.socket !== null && !this.socket.destroyed;
  }

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hello(): ExternalBridgeHello | null {
    return this.helloValue;
  }

  start(): Promise<void> {
    this.startPromise ??= this.open();
    return this.startPromise;
  }

  private async open(): Promise<void> {
    // On Unix the filesystem is the boundary. On Windows the host reads a
    // fresh process proof from this user's app data (never passed to Chrome).
    const proof = this.tcp ? randomBytes(32) : null;
    this.socketDirectory = proof ? null : mkdtempSync(join(tmpdir(), 'ck-b-'));
    const socket = this.socketDirectory ? join(this.socketDirectory, 's') : null;
    const server = createServer((client) => this.accept(client, proof));
    server.maxConnections = 8;
    this.server = server;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socket ? { path: socket } : { host: '127.0.0.1', port: 0 }, () => {
          server.removeListener('error', reject);
          server.on('error', () => void this.stop());
          resolve();
        });
      });
      const address = server.address();
      if (socket) chmodSync(socket, 0o600);
      const descriptor = JSON.stringify(
        socket
          ? { socket }
          : { port: typeof address === 'object' && address?.port, proof: proof?.toString('hex') }
      );
      publishEndpoint(this.options.endpointPath, descriptor);
      this.descriptor = descriptor;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  private accept(client: Socket, proof: Buffer | null): void {
    this.clients.add(client);
    let authenticated = !proof;
    const clearHandshake = () => clearTimeout(timer);
    const timer = setTimeout(() => client.destroy(), this.options.authTimeoutMs ?? 5_000);
    timer.unref();
    client.on('error', () => client.destroy());
    client.on('close', () => {
      clearHandshake();
      this.clients.delete(client);
      if (this.socket !== client) return;
      this.socket = null;
      this.helloValue = null;
      this.failAll(new Error('Your browser disconnected from CodeKiln'));
      this.notify();
    });
    const challenge = proof ? randomBytes(32).toString('hex') : '';
    const accepted = (appProof?: string) =>
      client.write(frame(JSON.stringify({ type: 'bridge', connected: true, proof: appProof })));
    if (authenticated) accepted();
    else client.write(frame(JSON.stringify({ type: 'challenge', challenge })));
    readFrames(
      client,
      () => (this.socket === client ? EXTERNAL_BRIDGE_MAX_MESSAGE_BYTES : 4096),
      (raw) => {
        if (!authenticated) {
          const nonce = proof && this.checkProof(raw, proof, challenge);
          if (!proof || !nonce) {
            client.destroy();
            return;
          }
          authenticated = true;
          accepted(signedProof(proof, 'app', challenge, nonce).toString('hex'));
          return;
        }
        const message = parseExternalBridgeMessage(raw);
        if (message?.kind === 'hello') {
          // A second Chrome profile must not steal work from the connected one.
          if (
            message.protocol !== EXTERNAL_BRIDGE_PROTOCOL ||
            (this.socket && this.socket !== client)
          ) {
            client.destroy();
            return;
          }
          const firstHello = this.socket !== client;
          clearHandshake();
          this.socket = client;
          this.helloValue = message;
          if (firstHello) this.notify();
        } else if (this.socket === client && message && message.kind !== 'event') {
          const pending = this.takePending(message.id);
          if (message.kind === 'error') pending?.reject(new Error(message.error));
          else pending?.resolve(message.result);
        }
      }
    );
  }

  private checkProof(raw: unknown, proof: Buffer, challenge: string): string | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { type, nonce, proof: offered } = raw as Record<string, unknown>;
    if (
      type !== 'auth' ||
      typeof nonce !== 'string' ||
      typeof offered !== 'string' ||
      !HEX32.test(nonce) ||
      !HEX32.test(offered)
    )
      return null;
    return timingSafeEqual(
      signedProof(proof, 'host', challenge, nonce),
      Buffer.from(offered, 'hex')
    )
      ? nonce
      : null;
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.isConnected());
      } catch {
        // A broken UI observer cannot break the transport.
      }
    }
  }

  private takePending(id: string): Pending | undefined {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (pending.onAbort) pending.signal?.removeEventListener('abort', pending.onAbort);
    return pending;
  }

  private failAll(error: Error): void {
    for (const id of this.pending.keys()) this.takePending(id)?.reject(error);
  }

  async send(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.destroyed) throw new Error('Your browser is not connected to CodeKiln');
    if (signal?.aborted) throw new Error('Browser action aborted');
    const id = `r${this.requestPrefix}_${++this.counter}`;
    const data = frame(serializeExternalBridgeRequest(id, method, params));
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      this.takePending(id)?.reject(new Error(`Your browser did not answer ${method} in time`));
    }, this.options.timeoutMs ?? 30_000);
    timer.unref();
    const onAbort = () => this.takePending(id)?.reject(new Error('Browser action aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });
    this.pending.set(id, { resolve, reject, timer, signal, onAbort });
    socket.write(data, (error) => {
      if (error) this.takePending(id)?.reject(error);
    });
    return promise;
  }

  async stop(): Promise<void> {
    await this.startPromise?.catch(() => {});
    await this.close();
    this.startPromise = null;
  }

  private async close(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    if (this.descriptor !== null) {
      try {
        if (readFileSync(this.options.endpointPath, 'utf8') === this.descriptor) {
          rmSync(this.options.endpointPath, { force: true });
        }
      } catch {
        // Already gone; the host will retry discovery.
      }
      this.descriptor = null;
    }
    const connected = this.socket !== null;
    this.socket = null;
    this.helloValue = null;
    this.failAll(new Error('CodeKiln stopped the browser bridge'));
    for (const client of this.clients) client.destroy();
    if (connected) this.notify();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (this.socketDirectory) rmSync(this.socketDirectory, { recursive: true, force: true });
    this.socketDirectory = null;
  }
}
