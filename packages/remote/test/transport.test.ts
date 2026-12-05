import { connect as tcpConnect } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import {
  Channel,
  CipherState,
  connectDirect,
  DirectListener,
  FakeRelay,
  generateKeyPair,
  generateRelayKeyPair,
  NoiseHandshake,
  parseMessage,
  type RawTransport,
  RelayDevice,
  RelayHost,
  relayHostId,
  Standby,
} from '../src/index';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
function nextMessage(t: RawTransport): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const off = t.onMessage((v) => {
      off();
      resolve(v);
    });
  });
}
function channels(a: RawTransport, b: RawTransport) {
  const k1 = new Uint8Array(32).fill(1),
    k2 = new Uint8Array(32).fill(2);
  const x = new Channel({ transport: a, send: new CipherState(k1), receive: new CipherState(k2) });
  const y = new Channel({ transport: b, send: new CipherState(k2), receive: new CipherState(k1) });
  return [x, y] as const;
}

it('real TCP buffers early records and frames arbitrary chunk boundaries', async () => {
  let resolve!: (t: RawTransport) => void;
  const accepted = new Promise<RawTransport>((r) => (resolve = r));
  const server = new DirectListener(resolve, { host: '127.0.0.1', port: 0 });
  const port = await server.listen();
  cleanups.push(() => server.close());
  const socket = tcpConnect(port, '127.0.0.1');
  cleanups.push(() => {
    socket.destroy();
  });
  await new Promise<void>((r) => socket.once('connect', r));
  socket.write(Buffer.from([0]));
  socket.write(Buffer.from([3, 1]));
  socket.write(Buffer.from([2, 3, 0, 1, 4]));
  const t = await accepted;
  await new Promise((r) => setImmediate(r));
  const messages: Uint8Array[] = [];
  t.onMessage((v) => messages.push(v));
  await new Promise((r) => setTimeout(r, 20));
  expect(messages.map((v) => Array.from(v))).toEqual([[1, 2, 3], [4]]);
  const closed = new Promise<void>((r) => t.onClose(r));
  socket.write(Buffer.from([0, 0]));
  await closed;
});

it('Channel sends compressed JSON, interleaved prioritized fragments, bytes and rekey on real TCP', async () => {
  let resolve!: (t: RawTransport) => void;
  const accepted = new Promise<RawTransport>((r) => (resolve = r));
  const server = new DirectListener(resolve, { host: '127.0.0.1' });
  const port = await server.listen();
  cleanups.push(() => server.close());
  const a = await connectDirect(`127.0.0.1:${port}`);
  const b = await accepted;
  const [x, y] = channels(a, b);
  cleanups.push(() => x.close());
  const jsons: unknown[] = [];
  const bytes: Uint8Array[] = [];
  y.onJson((v) => jsons.push(v));
  let final = false;
  y.onBytes((v) => {
    bytes.push(v.data);
    final = v.final;
  });
  const data = Buffer.alloc(100000, 9);
  x.sendBytes(7, data, true);
  x.sendJson({ urgent: true }, 'high');
  x.sendJson({ text: 'hello'.repeat(10000) });
  x.rekey();
  x.sendJson({ afterRekey: true });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('channel timeout')), 3000);
    const off = y.onJson((v) => {
      if ((v as { afterRekey?: boolean }).afterRekey) {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  });
  expect(jsons).toEqual([{ urgent: true }, { text: 'hello'.repeat(10000) }, { afterRekey: true }]);
  expect(Buffer.concat(bytes)).toEqual(data);
  expect(final).toBe(true);
});

it('Channel fails closed on authenticated malformed padding/headers and replay', async () => {
  let resolve!: (t: RawTransport) => void;
  const accepted = new Promise<RawTransport>((r) => (resolve = r));
  const server = new DirectListener(resolve, { host: '127.0.0.1' });
  const port = await server.listen();
  cleanups.push(() => server.close());
  const a = await connectDirect(`127.0.0.1:${port}`);
  const b = await accepted;
  const key = new Uint8Array(32).fill(1);
  const y = new Channel({
    transport: b,
    send: new CipherState(key),
    receive: new CipherState(key),
  });
  cleanups.push(() => a.close());
  const closed = new Promise<void>((r) => y.onClose(r));
  const plain = Buffer.alloc(32);
  plain[0] = 9;
  a.send(new CipherState(key).encrypt(plain));
  await closed;
});

it('real local WS FakeRelay verifies sign-in and incoming->accept before device joined', async () => {
  const relay = new FakeRelay();
  const origin = await relay.start();
  cleanups.push(() => relay.close());
  const identity = generateRelayKeyPair();
  let resolve!: (t: RawTransport) => void;
  const incoming = new Promise<RawTransport>((r) => (resolve = r));
  const host = new RelayHost({
    origin,
    accessKey: relay.accessKey,
    identity,
    onConnection: resolve,
  });
  cleanups.push(() => host.close());
  await host.start();
  const device = new RelayDevice({ origin, hostId: relayHostId(identity.publicKey) });
  cleanups.push(() => device.close());
  const dt = await device.connect();
  const ht = await incoming;
  ht.send(Buffer.from('first'));
  await new Promise((r) => setImmediate(r));
  expect(Buffer.from(await nextMessage(dt)).toString()).toBe('first');
  const message = nextMessage(ht);
  dt.send(Buffer.from('back'));
  expect(Buffer.from(await message).toString()).toBe('back');
  const [x, y] = channels(ht, dt);
  const received = new Promise((r) => y.onJson(r));
  x.sendJson({ type: 'hello', minVersion: 1, maxVersion: 1, features: [] });
  expect(await received).toEqual({ type: 'hello', minVersion: 1, maxVersion: 1, features: [] });
});

it('relay refuses unauthorized hosts', async () => {
  const relay = new FakeRelay();
  const origin = await relay.start();
  cleanups.push(() => relay.close());
  const host = new RelayHost({
    origin,
    accessKey: 'wrong',
    identity: generateRelayKeyPair(),
    onConnection: () => {
      throw new Error('must not connect');
    },
  });
  cleanups.push(() => host.close());
  await expect(host.start()).rejects.toThrow();
});

for (const via of ['tcp', 'ws'])
  it(`actual IKpsk1 + Channel + hello/welcome and stream over ${via}`, async () => {
    let resolve!: (t: RawTransport) => void;
    const incoming = new Promise<RawTransport>((r) => (resolve = r));
    let a: RawTransport;
    if (via === 'tcp') {
      const server = new DirectListener(resolve, { host: '127.0.0.1' });
      const port = await server.listen();
      cleanups.push(() => server.close());
      a = await connectDirect(`127.0.0.1:${port}`);
    } else {
      const relay = new FakeRelay();
      const origin = await relay.start();
      cleanups.push(() => relay.close());
      const identity = generateRelayKeyPair();
      const host = new RelayHost({
        origin,
        accessKey: relay.accessKey,
        identity,
        onConnection: resolve,
      });
      cleanups.push(() => host.close());
      await host.start();
      const device = new RelayDevice({ origin, hostId: relayHostId(identity.publicKey) });
      cleanups.push(() => device.close());
      a = await device.connect();
    }
    const b = await incoming;
    const hostKey = generateKeyPair(),
      deviceKey = generateKeyPair(),
      psk = new Uint8Array(32).fill(7);
    const pairingId = Buffer.alloc(16, 8);
    const ih = new NoiseHandshake({
      role: 'initiator',
      staticKey: deviceKey,
      remoteStatic: hostKey.publicKey,
      psk,
    });
    const rh = new NoiseHandshake({ role: 'responder', staticKey: hostKey, psk });
    const first = nextMessage(b);
    a.send(
      Buffer.concat([
        Buffer.from([2]),
        pairingId,
        ih.writeMessage(Buffer.from('{"name":"Phone","model":"Pixel"}')),
      ])
    );
    const firstPacket = await first;
    expect(firstPacket[0]).toBe(2);
    expect(Buffer.from(firstPacket.subarray(1, 17))).toEqual(pairingId);
    expect(JSON.parse(Buffer.from(rh.readMessage(firstPacket.subarray(17))).toString()).model).toBe(
      'Pixel'
    );
    const second = nextMessage(a);
    b.send(rh.writeMessage(Buffer.from('{"name":"Host"}')));
    expect(JSON.parse(Buffer.from(ih.readMessage(await second)).toString()).name).toBe('Host');
    const x = new Channel({ transport: a, ...ih.split() }),
      y = new Channel({ transport: b, ...rh.split() });
    cleanups.push(() => x.close());
    const hello = new Promise<unknown>((r) => y.onJson(r));
    x.sendJson({ type: 'hello', minVersion: 1, maxVersion: 1, features: [] });
    expect(parseMessage(await hello).type).toBe('hello');
    const welcome = new Promise<unknown>((r) => x.onJson(r));
    y.sendJson({
      type: 'welcome',
      version: 1,
      features: [],
      token: 'session-token',
      resumed: false,
    });
    expect(parseMessage(await welcome).type).toBe('welcome');
    const bytes = new Promise<{ streamId: number; data: Uint8Array; final: boolean }>((r) =>
      x.onBytes(r)
    );
    y.sendBytes(4, Buffer.from('file payload'), true);
    const file = await bytes;
    expect(file.streamId).toBe(4);
    expect(file.final).toBe(true);
    expect(Buffer.from(file.data).toString()).toBe('file payload');
  });

it('Standby promotes backup before sending application traffic', async () => {
  const events: unknown[] = [];
  let onClose = () => {};
  const primary = {
    onClose: (f: () => void) => {
      onClose = f;
      return () => {};
    },
    close: () => {},
    sendJson: () => {},
    sendBytes: () => {},
  } as unknown as Channel;
  const backup = {
    onClose: () => () => {},
    close: () => {},
    sendJson: (v: unknown) => events.push(v),
    sendBytes: () => {},
    onJson: () => () => {},
  } as unknown as Channel;
  const s = new Standby({ active: primary, standby: backup });
  onClose();
  s.sendJson({ ok: true });
  expect(events).toEqual([{ type: 'standby.promote' }, { ok: true }]);
  expect(s.active).toBe(backup);
});
it('live TCP failure promotes encrypted WS backup and continues application messages', async () => {
  let acceptDirect!: (t: RawTransport) => void;
  const directIncoming = new Promise<RawTransport>((r) => (acceptDirect = r));
  const direct = new DirectListener(acceptDirect, { host: '127.0.0.1' });
  const port = await direct.listen();
  cleanups.push(() => direct.close());
  const left = await connectDirect(`127.0.0.1:${port}`);
  const right = await directIncoming;
  const [a, b] = channels(left, right);
  const relay = new FakeRelay();
  const origin = await relay.start();
  cleanups.push(() => relay.close());
  const identity = generateRelayKeyPair();
  let acceptRelay!: (t: RawTransport) => void;
  const relayIncoming = new Promise<RawTransport>((r) => (acceptRelay = r));
  const host = new RelayHost({
    origin,
    accessKey: relay.accessKey,
    identity,
    onConnection: acceptRelay,
  });
  cleanups.push(() => host.close());
  await host.start();
  const device = new RelayDevice({ origin, hostId: relayHostId(identity.publicKey) });
  cleanups.push(() => device.close());
  const deviceTransport = await device.connect();
  const hostTransport = await relayIncoming;
  const [backupA, backupB] = channels(hostTransport, deviceTransport);
  const first = new Standby({ active: a, standby: backupA });
  const second = new Standby({ active: b, standby: backupB });
  cleanups.push(() => first.close());
  cleanups.push(() => second.close());
  const received = new Promise<unknown>((resolve) =>
    backupB.onJson((v) => {
      if (v && typeof v === 'object' && 'continued' in v) resolve(v);
    })
  );
  a.close();
  expect(first.active).toBe(backupA);
  first.sendJson({ continued: true });
  expect(await received).toEqual({ continued: true });
  expect(second.active).toBe(backupB);
});

it('RelayHost retries with backoff when initial dial fails before relay comes online', async () => {
  const probe = new FakeRelay();
  const origin = await probe.start();
  const port = Number(new URL(origin).port);
  await probe.close();

  const states: string[] = [];
  let onReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    onReady = resolve;
  });
  const host = new RelayHost({
    origin,
    accessKey: probe.accessKey,
    identity: generateRelayKeyPair(),
    onConnection: () => {},
    onState: (state) => {
      states.push(state);
      if (state === 'ready') onReady();
    },
  });
  cleanups.push(() => host.close());

  await expect(host.start()).rejects.toThrow();

  const relay = new FakeRelay({ accessKey: probe.accessKey });
  await relay.start(port);
  cleanups.push(() => relay.close());

  await Promise.race([
    ready,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Never became ready: ${states.join(',')}`)), 3000)
    ),
  ]);
  expect(states.at(-1)).toBe('ready');
});
