import { createHash } from 'node:crypto';
import { base64url, hasControls, parseAddress, validateHostId, validateOrigin } from './validation';

export interface PairingData {
  version: 1 | 2 | 3;
  expiresAt: number;
  id: Uint8Array;
  hostKey: Uint8Array;
  psk: Uint8Array;
  name: string;
  addresses: string[];
  relay?: { origin: string; hostId: string; pin?: string };
}
const PREFIX = 'codekiln://pair#';
function check(data: PairingData): void {
  if (
    ![1, 2, 3].includes(data.version) ||
    !Number.isSafeInteger(data.expiresAt) ||
    data.expiresAt <= 0 ||
    data.id.length !== 16 ||
    data.hostKey.length !== 32 ||
    data.psk.length !== 32 ||
    !data.name.length ||
    Buffer.byteLength(data.name) > 256 ||
    hasControls(data.name) ||
    data.addresses.length > 255
  )
    throw new Error('Invalid pairing data');
  for (const a of data.addresses) parseAddress(a);
  if (data.version === 1) {
    if (data.relay || data.addresses.length === 0) throw new Error('Invalid v1');
  } else {
    if (!data.relay) throw new Error('Missing relay');
    validateOrigin(data.relay.origin);
    validateHostId(data.relay.hostId);
    if (data.version === 3) base64url(data.relay.pin ?? '', 32);
    else if (data.relay.pin !== undefined) throw new Error('Pin requires v3');
  }
}
export function encodePairingCode(data: PairingData): string {
  check(data);
  const head = Buffer.alloc(9);
  head[0] = data.version;
  head.writeBigUInt64BE(BigInt(data.expiresAt), 1);
  const string = (s: string): Buffer => {
    const b = Buffer.from(s);
    if (b.length > 65535) throw new Error('String too long');
    const l = Buffer.alloc(2);
    l.writeUInt16BE(b.length);
    return Buffer.concat([l, b]);
  };
  const parts = [
    head,
    Buffer.from(data.id),
    Buffer.from(data.hostKey),
    Buffer.from(data.psk),
    string(data.name),
    Buffer.from([data.addresses.length]),
    ...data.addresses.map(string),
  ];
  if (data.version >= 2 && data.relay)
    parts.push(string(data.relay.origin), string(data.relay.hostId));
  if (data.version === 3) parts.push(base64url(data.relay?.pin ?? '', 32));
  return PREFIX + Buffer.concat(parts).toString('base64url');
}
export function decodePairingCode(code: string, now = Date.now()): PairingData {
  if (!code.startsWith(PREFIX) || code.length > 100000) throw new Error('Invalid pairing URI');
  const b = base64url(code.slice(PREFIX.length));
  let offset = 0;
  const take = (n: number): Buffer => {
    if (offset + n > b.length) throw new Error('Truncated pairing');
    const v = b.subarray(offset, offset + n);
    offset += n;
    return v;
  };
  const text = (): string =>
    new TextDecoder('utf-8', { fatal: true }).decode(take(take(2).readUInt16BE()));
  const version = take(1)[0] as PairingData['version'];
  const expiresAt = Number(take(8).readBigUInt64BE());
  const id = take(16);
  const hostKey = take(32);
  const psk = take(32);
  const name = text();
  const count = take(1)[0];
  const addresses = Array.from({ length: count }, text);
  const data: PairingData = {
    version,
    expiresAt,
    id: new Uint8Array(id),
    hostKey: new Uint8Array(hostKey),
    psk: new Uint8Array(psk),
    name,
    addresses,
  };
  if (version >= 2) data.relay = { origin: text(), hostId: text() };
  if (version === 3 && data.relay) data.relay.pin = take(32).toString('base64url');
  if (offset !== b.length) throw new Error('Trailing pairing bytes');
  check(data);
  if (expiresAt <= now || expiresAt - now > 360000)
    throw new Error('Pairing expired or exceeds TTL');
  return data;
}
export function verificationCode(hash: Uint8Array): string {
  return (createHash('sha256').update(hash).digest().readUInt32BE() % 1000000)
    .toString()
    .padStart(6, '0');
}
export class PairingWindow {
  private attempts = 0;
  private used = false;
  constructor(
    readonly data: PairingData,
    private now: () => number = Date.now
  ) {
    check(data);
    if (data.expiresAt - now() > 300000) throw new Error('TTL too long');
  }
  valid(now = this.now()): boolean {
    return !this.used && this.attempts < 5 && now < this.data.expiresAt;
  }
  fail(): void {
    this.attempts++;
  }
  consume(): void {
    if (!this.valid()) throw new Error('Pairing invalid');
    this.used = true;
  }
}
