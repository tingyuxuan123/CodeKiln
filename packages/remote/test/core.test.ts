import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CipherState,
  decodePairingCode,
  encodePairingCode,
  generateKeyPair,
  keyPairFromPrivate,
  NoiseHandshake,
  negotiateVersion,
  Outbox,
  PairingWindow,
  parseMessage,
  parseRelayLink,
  ResumeTokens,
  relayHostId,
  signRelayChallenge,
  verificationCode,
} from '../src/index';

describe('standard Noise IK / IKpsk1', () => {
  it('Noise revision34 §5.3 hashes even an empty prologue before pre-messages (independent spec regression)', () => {
    const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest();
    const host = keyPairFromPrivate(Buffer.alloc(32, 2));
    for (const psk of [undefined, Buffer.alloc(32, 5)]) {
      const name = Buffer.from(`Noise_IK${psk ? 'psk1' : ''}_25519_AESGCM_SHA256`);
      const initialized =
        name.length <= 32 ? Buffer.concat([name, Buffer.alloc(32 - name.length)]) : sha256(name);
      // Direct translation of spec, not a fixture produced by NoiseHandshake.
      const prologueHash = sha256(initialized);
      const expected = sha256(Buffer.concat([prologueHash, host.publicKey]));
      const hs = new NoiseHandshake({ role: 'responder', staticKey: host, psk });
      expect(Buffer.from(hs.handshakeHash)).toEqual(expected);
    }
  });
  for (const psk of [undefined, new Uint8Array(32).fill(7)]) {
    it(`authenticates, splits directionally, rejects replay and rekeys (psk=${!!psk})`, () => {
      const host = generateKeyPair();
      const device = generateKeyPair();
      const a = new NoiseHandshake({
        role: 'initiator',
        staticKey: device,
        remoteStatic: host.publicKey,
        psk,
      });
      const b = new NoiseHandshake({ role: 'responder', staticKey: host, psk });
      expect(() => a.split()).toThrow();
      expect(Buffer.from(b.readMessage(a.writeMessage(Buffer.from('device')))).toString()).toBe(
        'device'
      );
      expect(b.remoteStatic).toEqual(device.publicKey);
      expect(Buffer.from(a.readMessage(b.writeMessage(Buffer.from('host')))).toString()).toBe(
        'host'
      );
      expect(a.complete && b.complete).toBe(true);
      expect(a.handshakeHash).toEqual(b.handshakeHash);
      const ac = a.split();
      const bc = b.split();
      expect(bc.receive.decrypt(ac.send.encrypt(Buffer.from('one')))).toEqual(Buffer.from('one'));
      ac.send.rekey();
      bc.receive.rekey();
      const packet = ac.send.encrypt(Buffer.from('two'));
      expect(bc.receive.decrypt(packet)).toEqual(Buffer.from('two'));
      expect(() => bc.receive.decrypt(packet)).toThrow();
      expect(() => a.writeMessage()).toThrow();
    });
    it(`rejects tampering / incorrect authentication (psk=${!!psk})`, () => {
      const host = generateKeyPair();
      const a = new NoiseHandshake({
        role: 'initiator',
        staticKey: generateKeyPair(),
        remoteStatic: host.publicKey,
        psk,
      });
      const b = new NoiseHandshake({ role: 'responder', staticKey: host, psk });
      const m = a.writeMessage();
      m[m.length - 1] ^= 1;
      expect(() => b.readMessage(m)).toThrow();
      expect(() => b.readMessage(a.writeMessage())).toThrow();
    });
  }
  it('derives RFC7748 public key and rejects invalid lengths/all-zero DH', () => {
    expect(
      Buffer.from(
        keyPairFromPrivate(
          Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex')
        ).publicKey
      ).toString('hex')
    ).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
    expect(() => new CipherState(new Uint8Array(31))).toThrow();
  });
});

describe('pairing hostile input', () => {
  const now = 1700000000000;
  const base = {
    expiresAt: now + 300000,
    id: new Uint8Array(16).fill(1),
    hostKey: new Uint8Array(32).fill(2),
    psk: new Uint8Array(32).fill(3),
    name: '工作室',
    addresses: ['127.0.0.1:1234', '[::1]:1234'],
  };
  for (const version of [1, 2, 3] as const)
    it(`roundtrips v${version} strictly`, () => {
      const data = {
        ...base,
        version,
        ...(version > 1
          ? {
              relay: {
                origin: 'https://relay.example.com',
                hostId: 'eh7ddx5bksrgcytl7bkai36se4',
                ...(version === 3 ? { pin: Buffer.alloc(32, 4).toString('base64url') } : {}),
              },
            }
          : {}),
      };
      const code = encodePairingCode(data);
      expect(decodePairingCode(code, now)).toEqual(data);
      expect(decodePairingCode(code, now - 30000)).toEqual(data);
      expect(() => decodePairingCode(code, now - 60001)).toThrow();
      expect(() => decodePairingCode(`${code}=`, now)).toThrow();
      expect(() => decodePairingCode(code, now + 300000)).toThrow();
      const raw = Buffer.from(code.split('#')[1], 'base64url');
      expect(() =>
        decodePairingCode(
          `codekiln://pair#${Buffer.concat([raw, Buffer.from([0])]).toString('base64url')}`,
          now
        )
      ).toThrow();
      const window = new PairingWindow(data, () => now);
      for (let i = 0; i < 5; i++) window.fail();
      expect(window.valid()).toBe(false);
    });
  it('rejects bad addresses and insecure remote origins', () => {
    expect(() => encodePairingCode({ ...base, version: 1, addresses: ['::1:1234'] })).toThrow();
    expect(() =>
      parseRelayLink(`http://example.com#key=krk_${Buffer.alloc(32).toString('base64url')}`)
    ).toThrow();
    expect(verificationCode(new Uint8Array(32))).toMatch(/^\d{6}$/);
  });
});

describe('RPC/outbox/resume', () => {
  it('validates discriminated envelopes/version and detects replay gaps', () => {
    expect(parseMessage({ type: 'req', id: '1', method: 'host.info', params: {} }).type).toBe(
      'req'
    );
    expect(
      parseMessage({
        type: 'evt',
        event: 'session.event',
        data: { constructor: 'Foo', prototype: { ok: true } },
      }).type
    ).toBe('evt');
    expect(() =>
      parseMessage(JSON.parse('{"type":"evt","event":"x","data":{"__proto__":{"polluted":true}}}'))
    ).toThrow();
    for (const bad of [
      { type: 'req', id: 1, method: 'x', params: {} },
      { type: 'res', id: 'x', ok: true, error: {} },
      { type: 'ack', seq: -1 },
      { type: 'pace', mode: 'wat' },
      { type: 'resync', extra: 1 },
    ])
      expect(() => parseMessage(bad)).toThrow();
    expect(negotiateVersion({ type: 'hello', minVersion: 1, maxVersion: 2, features: [] })).toBe(1);
    expect(() =>
      negotiateVersion({ type: 'hello', minVersion: 2, maxVersion: 3, features: [] })
    ).toThrow();
    let now = 0;
    const box = new Outbox({ now: () => now, maxMessages: 2 });
    expect(box.enqueue({ type: 'evt', event: 'x', data: 1 }).seq).toBe(1);
    box.enqueue({ type: 'evt', event: 'x', data: 2 });
    box.enqueue({ type: 'evt', event: 'x', data: 3 });
    expect(box.replay(0)).toBeUndefined();
    expect(box.replay(1)?.length).toBe(2);
    expect(() => box.ack(4)).toThrow();
    box.ack(2);
    expect(box.replay(2)?.[0].seq).toBe(3);
    now = 60001;
    expect(box.replay(2)).toBeUndefined();
    const tokens = new ResumeTokens({ now: () => now });
    const token = tokens.issue('deviceA');
    expect(tokens.verify(token, 'deviceA')).toBe(true);
    expect(tokens.verify(token, 'deviceB')).toBe(false);
    now += 300001;
    expect(tokens.verify(token, 'deviceA')).toBe(false);
  });
});

describe('authoritative Go relay vector', () => {
  it('matches raw Ed25519 host id and exact origin-bound signature', () => {
    const v = JSON.parse(
      readFileSync(
        new URL('../../relay-go/relay/testdata/relay-vectors.json', import.meta.url),
        'utf8'
      )
    );
    expect(relayHostId(Buffer.from(v.key.publicKey, 'base64url'))).toBe(v.key.id);
    expect(
      signRelayChallenge(
        Buffer.from(v.key.seed, 'base64url'),
        v.signIn.origin,
        v.key.id,
        v.signIn.nonce
      )
    ).toBe(v.signIn.signature);
    const key = `krk_${randomBytes(32).toString('base64url')}`;
    expect(parseRelayLink(`https://relay.example.com#key=${key}&unknown=ignored`)).toEqual({
      origin: 'https://relay.example.com',
      accessKey: key,
    });
  });
});
