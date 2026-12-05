import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import { relayHostId } from './relay';
import { base64url, validateHostId } from './validation';

interface Host {
  socket: WebSocket;
  slots: number;
}
interface Waiting {
  device: WebSocket;
  host: Host;
  id: string;
  timer: ReturnType<typeof setTimeout>;
}
/** Real protocol1 loopback relay for tests; deliberately no persistence or decryption. */
export class FakeRelay {
  readonly accessKey: string;
  private server: Server;
  private ws: WebSocketServer;
  private origin = '';
  private hosts = new Map<string, Host>();
  private waiting = new Map<string, Waiting>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  constructor(options: { accessKey?: string } = {}) {
    this.accessKey = options.accessKey ?? `krk_${randomBytes(32).toString('base64url')}`;
    this.server = createServer((req, res) => {
      if (req.url === '/v1') {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            relay: 'kettu',
            protocol: 1,
            regions: [],
            features: ['access-key', 'drain'],
            version: 'fake',
          })
        );
      } else if (req.url === '/v1/ping') {
        res.writeHead(204);
        res.end();
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    this.ws = new WebSocketServer({
      server: this.server,
      perMessageDeflate: false,
      maxPayload: 65536,
    });
    this.ws.on('connection', (socket, request) => {
      socket.on('error', () => {});
      const path = request.url ?? '';
      const m = /^\/v1\/hosts\/([a-z2-7]{26})(?:\/(connect|accept)(?:\/([A-Za-z0-9_-]+))?)?$/.exec(
        path
      );
      if (!m) {
        socket.close(4400, 'malformed');
        return;
      }
      try {
        validateHostId(m[1]);
        if (!m[2]) this.control(socket, m[1]);
        else if (m[2] === 'connect' && !m[3]) this.device(socket, m[1]);
        else if (m[2] === 'accept' && m[3]) this.accept(socket, m[1], m[3]);
        else socket.close(4400, 'malformed');
      } catch {
        socket.close(4400, 'malformed');
      }
    });
  }
  start(port = 0): Promise<string> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        const a = this.server.address();
        if (!a || typeof a === 'string') {
          reject(new Error('No relay address'));
          return;
        }
        this.origin = `http://127.0.0.1:${a.port}`;
        resolve(this.origin);
      });
    });
  }
  private timer(fn: () => void, ms = 10000): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    t.unref();
    this.timers.add(t);
    return t;
  }
  private clear(t: ReturnType<typeof setTimeout>): void {
    clearTimeout(t);
    this.timers.delete(t);
  }
  private read(data: RawData, binary: boolean, ws: WebSocket): Record<string, unknown> | undefined {
    if (!binary && data.toString() === 'ping') {
      ws.send('pong');
      return undefined;
    }
    if (binary) throw new Error('Binary control');
    const value: unknown = JSON.parse(data.toString());
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Invalid control');
    return value as Record<string, unknown>;
  }
  private control(ws: WebSocket, id: string): void {
    const nonce = randomBytes(32).toString('base64url');
    let host: Host | undefined;
    const timeout = this.timer(() => ws.close(4408, 'timeout'));
    ws.send(JSON.stringify({ type: 'challenge', nonce }));
    ws.on('message', (data, binary) => {
      try {
        const v = this.read(data, binary, ws);
        if (!v) return;
        if (host) {
          if (v.type === 'token') {
            if (typeof v.token !== 'string' || !this.validToken(v.token))
              ws.close(4401, 'unauthorized');
          } else if (v.type !== 'profile') ws.close(4400, 'malformed');
          return;
        }
        if (
          v.type !== 'sign-in' ||
          typeof v.publicKey !== 'string' ||
          typeof v.signature !== 'string' ||
          typeof v.token !== 'string'
        )
          throw new Error('Invalid sign-in');
        const pub = base64url(v.publicKey, 32);
        const sig = base64url(v.signature, 64);
        const key = createPublicKey({
          key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]),
          format: 'der',
          type: 'spki',
        });
        if (
          relayHostId(pub) !== id ||
          !verify(null, Buffer.from(`kettu-relay/1\n${this.origin}\n${id}\n${nonce}`), key, sig) ||
          !this.validToken(v.token)
        ) {
          ws.close(4401, 'unauthorized');
          return;
        }
        this.clear(timeout);
        const old = this.hosts.get(id);
        if (old) {
          old.socket.send(JSON.stringify({ type: 'replaced' }));
          old.socket.close(4409, 'replaced');
        }
        host = { socket: ws, slots: 0 };
        this.hosts.set(id, host);
        ws.send(JSON.stringify({ type: 'ready' }));
      } catch {
        ws.close(4400, 'malformed');
      }
    });
    ws.on('close', () => {
      this.clear(timeout);
      if (this.hosts.get(id)?.socket === ws) this.hosts.delete(id);
      for (const [token, w] of this.waiting)
        if (w.host.socket === ws) {
          this.clear(w.timer);
          w.device.close(4404, 'offline');
          this.waiting.delete(token);
        }
    });
  }
  private validToken(token: string): boolean {
    const a = createHash('sha256').update(token).digest();
    const b = createHash('sha256').update(this.accessKey).digest();
    return timingSafeEqual(a, b);
  }
  private device(ws: WebSocket, id: string): void {
    let waitingToken: string | undefined;
    let connected = false;
    const timeout = this.timer(() => ws.close(4408, 'timeout'));
    const listener = (data: RawData, binary: boolean): void => {
      try {
        const v = this.read(data, binary, ws);
        if (!v) return;
        if (
          connected ||
          v.type !== 'connect' ||
          (v.token !== undefined && typeof v.token !== 'string') ||
          (v.features !== undefined &&
            (!Array.isArray(v.features) || v.features.some((x) => typeof x !== 'string')))
        )
          throw new Error('Invalid connect');
        connected = true;
        this.clear(timeout);
        const host = this.hosts.get(id);
        if (!host) {
          ws.close(4404, 'offline');
          return;
        }
        if (host.slots >= 16) {
          ws.close(4429, 'too_many');
          return;
        }
        host.slots++;
        ws.once('close', () => host.slots--);
        waitingToken = randomBytes(32).toString('base64url');
        const token = waitingToken;
        this.waiting.set(token, {
          device: ws,
          host,
          id,
          timer: this.timer(() => {
            this.waiting.delete(token);
            ws.close(4404, 'offline');
          }),
        });
        host.socket.send(JSON.stringify({ type: 'incoming', token }));
      } catch {
        ws.close(4400, 'malformed');
      }
    };
    ws.on('message', listener);
    (ws as WebSocket & { waitingListener?: typeof listener }).waitingListener = listener;
    ws.on('close', () => {
      this.clear(timeout);
      if (waitingToken) {
        const w = this.waiting.get(waitingToken);
        if (w) this.clear(w.timer);
        this.waiting.delete(waitingToken);
      }
    });
  }
  private accept(ws: WebSocket, id: string, token: string): void {
    const waiting = this.waiting.get(token);
    if (!waiting || waiting.id !== id || waiting.device.readyState !== WebSocket.OPEN) {
      ws.close(4404, 'offline');
      return;
    }
    this.waiting.delete(token);
    this.clear(waiting.timer);
    const device = waiting.device;
    const listener = (
      device as WebSocket & { waitingListener?: (data: RawData, binary: boolean) => void }
    ).waitingListener;
    if (listener) device.removeListener('message', listener);
    device.send(JSON.stringify({ type: 'joined' }));
    const first = this.timer(() => {
      ws.close(4408, 'timeout');
      device.close(4408, 'timeout');
    });
    const forward =
      (source: WebSocket, target: WebSocket, hostSide: boolean) =>
      (data: RawData, binary: boolean): void => {
        if (!binary) {
          if (data.toString() === 'ping') source.send('pong');
          else {
            source.close(4400, 'malformed');
            target.close(4400, 'malformed');
          }
          return;
        }
        if (hostSide) this.clear(first);
        if (target.readyState === WebSocket.OPEN) {
          if (target.bufferedAmount > 32 * 1024 * 1024) {
            source.close(4429, 'too_many');
            target.close(4429, 'too_many');
          } else target.send(data, { binary: true });
        }
      };
    ws.on('message', forward(ws, device, true));
    device.on('message', forward(device, ws, false));
    ws.on('close', (code) => {
      this.clear(first);
      device.close(code >= 4000 ? code : 1000);
    });
    device.on('close', (code) => {
      this.clear(first);
      ws.close(code >= 4000 ? code : 1000);
    });
  }
  close(): Promise<void> {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const client of this.ws.clients) client.terminate();
    this.ws.close();
    return new Promise((resolve) => {
      if (!this.server.listening) resolve();
      else this.server.close(() => resolve());
    });
  }
}
