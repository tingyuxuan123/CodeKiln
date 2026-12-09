import { randomUUID } from 'node:crypto';
import { Channel } from '../../../packages/remote/src/channel';
import { connectDirect } from '../../../packages/remote/src/direct';
import {
  generateKeyPair,
  keyPairFromPrivate,
  NoiseHandshake,
  type NoiseKeyPair,
} from '../../../packages/remote/src/noise';
import {
  decodePairingCode,
  type PairingData,
  verificationCode,
} from '../../../packages/remote/src/pairing';
import { type Json, parseMessage } from '../../../packages/remote/src/protocol';
import { base64url, parseAddress } from '../../../packages/remote/src/validation';
import { record } from './values';

const HELLO_TIMEOUT = 10_000;
const REQUEST_TIMEOUT = 70_000;

export interface HostEndpoint {
  port: number;
  hostKey: string;
  deviceKey: string;
}

type Method =
  | 'catalog.get'
  | 'subagents.models'
  | 'sessions.create'
  | 'sessions.prompt'
  | 'sessions.open'
  | 'sessions.close'
  | 'sessions.abort';

export type HostRequest = (method: Method, params: Record<string, Json>) => Promise<unknown>;

export interface HostClient {
  request: HostRequest;
  readonly closed: boolean;
  close(): void;
}

export class RemoteRpcError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function receiveOnce<Input, Result>(
  listen: (callback: (input: Input) => void) => () => void,
  watchClose: (callback: () => void) => () => void,
  timeout: number,
  match: (input: Input) => Result | undefined,
  send?: () => void
): Promise<Result> {
  return new Promise((resolve, reject) => {
    let offData = () => {};
    let offClose = () => {};
    const cleanup = () => {
      clearTimeout(timer);
      offData();
      offClose();
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error('等待 CodeKiln 响应超时。')), timeout);
    offData = listen((input) => {
      try {
        const result = match(input);
        if (result !== undefined) {
          cleanup();
          resolve(result);
        }
      } catch (error) {
        fail(error);
      }
    });
    offClose = watchClose(() => fail(new Error('CodeKiln 已断开连接。')));
    try {
      send?.();
    } catch (error) {
      fail(error);
    }
  });
}

async function openChannel(
  port: number,
  hostKey: Uint8Array,
  key: NoiseKeyPair,
  pairing?: PairingData
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效的直连端口。');
  // The invite contributes the port and pinned key, never a destination address.
  const transport = await connectDirect(`127.0.0.1:${port}`);
  try {
    const noise = new NoiseHandshake({
      role: 'initiator',
      staticKey: key,
      remoteStatic: hostKey,
      ...(pairing ? { psk: pairing.psk } : {}),
    });
    const packet = Buffer.concat([
      Buffer.from([pairing ? 2 : 1]),
      ...(pairing ? [pairing.id] : []),
      noise.writeMessage(
        Buffer.from(JSON.stringify({ name: 'CodeKiln MCP', model: '本机适配器' }))
      ),
    ]);
    const response = await receiveOnce<Uint8Array, Uint8Array>(
      (listen) => transport.onMessage(listen),
      (listen) => transport.onClose(listen),
      HELLO_TIMEOUT,
      (value) => value,
      () => transport.send(packet)
    );
    noise.readMessage(response);
    return {
      channel: new Channel({ transport, ...noise.split() }),
      code: verificationCode(noise.handshakeHash),
    };
  } catch (error) {
    transport.close();
    throw error;
  }
}

export async function pairLocal(
  invite: string,
  showVerification: (code: string) => void
): Promise<HostEndpoint> {
  const pairing = decodePairingCode(invite.trim());
  const address = pairing.addresses[0];
  if (!address) throw new Error('邀请码没有直连端口，请先在本机 CodeKiln 启用直连。');
  const { port } = parseAddress(address);
  const key = generateKeyPair();
  const { channel, code } = await openChannel(port, pairing.hostKey, key, pairing);
  const hostKey = Buffer.from(pairing.hostKey).toString('base64url');
  try {
    let verified = false;
    await receiveOnce(
      (listen) => channel.onJson(listen),
      (listen) => channel.onClose(listen),
      Math.max(1, pairing.expiresAt - Date.now()),
      (value) => {
        const message = parseMessage(value);
        if (message.type !== 'evt') return;
        const data = record(message.data);
        if (message.event === 'pair.pending') {
          if (verified || data?.code !== code) throw new Error('配对核验码不匹配。');
          verified = true;
          showVerification(code);
        }
        if (message.event === 'pair.result') {
          if (!verified || data?.ok !== true || data.hostKey !== hostKey)
            throw new Error('配对未获确认，请检查 CodeKiln。');
          return true;
        }
      }
    );
    return { port, hostKey, deviceKey: Buffer.from(key.privateKey).toString('base64url') };
  } finally {
    channel.close();
  }
}

export async function connectHost(endpoint: HostEndpoint): Promise<HostClient> {
  const { channel } = await openChannel(
    endpoint.port,
    base64url(endpoint.hostKey, 32),
    keyPairFromPrivate(base64url(endpoint.deviceKey, 32))
  );
  try {
    await receiveOnce(
      (listen) => channel.onJson(listen),
      (listen) => channel.onClose(listen),
      HELLO_TIMEOUT,
      (value) => {
        const message = parseMessage(value);
        if (message.type === 'welcome') {
          if (message.version !== 1 || !message.features.includes('rpc'))
            throw new Error('CodeKiln 远程协议不兼容。');
          return true;
        }
      },
      () => channel.sendJson({ type: 'hello', minVersion: 1, maxVersion: 1, features: ['rpc'] })
    );
  } catch (error) {
    channel.close();
    throw error;
  }

  let closed = false;
  let sequence = 0;
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  channel.onClose(() => {
    closed = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('CodeKiln 连接已关闭，未收到请求回执。'));
    }
    pending.clear();
  });
  channel.onJson((value) => {
    try {
      const message = parseMessage(value);
      if (message.type === 'closing' || message.type === 'resync') {
        channel.close();
        return;
      }
      if (message.type === 'evt' && message.event === 'connection.ping') {
        const at = record(message.data)?.at;
        if (typeof at === 'number')
          channel.sendJson({ type: 'evt', event: 'connection.pong', data: { at } }, 'high');
      }
      if (message.type !== 'res' && message.type !== 'evt') return;
      if (message.seq !== undefined) {
        if (message.seq !== sequence + 1) throw new Error('CodeKiln 消息序号不连续。');
        sequence = message.seq;
        channel.sendJson({ type: 'ack', seq: sequence }, 'high');
      }
      if (message.type !== 'res') return;
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.ok) entry.resolve(message.result);
      else entry.reject(new RemoteRpcError(message.error.code));
    } catch {
      channel.close();
    }
  });

  const request: HostRequest = (method, params) =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(new RemoteRpcError('NOT_CONNECTED'));
        return;
      }
      const id = randomUUID();
      // Never retry a write when the Host might already have received it.
      const timer = setTimeout(() => channel.close(), REQUEST_TIMEOUT);
      pending.set(id, { resolve, reject, timer });
      try {
        channel.sendJson({ type: 'req', id, method, params });
      } catch {
        pending.delete(id);
        clearTimeout(timer);
        channel.close();
        reject(new RemoteRpcError('NOT_CONNECTED'));
      }
    });
  return {
    request,
    get closed() {
      return closed;
    },
    close: () => channel.close(),
  };
}

export function createHostRequester(connect: () => Promise<HostClient>) {
  let connecting: Promise<HostClient> | undefined;
  const acquire = async (): Promise<HostClient> => {
    for (let attemptIndex = 0; attemptIndex < 2; attemptIndex++) {
      connecting ??= connect();
      const attempt = connecting;
      const client = await attempt.catch(() => {
        if (connecting === attempt) connecting = undefined;
        throw new RemoteRpcError('NOT_CONNECTED');
      });
      if (!client.closed) return client;
      if (connecting === attempt) connecting = undefined;
    }
    throw new RemoteRpcError('NOT_CONNECTED');
  };
  return {
    request: (async (method, params) => {
      const client = await acquire();
      return client.request(method, params);
    }) as HostRequest,
    close() {
      const current = connecting;
      connecting = undefined;
      void current?.then(
        (client) => client.close(),
        () => {}
      );
    },
  };
}
