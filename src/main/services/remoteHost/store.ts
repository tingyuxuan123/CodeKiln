import { createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import {
  generateKeyPair,
  generateRelayKeyPair,
  keyPairFromPrivate,
  type NoiseKeyPair,
  parseRelayLink,
} from '@enso/remote';
import type { RemoteDevice } from '@shared/types/remote';

export interface SecureRemoteStorage {
  available(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}
interface StoredState {
  name: string;
  noise: { privateKey: string; publicKey: string };
  identity: { privateKey: string; publicKey: string };
  relay?: ReturnType<typeof parseRelayLink>;
  direct: { enabled: boolean; port: number };
  devices: RemoteDevice[];
}
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
function decode(value: unknown): Buffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value))
    throw new Error('Invalid stored key');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== 32 || encode(bytes) !== value) throw new Error('Invalid stored key');
  return bytes;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid remote store');
  return value as Record<string, unknown>;
}
function nameOf(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 128 ||
    [...value].some((char) => char.charCodeAt(0) < 32)
  )
    throw new Error('Name must contain 1–128 printable characters');
  return value.trim();
}
function directOf(value: unknown): StoredState['direct'] {
  const row = record(value);
  if (
    typeof row.enabled !== 'boolean' ||
    !Number.isInteger(row.port) ||
    typeof row.port !== 'number' ||
    row.port < 1 ||
    row.port > 65535
  )
    throw new Error('Direct port must be between 1 and 65535');
  return { enabled: row.enabled, port: row.port };
}
function keysOf(value: unknown, kind: 'noise' | 'identity'): NoiseKeyPair {
  const row = record(value);
  const privateKey = decode(row.privateKey);
  const publicKey = decode(row.publicKey);
  const derived =
    kind === 'noise'
      ? keyPairFromPrivate(privateKey).publicKey
      : createPublicKey(
          createPrivateKey({
            key: Buffer.concat([
              Buffer.from('302e020100300506032b657004220420', 'hex'),
              privateKey,
            ]),
            format: 'der',
            type: 'pkcs8',
          })
        )
          .export({ format: 'der', type: 'spki' })
          .subarray(-32);
  if (!Buffer.from(derived).equals(publicKey)) throw new Error('Stored identity mismatch');
  return { privateKey, publicKey };
}
function deviceOf(value: unknown): RemoteDevice {
  const row = record(value);
  decode(row.id);
  if (row.scope !== 'read' && row.scope !== 'operate') throw new Error('Invalid device scope');
  if (typeof row.pairedAt !== 'number' || !Number.isSafeInteger(row.pairedAt) || row.pairedAt < 0)
    throw new Error('Invalid pairing timestamp');
  return {
    id: String(row.id),
    name: nameOf(row.name),
    model: nameOf(row.model),
    scope: row.scope,
    pairedAt: row.pairedAt,
  };
}

/** Main-only credentials. An unreadable vault never silently rotates a host's identity. */
export class RemoteStore {
  private state: StoredState;
  readonly noiseKey: NoiseKeyPair;
  readonly identity: NoiseKeyPair;
  constructor(
    private readonly options: { file: string; secure: SecureRemoteStorage; name?: string }
  ) {
    if (!options.secure.available())
      throw new Error('Secure storage is unavailable; remote access is disabled');
    if (existsSync(options.file)) {
      const envelope = record(JSON.parse(readFileSync(options.file, 'utf8')));
      if (
        envelope.version !== 1 ||
        typeof envelope.encrypted !== 'string' ||
        envelope.encrypted.length > 4 * 1024 * 1024
      )
        throw new Error('Invalid remote vault');
      const row = record(
        JSON.parse(options.secure.decrypt(Buffer.from(envelope.encrypted, 'base64')))
      );
      this.noiseKey = keysOf(row.noise, 'noise');
      this.identity = keysOf(row.identity, 'identity');
      if (!Array.isArray(row.devices) || row.devices.length > 128)
        throw new Error('Invalid device table');
      const devices = row.devices.map(deviceOf);
      if (new Set(devices.map((d) => d.id)).size !== devices.length)
        throw new Error('Duplicate device identity');
      let relay: StoredState['relay'];
      if (row.relay !== undefined) {
        const r = record(row.relay);
        relay = parseRelayLink(`${r.origin}#key=${r.accessKey}${r.pin ? `&pin=${r.pin}` : ''}`);
      }
      this.state = {
        name: nameOf(row.name),
        noise: record(row.noise) as StoredState['noise'],
        identity: record(row.identity) as StoredState['identity'],
        direct: directOf(row.direct),
        devices,
        ...(relay ? { relay } : {}),
      };
    } else {
      this.noiseKey = generateKeyPair();
      this.identity = generateRelayKeyPair();
      this.state = {
        name: nameOf(options.name ?? hostname()),
        noise: {
          privateKey: encode(this.noiseKey.privateKey),
          publicKey: encode(this.noiseKey.publicKey),
        },
        identity: {
          privateKey: encode(this.identity.privateKey),
          publicKey: encode(this.identity.publicKey),
        },
        direct: { enabled: true, port: 8799 },
        devices: [],
      };
      this.persist(this.state);
    }
  }
  get name(): string {
    return this.state.name;
  }
  get relay(): StoredState['relay'] {
    return this.state.relay ? { ...this.state.relay } : undefined;
  }
  get direct(): StoredState['direct'] {
    return { ...this.state.direct };
  }
  get devices(): RemoteDevice[] {
    return this.state.devices.map((device) => ({ ...device }));
  }
  device(id: string): RemoteDevice | undefined {
    return this.devices.find((device) => device.id === id);
  }
  setName(name: string): void {
    this.commit({ ...this.state, name: nameOf(name) });
  }
  setRelay(link: string): void {
    this.commit({ ...this.state, relay: link.trim() ? parseRelayLink(link.trim()) : undefined });
  }
  setDirect(enabled: boolean, port: number): void {
    this.commit({ ...this.state, direct: directOf({ enabled, port }) });
  }
  pair(publicKey: Uint8Array, name: string, model: string): RemoteDevice {
    const id = encode(publicKey);
    decode(id);
    const existing = this.device(id);
    if (existing) return existing;
    if (this.state.devices.length >= 128) throw new Error('Device limit reached');
    const device = {
      id,
      name: nameOf(name),
      model: nameOf(model),
      scope: 'read' as const,
      pairedAt: Date.now(),
    };
    this.commit({ ...this.state, devices: [...this.state.devices, device] });
    return { ...device };
  }
  updateDevice(id: string, patch: { name?: string; scope?: 'read' | 'operate' }): void {
    const device = this.device(id);
    if (!device) throw new Error('Device not found');
    if (patch.scope !== undefined && patch.scope !== 'read' && patch.scope !== 'operate')
      throw new Error('Invalid scope');
    const updated = {
      ...device,
      ...(patch.name !== undefined ? { name: nameOf(patch.name) } : {}),
      ...(patch.scope ? { scope: patch.scope } : {}),
    };
    this.commit({
      ...this.state,
      devices: this.state.devices.map((row) => (row.id === id ? updated : row)),
    });
  }
  removeDevice(id: string): void {
    this.commit({ ...this.state, devices: this.state.devices.filter((row) => row.id !== id) });
  }
  private commit(next: StoredState): void {
    this.persist(next);
    this.state = next;
  }
  private persist(state: StoredState): void {
    if (!this.options.secure.available()) throw new Error('Secure storage became unavailable');
    mkdirSync(path.dirname(this.options.file), { recursive: true, mode: 0o700 });
    const temp = `${this.options.file}.tmp`;
    try {
      writeFileSync(
        temp,
        JSON.stringify({
          version: 1,
          encrypted: this.options.secure.encrypt(JSON.stringify(state)).toString('base64'),
        }),
        { mode: 0o600 }
      );
      renameSync(temp, this.options.file);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
