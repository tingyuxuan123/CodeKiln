import { deflateRawSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import {
  BufferedTransport,
  Channel,
  CipherState,
  generateKeyPair,
  NoiseHandshake,
  Outbox,
} from '../src/index';

class Input extends BufferedTransport {
  sent: Uint8Array[] = [];
  send(v: Uint8Array): void {
    this.sent.push(v);
  }
  close(): void {
    this.finish();
  }
  inject(v: Uint8Array): void {
    this.push(v);
  }
}
function frame(
  options: {
    kind?: number;
    flags?: number;
    id?: number;
    index?: number;
    count?: number;
    stream?: number;
    body?: Uint8Array;
  } = {}
): Buffer {
  const {
    kind = 0,
    flags = 0,
    id = 1,
    index = 0,
    count = 1,
    stream = 0,
    body = Buffer.from('{}'),
  } = options;
  const b = Buffer.alloc(2 ** Math.ceil(Math.log2(Math.max(32, 18 + body.length))));
  b[0] = kind;
  b[1] = flags;
  b.writeUInt32BE(id, 2);
  b.writeUInt16BE(index, 6);
  b.writeUInt16BE(count, 8);
  b.writeUInt32BE(stream, 10);
  b.writeUInt32BE(body.length, 14);
  b.set(body, 18);
  return b;
}
const key = Buffer.alloc(32, 1);
async function rejects(plain: Buffer[]): Promise<void> {
  const t = new Input();
  const c = new Channel({
    transport: t,
    send: new CipherState(key),
    receive: new CipherState(key),
  });
  const closed = new Promise<void>((r) => c.onClose(r));
  const encrypt = new CipherState(key);
  for (const b of plain) t.inject(encrypt.encrypt(b));
  await closed;
}

for (const [name, options] of Object.entries({
  kind: { kind: 3 },
  flags: { flags: 4 },
  id: { id: 0 },
  count: { count: 0 },
  index: { index: 1, count: 2 },
  stream: { stream: 1 },
  emptyBytesStream: { kind: 1 },
  compressedBytes: { kind: 1, stream: 1, flags: 1 },
  shortFragment: { count: 2 },
  oversizeBody: { body: Buffer.alloc(16385) },
}))
  it(`Channel rejects invalid ${name}`, async () => {
    await rejects([frame(options)]);
  });
it('Channel rejects nonzero padding and nonminimal padding', async () => {
  const bad = frame();
  bad[bad.length - 1] = 1;
  await rejects([bad]);
  await rejects([Buffer.concat([frame(), Buffer.alloc(32)])]);
});
it('Channel rejects duplicate/out-of-order fragments and inconsistent metadata', async () => {
  const first = frame({ count: 2, body: Buffer.alloc(16384) });
  await rejects([first, first]);
  await rejects([first, frame({ kind: 1, stream: 3, index: 1, count: 2 })]);
  await rejects([frame(), frame()]);
});
it('Channel authenticates before accepting rekey and rejects malformed controls', async () => {
  await rejects([frame({ kind: 2, id: 0, body: Buffer.alloc(0), flags: 1 })]);
});
it('Channel rejects compressed trailing junk, truncation and decompression bombs', async () => {
  const compressed = deflateRawSync(Buffer.from('{"text":"hello"}'));
  await rejects([frame({ flags: 1, body: Buffer.concat([compressed, Buffer.from([0])]) })]);
  await rejects([frame({ flags: 1, body: compressed.subarray(0, -2) })]);
  const bomb = deflateRawSync(Buffer.alloc(32 * 1024 * 1024 + 1));
  const fragments = [];
  for (let i = 0; i < Math.ceil(bomb.length / 16384); i++)
    fragments.push(
      frame({
        flags: 1,
        index: i,
        count: Math.ceil(bomb.length / 16384),
        body: bomb.subarray(i * 16384, (i + 1) * 16384),
      })
    );
  await rejects(fragments);
});
it('Channel limits active assemblies and fails on authenticated replay', async () => {
  const many = Array.from({ length: 129 }, (_, i) =>
    frame({ id: i + 1, count: 2, body: Buffer.alloc(16384) })
  );
  await rejects(many);
  const t = new Input();
  const c = new Channel({
    transport: t,
    send: new CipherState(key),
    receive: new CipherState(key),
  });
  const closed = new Promise<void>((r) => c.onClose(r));
  const packet = new CipherState(key).encrypt(frame());
  t.inject(packet);
  t.inject(packet);
  await closed;
});
it('Channel applies one aggregate budget across unconsumed decoded messages and incomplete fragments', async () => {
  const t = new Input();
  const c = new Channel({
    transport: t,
    send: new CipherState(key),
    receive: new CipherState(key),
  });
  let closed = false;
  c.onClose(() => {
    closed = true;
  });
  const sender = new CipherState(key);
  try {
    const text = Buffer.from(JSON.stringify('x'.repeat(32 * 1024 * 1024 - 2)));
    const compressed = deflateRawSync(text);
    const count = Math.ceil(compressed.length / 16384);
    for (let i = 0; i < count; i++)
      t.inject(
        sender.encrypt(
          frame({
            flags: 1,
            index: i,
            count,
            body: compressed.subarray(i * 16384, (i + 1) * 16384),
          })
        )
      );
    expect(closed).toBe(false);
    t.inject(sender.encrypt(frame({ id: 2, count: 2, body: Buffer.alloc(16384) })));
    expect(closed).toBe(true);
  } finally {
    c.close();
  }
});
it('Channel expires unfinished fragments after30s', () => {
  vi.useFakeTimers();
  const t = new Input();
  const c = new Channel({
    transport: t,
    send: new CipherState(key),
    receive: new CipherState(key),
  });
  let closed = false;
  c.onClose(() => (closed = true));
  try {
    t.inject(new CipherState(key).encrypt(frame({ count: 2, body: Buffer.alloc(16384) })));
    vi.advanceTimersByTime(30001);
    expect(closed).toBe(true);
  } finally {
    c.close();
    vi.useRealTimers();
  }
});
it('Channel automatically rekeys after one hour without resetting transport nonce', async () => {
  let now = 0;
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const t = new Input();
  const c = new Channel({
    transport: t,
    send: new CipherState(key),
    receive: new CipherState(key),
  });
  try {
    c.sendJson({ one: true });
    await new Promise((r) => setImmediate(r));
    now = 3600001;
    c.sendJson({ two: true });
    await new Promise((r) => setImmediate(r));
    expect(t.sent.length).toBe(3);
    const receive = new CipherState(key);
    expect(Buffer.from(receive.decrypt(t.sent[0]))[0]).toBe(0);
    expect(Buffer.from(receive.decrypt(t.sent[1]))[0]).toBe(2);
    receive.rekey();
    expect(Buffer.from(receive.decrypt(t.sent[2]))[0]).toBe(0);
  } finally {
    c.close();
    spy.mockRestore();
  }
});
it('Noise rejects wrong PSK, identity, low-order public key and repeated split', () => {
  const host = generateKeyPair();
  const device = generateKeyPair();
  for (const [remote, psk1, psk2] of [
    [host.publicKey, key, Buffer.alloc(32, 2)],
    [generateKeyPair().publicKey, undefined, undefined],
  ] as const) {
    const a = new NoiseHandshake({
      role: 'initiator',
      staticKey: device,
      remoteStatic: remote,
      psk: psk1,
    });
    const b = new NoiseHandshake({ role: 'responder', staticKey: host, psk: psk2 });
    expect(() => b.readMessage(a.writeMessage())).toThrow();
  }
  const a = new NoiseHandshake({
    role: 'initiator',
    staticKey: device,
    remoteStatic: new Uint8Array(32),
  });
  expect(() => a.writeMessage()).toThrow();
  const x = new NoiseHandshake({
    role: 'initiator',
    staticKey: device,
    remoteStatic: host.publicKey,
  });
  const y = new NoiseHandshake({ role: 'responder', staticKey: host });
  y.readMessage(x.writeMessage());
  x.readMessage(y.writeMessage());
  x.split();
  expect(() => x.split()).toThrow();
});
it('Outbox background extends retention and never exposes mutable replay references', () => {
  let now = 0;
  const box = new Outbox({ now: () => now });
  box.setPace('background');
  const msg = box.enqueue({ type: 'evt', event: 'x', data: { x: 1 } });
  if (msg.type === 'evt') msg.data = null;
  now = 60001;
  expect(box.replay(0)?.[0].type).toBe('evt');
  const replay = box.replay(0)!;
  replay[0].seq = 500;
  expect(box.replay(0)?.[0].seq).toBe(1);
  now = 300001;
  expect(box.replay(0)).toBeUndefined();
});
