import type WebSocket from 'ws';
import type { NoiseKeyPair } from './noise';
import { connectWebSocket, relayHostId, signRelayChallenge, websocketUrl } from './relay';
import { type RawTransport, WebSocketTransport } from './transport';
import { base64url } from './validation';
import { listenWebSocket } from './wsMailbox';

export interface RelayHostOptions {
  origin: string;
  accessKey: string;
  identity: NoiseKeyPair;
  pin?: string;
  onConnection: (transport: RawTransport) => void;
  onState?: (state: string) => void;
}
export class RelayHost {
  private control?: WebSocket;
  private pipes = new Set<RawTransport>();
  private stopped = false;
  private started = false;
  private reconnect?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private retry = 0;
  private pingAt = 0;
  rtt?: number;
  constructor(private options: RelayHostOptions) {}
  start(): Promise<void> {
    if (this.started) return Promise.reject(new Error('Already started'));
    this.started = true;
    return this.open();
  }
  private async open(): Promise<void> {
    if (this.stopped) throw new Error('Relay host closed');
    this.options.onState?.('connecting');
    const id = relayHostId(this.options.identity.publicKey);
    let ws: WebSocket;
    try {
      ws = await connectWebSocket(
        websocketUrl(this.options.origin, `/v1/hosts/${id}`),
        this.options.pin
      );
    } catch (error) {
      this.options.onState?.('closed');
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('SPKI') && !this.stopped) this.scheduleReconnect();
      throw error;
    }
    if (this.stopped) {
      ws.close();
      throw new Error('Relay host closed');
    }
    this.control = ws;
    return new Promise((resolve, reject) => {
      let ready = false;
      let challenged = false;
      let fatal = false;
      const timeout = setTimeout(() => {
        ws.terminate();
        reject(new Error('Relay sign-in timeout'));
      }, 10000);
      timeout.unref();
      listenWebSocket(ws, (data, binary) => {
        try {
          if (binary) throw new Error('Binary control message');
          const text = data.toString();
          if (text === 'ping') {
            ws.send('pong');
            return;
          }
          if (text === 'pong') {
            if (this.pingAt) {
              this.rtt = Date.now() - this.pingAt;
              this.pingAt = 0;
            }
            return;
          }
          const v: unknown = JSON.parse(text);
          if (!v || typeof v !== 'object' || !('type' in v))
            throw new Error('Invalid relay message');
          const message = v as Record<string, unknown>;
          if (message.type === 'challenge') {
            if (challenged || ready || typeof message.nonce !== 'string')
              throw new Error('Unexpected challenge');
            challenged = true;
            ws.send(
              JSON.stringify({
                type: 'sign-in',
                publicKey: Buffer.from(this.options.identity.publicKey).toString('base64url'),
                signature: signRelayChallenge(
                  this.options.identity.privateKey,
                  this.options.origin,
                  id,
                  message.nonce
                ),
                token: this.options.accessKey,
              })
            );
          } else if (message.type === 'ready') {
            if (!challenged || ready) throw new Error('Unexpected ready');
            ready = true;
            clearTimeout(timeout);
            this.retry = 0;
            this.options.onState?.('ready');
            this.heartbeat = setInterval(() => {
              if (this.pingAt && Date.now() - this.pingAt > 30000) {
                ws.terminate();
                return;
              }
              if (!this.pingAt && ws.readyState === 1) {
                this.pingAt = Date.now();
                ws.send('ping');
              }
            }, 15000);
            this.heartbeat.unref();
            resolve();
          } else if (message.type === 'incoming') {
            if (!ready || typeof message.token !== 'string') throw new Error('Unexpected incoming');
            base64url(message.token, 32);
            void this.accept(id, message.token).catch(() => this.options.onState?.('accept-error'));
          } else if (message.type === 'replaced') {
            fatal = true;
            this.options.onState?.('replaced');
            ws.close();
          } else if (message.type === 'drain') {
            this.options.onState?.('drain');
            ws.close();
          }
          // Unknown protocol1 additions intentionally ignored.
        } catch {
          fatal = true;
          ws.close(4400);
        }
      });
      ws.once('close', (code) => {
        clearTimeout(timeout);
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.heartbeat = undefined;
        this.pingAt = 0;
        if (!ready) reject(new Error(`Relay sign-in closed (${code})`));
        this.options.onState?.('closed');
        if (code === 4401 || code === 4409 || code === 4403) fatal = true;
        if (!fatal && !this.stopped) this.scheduleReconnect();
      });
    });
  }
  private async accept(id: string, token: string): Promise<void> {
    const ws = await connectWebSocket(
      websocketUrl(this.options.origin, `/v1/hosts/${id}/accept/${token}`),
      this.options.pin
    );
    if (this.stopped) {
      ws.close();
      return;
    }
    const pipe = new WebSocketTransport(ws);
    this.pipes.add(pipe);
    pipe.onClose(() => this.pipes.delete(pipe));
    try {
      this.options.onConnection(pipe);
    } catch {
      pipe.close();
    }
  }
  private scheduleReconnect(): void {
    if (this.reconnect || this.stopped) return;
    const delay =
      Math.min(30000, 500 * 2 ** Math.min(6, this.retry++)) + Math.floor(Math.random() * 250);
    this.reconnect = setTimeout(() => {
      this.reconnect = undefined;
      void this.open().catch(() => {});
    }, delay);
    this.reconnect.unref();
  }
  close(): void {
    this.stopped = true;
    if (this.reconnect) clearTimeout(this.reconnect);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.control?.close();
    for (const pipe of this.pipes) pipe.close();
    this.pipes.clear();
  }
}
