/** Prints deterministic shared fixtures; no machine state, time, network or random key generation. */
import {
  CipherState,
  encodePairingCode,
  keyPairFromPrivate,
  NoiseHandshake,
  verificationCode,
} from '../src/index';

const hex = (v: Uint8Array): string => Buffer.from(v).toString('hex');
const fixed = (n: number, length = 32): Buffer => Buffer.alloc(length, n);
const key = (n: number) => keyPairFromPrivate(fixed(n));
const keyJson = (n: number) => {
  const k = key(n);
  return { privateKey: hex(k.privateKey), publicKey: hex(k.publicKey) };
};
const noise = [false, true].map((pskMode) => {
  const psk = pskMode ? fixed(5) : undefined;
  const a = new NoiseHandshake({
    role: 'initiator',
    staticKey: key(1),
    remoteStatic: key(2).publicKey,
    ephemeralKey: key(3),
    psk,
  });
  const b = new NoiseHandshake({ role: 'responder', staticKey: key(2), ephemeralKey: key(4), psk });
  const payload1 = Buffer.from('{"name":"Pixel","model":"Android"}');
  const payload2 = Buffer.from('{"name":"CodeKiln"}');
  const message1 = a.writeMessage(payload1);
  b.readMessage(message1);
  const message2 = b.writeMessage(payload2);
  a.readMessage(message2);
  const ac = a.split();
  const bc = b.split();
  const plain = Buffer.from('transport payload');
  const send = ac.send.encrypt(plain);
  bc.receive.decrypt(send);
  const receive = bc.send.encrypt(plain);
  ac.receive.decrypt(receive);
  ac.send.rekey();
  bc.receive.rekey();
  const rekey = ac.send.encrypt(plain);
  bc.receive.decrypt(rekey);
  return {
    protocol: `Noise_IK${pskMode ? 'psk1' : ''}_25519_AESGCM_SHA256`,
    initiatorStatic: keyJson(1),
    responderStatic: keyJson(2),
    initiatorEphemeral: keyJson(3),
    responderEphemeral: keyJson(4),
    ...(psk ? { psk: hex(psk) } : {}),
    payload1: hex(payload1),
    payload2: hex(payload2),
    message1: hex(message1),
    message2: hex(message2),
    handshakeHash: hex(a.handshakeHash),
    verificationCode: verificationCode(a.handshakeHash),
    transportPlaintext: hex(plain),
    initiatorCiphertext: hex(send),
    responderCiphertext: hex(receive),
    initiatorRekeyCiphertext: hex(rekey),
  };
});
const pairing = ([1, 2, 3] as const).map((version) => {
  const data = {
    version,
    expiresAt: 1700000300000,
    id: fixed(6, 16),
    hostKey: key(2).publicKey,
    psk: fixed(5),
    name: '工作室',
    addresses: ['127.0.0.1:1234', '[::1]:1234'],
    ...(version > 1
      ? {
          relay: {
            origin: 'https://relay.example.com',
            hostId: 'eh7ddx5bksrgcytl7bkai36se4',
            ...(version === 3 ? { pin: fixed(7).toString('base64url') } : {}),
          },
        }
      : {}),
  };
  const code = encodePairingCode(data);
  return {
    version,
    now: 1700000000000,
    expiresAt: data.expiresAt,
    name: data.name,
    addresses: data.addresses,
    id: hex(data.id),
    hostKey: hex(data.hostKey),
    psk: hex(data.psk),
    relay: data.relay,
    binary: hex(Buffer.from(code.split('#')[1], 'base64url')),
    code,
  };
});
const body = Buffer.from('{"type":"resync"}');
const frame = Buffer.alloc(64);
frame[0] = 0;
frame.writeUInt32BE(1, 2);
frame.writeUInt16BE(1, 8);
frame.writeUInt32BE(body.length, 14);
body.copy(frame, 18);
const channel = {
  key: hex(fixed(8)),
  json: { type: 'resync' },
  plaintext: hex(frame),
  ciphertext: hex(new CipherState(fixed(8)).encrypt(frame)),
};
export const generatedVectors = JSON.parse(
  JSON.stringify({ format: 1, encoding: 'hex', noise, pairing, channel })
);
