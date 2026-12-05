import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  timingSafeEqual,
  X509Certificate,
} from 'node:crypto';
import { Agent as HttpsAgent } from 'node:https';
import { isIP } from 'node:net';
import { type TLSSocket, connect as tlsConnect } from 'node:tls';
import WebSocket from 'ws';
import type { NoiseKeyPair } from './noise';
import { base64url, validateHostId, validateOrigin } from './validation';
import { bufferWebSocket } from './wsMailbox';

export interface RelayLink {
  origin: string;
  accessKey: string;
  pin?: string;
}
export function parseRelayLink(link: string): RelayLink {
  const split = link.indexOf('#');
  if (split < 0) throw new Error('Missing access key');
  const origin = validateOrigin(link.slice(0, split));
  const params = new URLSearchParams(link.slice(split + 1));
  if (params.getAll('key').length !== 1 || params.getAll('pin').length > 1)
    throw new Error('Duplicate key/pin');
  const accessKey = params.get('key') ?? '';
  if (!accessKey.startsWith('krk_')) throw new Error('Invalid access key');
  base64url(accessKey.slice(4), 32);
  const pin = params.get('pin');
  if (pin !== null) base64url(pin, 32);
  return { origin, accessKey, ...(pin === null ? {} : { pin }) };
}
export function relayPrivateKey(raw: Uint8Array) {
  if (raw.length !== 32) throw new Error('Ed25519 seed must be32 bytes');
  return createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw]),
    format: 'der',
    type: 'pkcs8',
  });
}
export function generateRelayKeyPair(): NoiseKeyPair {
  const privateKey = randomBytes(32);
  return {
    privateKey,
    publicKey: createPublicKey(relayPrivateKey(privateKey))
      .export({ format: 'der', type: 'spki' })
      .subarray(-32),
  };
}
export function relayHostId(publicKey: Uint8Array): string {
  if (publicKey.length !== 32) throw new Error('Invalid public key');
  const bytes = createHash('sha256').update(publicKey).digest().subarray(0, 16);
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let result = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}
export function signRelayChallenge(
  privateKey: Uint8Array,
  origin: string,
  hostId: string,
  nonce: string
): string {
  validateOrigin(origin);
  validateHostId(hostId);
  base64url(nonce, 32);
  return sign(
    null,
    Buffer.from(`kettu-relay/1\n${origin}\n${hostId}\n${nonce}`),
    relayPrivateKey(privateKey)
  ).toString('base64url');
}
export function websocketUrl(origin: string, path: string): string {
  validateOrigin(origin);
  return origin.replace(/^http/, 'ws') + path;
}
function verifyPinnedSocket(socket: TLSSocket, expected: Buffer): Error | undefined {
  try {
    const cert = socket.getPeerCertificate(true);
    if (!cert.raw) return new Error('Missing peer certificate');
    const spki = new X509Certificate(cert.raw).publicKey.export({
      format: 'der',
      type: 'spki',
    });
    const actual = createHash('sha256').update(spki).digest();
    if (!timingSafeEqual(actual, expected)) return new Error('SPKI pin mismatch');
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error('TLS validation failed');
  }
}
function pinnedAgent(expected: Buffer): HttpsAgent {
  class PinnedHttpsAgent extends HttpsAgent {
    override createConnection(
      options: Parameters<HttpsAgent['createConnection']>[0],
      callback?: Parameters<HttpsAgent['createConnection']>[1]
    ): ReturnType<HttpsAgent['createConnection']> {
      const opts = options as Record<string, unknown>;
      const host = String(opts.host ?? opts.hostname ?? '').replace(/^\[|\]$/g, '');
      const port = Number(opts.port ?? 443);
      const rawServername =
        typeof opts.servername === 'string' ? opts.servername.replace(/^\[|\]$/g, '') : '';
      const socket = tlsConnect({
        host,
        port,
        ...(rawServername && isIP(rawServername) === 0 ? { servername: rawServername } : {}),
        rejectUnauthorized: false,
      });
      let settled = false;
      const done = (err: Error | null): void => {
        if (settled) return;
        settled = true;
        socket.removeListener('secureConnect', onSecure);
        socket.removeListener('error', onError);
        if (err) {
          if (callback) {
            socket.on('error', () => {});
            socket.destroy();
            callback(err, socket);
          } else {
            socket.destroy(err);
          }
        } else {
          callback?.(null, socket);
        }
      };
      const onError = (err: Error) => done(err);
      const onSecure = () => {
        const mismatch = verifyPinnedSocket(socket, expected);
        done(mismatch ?? null);
      };
      socket.once('error', onError);
      socket.once('secureConnect', onSecure);
      return callback ? undefined : socket;
    }
  }
  return new PinnedHttpsAgent({ keepAlive: false });
}
export function connectWebSocket(url: string, pin?: string): Promise<WebSocket> {
  const expected = pin === undefined ? undefined : base64url(pin, 32);
  if (expected && !url.startsWith('wss:')) return Promise.reject(new Error('Pin requires TLS'));
  return new Promise((resolve, reject) => {
    const agent = expected ? pinnedAgent(expected) : undefined;
    const ws = new WebSocket(url, {
      perMessageDeflate: false,
      maxPayload: 65536,
      handshakeTimeout: 10000,
      ...(agent ? { agent } : { rejectUnauthorized: true }),
    });
    bufferWebSocket(ws);
    const fail = (error: Error) => {
      agent?.destroy();
      ws.terminate();
      reject(error);
    };
    ws.once('error', fail);
    ws.once('open', () => {
      try {
        if (expected) {
          const socket = (ws as WebSocket & { _socket: TLSSocket })._socket;
          const mismatch = verifyPinnedSocket(socket, expected);
          if (mismatch) throw mismatch;
        }
        ws.removeListener('error', fail);
        ws.on('error', () => {});
        ws.once('close', () => agent?.destroy());
        resolve(ws);
      } catch (error) {
        fail(error instanceof Error ? error : new Error('TLS validation failed'));
      }
    });
  });
}
