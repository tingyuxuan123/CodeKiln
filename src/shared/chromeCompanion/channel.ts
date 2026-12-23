import {
  CHROME_COMPANION_PROTOCOL,
  isAllowedCompanionOrigin,
  isRecord,
  normalizeCompanionToken,
} from './protocol';

const utf8 = new TextEncoder();
export const FRAME_LIMIT = 24 * 1024 * 1024;

export function hello(): { protocol: number; nonce: string } {
  return { protocol: CHROME_COMPANION_PROTOCOL, nonce: crypto.randomUUID() };
}

export function parseHello(value: unknown): ReturnType<typeof hello> | null {
  if (
    !isRecord(value) ||
    value.protocol !== CHROME_COMPANION_PROTOCOL ||
    typeof value.nonce !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.nonce)
  )
    return null;
  return { protocol: value.protocol, nonce: value.nonce };
}

// Only random challenges cross the loopback in clear text. The first sealed frame in
// each direction proves possession of the pairing secret; no bearer-token fallback.
export async function createChannel(
  role: 'extension' | 'host',
  token: string,
  origin: string,
  client: ReturnType<typeof hello>,
  server: ReturnType<typeof hello>
) {
  const secret = normalizeCompanionToken(token);
  if (
    !secret ||
    !isAllowedCompanionOrigin(origin) ||
    !parseHello(client) ||
    !parseHello(server) ||
    client.nonce === server.nonce
  )
    throw new Error('Invalid pairing context');
  const material = await crypto.subtle.importKey('raw', utf8.encode(secret), 'HKDF', false, [
    'deriveKey',
  ]);
  const salt = utf8.encode(JSON.stringify([client.protocol, origin, client.nonce, server.nonce]));
  const key = (direction: string) =>
    crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode(`CodeKiln companion ${direction}`) },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  const [tx, rx] = await Promise.all([key(role), key(role === 'host' ? 'extension' : 'host')]);
  let sent = 0,
    received = 0;
  function iv(counter: number) {
    if (!Number.isSafeInteger(counter)) throw new Error('Connection expired');
    const bytes = new Uint8Array(12);
    new DataView(bytes.buffer).setBigUint64(4, BigInt(counter));
    return bytes;
  }
  return {
    async seal(value: unknown) {
      const body = utf8.encode(JSON.stringify(value));
      if (body.length > FRAME_LIMIT - 16) throw new Error('Frame too large');
      return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv(sent++) }, tx, body);
    },
    async open(frame: ArrayBuffer): Promise<unknown> {
      if (!(frame instanceof ArrayBuffer) || frame.byteLength > FRAME_LIMIT)
        throw new Error('Invalid frame');
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv(received++) }, rx, frame);
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
    },
  };
}

export type Channel = Awaited<ReturnType<typeof createChannel>>;

/** Preserve WebSocket ordering across asynchronous WebCrypto; a failed frame is terminal. */
export function orderedChannel(
  channel: Channel,
  send: (frame: ArrayBuffer) => void,
  receive: (value: unknown) => void,
  fail: () => void
) {
  let out = Promise.resolve(),
    input = Promise.resolve(),
    closed = false;
  const stop = () => {
    if (!closed) {
      closed = true;
      fail();
    }
  };
  return {
    write(value: unknown) {
      out = out
        .then(async () => {
          if (closed) return;
          const frame = await channel.seal(value);
          if (!closed) send(frame);
        })
        .catch(stop);
    },
    read(frame: ArrayBuffer) {
      input = input
        .then(async () => {
          if (closed) return;
          const value = await channel.open(frame);
          if (!closed) receive(value);
        })
        .catch(stop);
    },
    close() {
      closed = true;
    },
  };
}
