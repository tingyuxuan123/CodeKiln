import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes,
} from 'node:crypto';

export interface NoiseKeyPair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}
const EMPTY = Buffer.alloc(0);
const MAX_NONCE = (1n << 64n) - 1n;
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
function size(bytes: Uint8Array, n: number): Buffer {
  if (bytes.length !== n) throw new Error(`Expected ${n} bytes`);
  return Buffer.from(bytes);
}
function privateObject(raw: Uint8Array) {
  return createPrivateKey({
    key: Buffer.concat([PKCS8, size(raw, 32)]),
    format: 'der',
    type: 'pkcs8',
  });
}
export function keyPairFromPrivate(raw: Uint8Array): NoiseKeyPair {
  const key = privateObject(raw);
  return {
    privateKey: Buffer.from(raw),
    publicKey: createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32),
  };
}
export function generateKeyPair(): NoiseKeyPair {
  return keyPairFromPrivate(randomBytes(32));
}
function dh(key: NoiseKeyPair, remote: Uint8Array): Buffer {
  const secret = diffieHellman({
    privateKey: privateObject(key.privateKey),
    publicKey: createPublicKey({
      key: Buffer.concat([SPKI, size(remote, 32)]),
      format: 'der',
      type: 'spki',
    }),
  });
  if (secret.every((b) => b === 0)) throw new Error('Invalid DH');
  return secret;
}
function hash(data: Uint8Array): Buffer {
  return createHash('sha256').update(data).digest();
}
function hkdf(ck: Uint8Array, input: Uint8Array, count: number): Buffer[] {
  const temp = createHmac('sha256', ck).update(input).digest();
  const result: Buffer[] = [];
  let prev: Buffer = EMPTY;
  for (let i = 1; i <= count; i++) {
    prev = createHmac('sha256', temp)
      .update(prev)
      .update(Buffer.from([i]))
      .digest();
    result.push(prev);
  }
  return result;
}
function nonce(n: bigint): Buffer {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(n, 4);
  return b;
}
function encrypt(key: Uint8Array, n: bigint, plain: Uint8Array, ad: Uint8Array): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonce(n));
  c.setAAD(ad);
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}
export class CipherState {
  private key: Buffer;
  private n = 0n;
  private failed = false;
  constructor(key: Uint8Array) {
    this.key = size(key, 32);
  }
  encrypt(data: Uint8Array, ad: Uint8Array = EMPTY): Uint8Array {
    this.check();
    const out = encrypt(this.key, this.n, data, ad);
    this.n++;
    return out;
  }
  decrypt(data: Uint8Array, ad: Uint8Array = EMPTY): Uint8Array {
    this.check();
    try {
      if (data.length < 16) throw new Error('Truncated AEAD');
      const d = createDecipheriv('aes-256-gcm', this.key, nonce(this.n));
      d.setAAD(ad);
      d.setAuthTag(data.subarray(-16));
      const out = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
      this.n++;
      return out;
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }
  rekey(): void {
    this.check();
    this.key = encrypt(this.key, MAX_NONCE, Buffer.alloc(32), EMPTY).subarray(0, 32);
  }
  private check(): void {
    if (this.failed || this.n >= MAX_NONCE) throw new Error('Cipher exhausted or failed');
  }
}

export interface NoiseHandshakeOptions {
  role: 'initiator' | 'responder';
  staticKey: NoiseKeyPair;
  remoteStatic?: Uint8Array;
  psk?: Uint8Array;
  ephemeralKey?: NoiseKeyPair;
}
export class NoiseHandshake {
  private readonly options: NoiseHandshakeOptions;
  private ck: Buffer;
  private h: Buffer;
  private cipher?: CipherState;
  private e?: NoiseKeyPair;
  private re?: Uint8Array;
  private rs?: Uint8Array;
  private step = 0;
  private failed = false;
  constructor(options: NoiseHandshakeOptions) {
    size(options.staticKey.privateKey, 32);
    size(options.staticKey.publicKey, 32);
    if (options.role === 'initiator' && !options.remoteStatic)
      throw new Error('Initiator requires remote static');
    if (options.psk) size(options.psk, 32);
    this.options = {
      ...options,
      staticKey: {
        privateKey: Buffer.from(options.staticKey.privateKey),
        publicKey: Buffer.from(options.staticKey.publicKey),
      },
      psk: options.psk && Buffer.from(options.psk),
    };
    const name = Buffer.from(`Noise_IK${options.psk ? 'psk1' : ''}_25519_AESGCM_SHA256`);
    this.h = name.length <= 32 ? Buffer.concat([name, Buffer.alloc(32 - name.length)]) : hash(name);
    this.ck = Buffer.from(this.h);
    // Noise §5.3: MixHash(prologue) is mandatory even for a zero-length prologue.
    this.mixHash(EMPTY);
    this.rs = options.remoteStatic && size(options.remoteStatic, 32);
    this.mixHash(
      options.role === 'initiator' ? (this.rs as Uint8Array) : options.staticKey.publicKey
    );
  }
  get complete(): boolean {
    return this.step === 2 && !this.failed;
  }
  get remoteStatic(): Uint8Array | undefined {
    return this.rs && Buffer.from(this.rs);
  }
  get handshakeHash(): Uint8Array {
    return Buffer.from(this.h);
  }
  private mixHash(data: Uint8Array): void {
    this.h = hash(Buffer.concat([this.h, data]));
  }
  private mixKey(input: Uint8Array): void {
    const [ck, key] = hkdf(this.ck, input, 2);
    this.ck = ck;
    this.cipher = new CipherState(key);
  }
  private mixPsk(): void {
    if (!this.options.psk) return;
    const [ck, h, key] = hkdf(this.ck, this.options.psk, 3);
    this.ck = ck;
    this.mixHash(h);
    this.cipher = new CipherState(key);
  }
  private enc(data: Uint8Array): Uint8Array {
    const out = this.cipher ? this.cipher.encrypt(data, this.h) : data;
    this.mixHash(out);
    return out;
  }
  private dec(data: Uint8Array): Uint8Array {
    const out = this.cipher ? this.cipher.decrypt(data, this.h) : data;
    this.mixHash(data);
    return out;
  }
  private ephemeral(): Uint8Array {
    this.e = this.options.ephemeralKey ?? generateKeyPair();
    this.mixHash(this.e.publicKey);
    if (this.options.psk) this.mixKey(this.e.publicKey);
    return this.e.publicKey;
  }
  private readEphemeral(data: Uint8Array): void {
    this.re = size(data, 32);
    this.mixHash(this.re);
    if (this.options.psk) this.mixKey(this.re);
  }
  writeMessage(payload: Uint8Array = EMPTY): Uint8Array {
    this.check(true);
    try {
      const parts: Uint8Array[] = [this.ephemeral()];
      if (this.step === 0) {
        this.mixKey(dh(this.e as NoiseKeyPair, this.rs as Uint8Array));
        parts.push(this.enc(this.options.staticKey.publicKey));
        this.mixKey(dh(this.options.staticKey, this.rs as Uint8Array));
        this.mixPsk();
      } else {
        this.mixKey(dh(this.e as NoiseKeyPair, this.re as Uint8Array));
        this.mixKey(dh(this.e as NoiseKeyPair, this.rs as Uint8Array));
      }
      parts.push(this.enc(payload));
      this.step++;
      return Buffer.concat(parts);
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }
  readMessage(message: Uint8Array): Uint8Array {
    this.check(false);
    try {
      if (message.length < (this.step === 0 ? 96 : 48)) throw new Error('Truncated handshake');
      this.readEphemeral(message.subarray(0, 32));
      let offset = 32;
      if (this.step === 0) {
        this.mixKey(dh(this.options.staticKey, this.re as Uint8Array));
        this.rs = size(this.dec(message.subarray(32, 80)), 32);
        offset = 80;
        this.mixKey(dh(this.options.staticKey, this.rs));
        this.mixPsk();
      } else {
        this.mixKey(dh(this.e as NoiseKeyPair, this.re as Uint8Array));
        this.mixKey(dh(this.options.staticKey, this.re as Uint8Array));
      }
      const payload = this.dec(message.subarray(offset));
      this.step++;
      return payload;
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }
  split(): { send: CipherState; receive: CipherState } {
    if (!this.complete) throw new Error('Incomplete handshake');
    const [k1, k2] = hkdf(this.ck, EMPTY, 2);
    // A second split would reset transport nonces under the same keys.
    if (this.splitUsed) throw new Error('Already split');
    this.splitUsed = true;
    return this.options.role === 'initiator'
      ? { send: new CipherState(k1), receive: new CipherState(k2) }
      : { send: new CipherState(k2), receive: new CipherState(k1) };
  }
  private splitUsed = false;
  private check(writing: boolean): void {
    if (
      this.failed ||
      this.step > 1 ||
      writing !== ((this.options.role === 'initiator') === (this.step === 0))
    )
      throw new Error('Handshake out of turn');
  }
}
