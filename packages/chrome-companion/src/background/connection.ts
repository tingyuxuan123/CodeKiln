import { createChannel, hello, orderedChannel, parseHello } from '@shared/chromeCompanion/channel';
import {
  type CompanionClientMessage,
  type CompanionClientMethod,
  type CompanionHostMessage,
  isRecord,
  isSession,
  isSnapshot,
  parseCompanionHostMessage,
  parseModelRef,
} from '@shared/chromeCompanion/protocol';

type Auth = Extract<CompanionHostMessage, { type: 'auth_result'; ok: true }>;
type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
type Callbacks = { message: (frame: CompanionHostMessage) => void; closed: () => void };

function validReply(
  method: CompanionClientMethod,
  value: unknown,
  params: Record<string, unknown>
) {
  if (!isRecord(value)) return false;
  switch (method) {
    case 'session.list':
      return Array.isArray(value.sessions) && value.sessions.every(isSession);
    case 'session.snapshot':
      return isSnapshot(value) && value.sessionId === params.sessionId;
    case 'session.create':
      return isSession(value);
    case 'session.prompt':
      return value.accepted === true && value.sessionId === params.sessionId;
    case 'session.close':
      return value.closed === true;
    case 'session.abort':
      return value.aborted === true;
    case 'session.setModel':
      return (
        !!parseModelRef(value) &&
        value.modelId === params.modelId &&
        value.providerId === params.providerId
      );
    case 'ask.respond':
    case 'approval.respond':
      return value.ok === true;
  }
}

// Pending requests and late replies belong to one socket, never to the next probe.
export class HostConnection {
  private readonly pending = new Map<string, Pending>();
  private channel?: ReturnType<typeof orderedChannel>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private closed = false;
  private lastSeen = Date.now();
  private constructor(private ws: WebSocket) {}

  static probe(
    port: number,
    token: string,
    assistantName: string,
    signal: AbortSignal,
    callbacks: Callbacks
  ) {
    return new Promise<{ connection: HostConnection; auth: Auth } | null>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      ws.binaryType = 'arraybuffer';
      const connection = new HostConnection(ws);
      const client = hello();
      let waiting = true,
        authenticated = false;
      function stop() {
        if (connection.closed) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        connection.dispose();
        if (authenticated) callbacks.closed();
        else resolve(null);
      }
      const timer = setTimeout(stop, 4000);
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) return stop();
      ws.onopen = () => ws.send(JSON.stringify(client));
      ws.onclose = stop;
      ws.onerror = stop;
      ws.onmessage = async ({ data }) => {
        if (connection.closed) return;
        try {
          if (!waiting) {
            if (!(data instanceof ArrayBuffer) || !connection.channel) return stop();
            connection.channel.read(data);
            return;
          }
          waiting = false;
          if (typeof data !== 'string' || data.length > 512) return stop();
          const server = parseHello(JSON.parse(data));
          if (!server) return stop();
          const keys = await createChannel(
            'extension',
            token,
            `chrome-extension://${chrome.runtime.id}`,
            client,
            server
          );
          if (connection.closed) return;
          connection.channel = orderedChannel(
            keys,
            (frame) => ws.send(frame),
            (raw) => {
              const msg = parseCompanionHostMessage(raw);
              if (!msg) return stop();
              connection.lastSeen = Date.now();
              if (!authenticated) {
                if (msg.type !== 'auth_result' || !msg.ok) return stop();
                clearTimeout(timer);
                authenticated = true;
                connection.heartbeat = setInterval(() => {
                  if (Date.now() - connection.lastSeen > 55000) return stop();
                  connection.send({ type: 'ping' });
                }, 20000);
                resolve({ connection, auth: msg });
                return;
              }
              if (msg.type === 'res') {
                const entry = connection.pending.get(msg.id);
                if (!entry) return;
                connection.pending.delete(msg.id);
                clearTimeout(entry.timer);
                if (msg.ok) entry.resolve(msg.result);
                else entry.reject(new Error(msg.error));
              } else callbacks.message(msg);
            },
            stop
          );
          connection.send({ type: 'auth', assistantName });
        } catch {
          stop();
        }
      };
    });
  }

  send(frame: CompanionClientMessage) {
    if (!this.closed) this.channel?.write(frame);
  }
  request(method: CompanionClientMethod, params: Record<string, unknown> = {}) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN)
      return Promise.reject(new Error('连接已断开。'));
    const id = crypto.randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('请求超时，结果未知，未自动重试。'));
        this.ws.close();
      }, 35000);
      this.pending.set(id, {
        timer,
        reject,
        resolve: (value) => {
          if (validReply(method, value, params)) resolve(value);
          else reject(new Error('无效的主机响应。'));
        },
      });
      this.send({ type: 'req', id, method, params });
    });
  }
  private dispose() {
    this.closed = true;
    clearInterval(this.heartbeat);
    this.channel?.close();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('连接已断开。'));
    }
    this.pending.clear();
    this.ws.close();
  }
}
