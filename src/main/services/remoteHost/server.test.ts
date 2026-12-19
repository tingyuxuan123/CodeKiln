import { mkdtempSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import {
  Channel,
  connectDirect,
  decodePairingCode,
  generateKeyPair,
  NoiseHandshake,
  type NoiseKeyPair,
  type ProtocolMessage,
  parseMessage,
} from '@enso/remote';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateRemoteCatalog } from './catalog';
import { RemoteHost } from './server';
import { RemoteStore } from './store';

vi.mock('node:os', async (load) => {
  const os = await load<typeof import('node:os')>();
  return { ...os, networkInterfaces: vi.fn(os.networkInterfaces) };
});

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function host(options: ConstructorParameters<typeof RemoteHost>[1] = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'remote-host-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = new RemoteStore({
    file: path.join(dir, 'vault'),
    name: '测试电脑',
    secure: {
      available: () => true,
      encrypt: (s) => Buffer.from(s),
      decrypt: (b) => b.toString(),
    },
  });
  store.setDirect(false, 8799);
  const server = new RemoteHost(store, { directPort: 0, ...options });
  cleanup.push(() => server.stop());
  await server.start();
  return { server, store };
}

async function client(
  server: RemoteHost,
  key: NoiseKeyPair,
  pairing?: ReturnType<typeof decodePairingCode>
) {
  const transport = await connectDirect(`127.0.0.1:${server.status().direct.port}`);
  const handshake = new NoiseHandshake({
    role: 'initiator',
    staticKey: key,
    remoteStatic: server.store.noiseKey.publicKey,
    ...(pairing ? { psk: pairing.psk } : {}),
  });
  const response = new Promise<Uint8Array>((resolve) => {
    const off = transport.onMessage((data) => {
      off();
      resolve(data);
    });
  });
  transport.send(
    Buffer.concat([
      Buffer.from([pairing ? 2 : 1]),
      ...(pairing ? [pairing.id] : []),
      handshake.writeMessage(Buffer.from(JSON.stringify({ name: '手机', model: 'Pixel' }))),
    ])
  );
  handshake.readMessage(await response);
  const channel = new Channel({ transport, ...handshake.split() });
  cleanup.push(() => channel.close());
  const messages: ProtocolMessage[] = [];
  const listeners = new Set<() => void>();
  channel.onJson((value) => {
    messages.push(parseMessage(value));
    for (const listener of listeners) listener();
  });
  const wait = (
    predicate: (value: ProtocolMessage) => boolean,
    after = 0
  ): Promise<ProtocolMessage> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        listeners.delete(check);
        reject(new Error('Expected protocol message was not delivered'));
      }, 2000);
      const check = () => {
        const message = messages.slice(after).find(predicate);
        if (message) {
          clearTimeout(timer);
          listeners.delete(check);
          resolve(message);
        }
      };
      listeners.add(check);
      check();
    });
  return { channel, messages, wait };
}
async function paired(server: RemoteHost) {
  await server.configureDirect(true, 8799);
  const key = generateKeyPair();
  const conn = await client(server, key, decodePairingCode(server.beginPairing()));
  await conn.wait((m) => m.type === 'evt' && m.event === 'pair.pending');
  server.confirmPairing(server.status().pending?.id ?? '', true);
  await conn.wait((m) => m.type === 'evt' && m.event === 'pair.result');
  conn.channel.sendJson({
    type: 'hello',
    minVersion: 1,
    maxVersion: 1,
    features: ['rpc', 'bytes', 'resume', 'standby'],
  });
  const welcome = await conn.wait((m) => m.type === 'welcome');
  if (welcome.type !== 'welcome') throw new Error('Missing welcome');
  return { ...conn, key, token: welcome.token };
}

describe('远程 Host 授权边界', () => {
  it('未开启任何可用通道时拒绝生成不可达配对码', async () => {
    const { server } = await host();
    expect(() => server.beginPairing()).toThrow();
    expect(server.status().pairing).toBeUndefined();
  });

  it('状态永不投影 Noise 私钥和中继 access key', async () => {
    const { server, store } = await host();
    const secret = `krk_${Buffer.alloc(32, 4).toString('base64url')}`;
    store.setRelay(`https://example.com#key=${secret}`);
    const status = JSON.stringify(server.status());
    expect(status).not.toContain(secret);
    expect(status).not.toContain(Buffer.from(store.noiseKey.privateKey).toString('base64url'));
  });

  it('真实 TCP 配对必须人工确认，拒绝后不持久化设备', async () => {
    const { server, store } = await host();
    await server.configureDirect(true, 8799);
    const pairing = decodePairingCode(server.beginPairing());
    const transport = await connectDirect(`127.0.0.1:${server.status().direct.port}`);
    cleanup.push(() => transport.close());
    const noise = new NoiseHandshake({
      role: 'initiator',
      staticKey: generateKeyPair(),
      remoteStatic: pairing.hostKey,
      psk: pairing.psk,
    });
    const response = new Promise<Uint8Array>((resolve) => {
      const off = transport.onMessage((bytes) => {
        off();
        resolve(bytes);
      });
    });
    transport.send(
      Buffer.concat([
        Buffer.from([2]),
        pairing.id,
        noise.writeMessage(Buffer.from(JSON.stringify({ name: '手机', model: 'Pixel' }))),
      ])
    );
    noise.readMessage(await response);
    const channel = new Channel({ transport, ...noise.split() });
    cleanup.push(() => channel.close());
    const pending = await new Promise<unknown>((resolve) => channel.onJson(resolve));
    expect(pending).toMatchObject({ type: 'evt', event: 'pair.pending' });
    expect(store.devices).toHaveLength(0);
    const candidate = server.status().pending;
    expect(candidate?.code).toMatch(/^\d{6}$/);
    const result = new Promise<unknown>((resolve) => channel.onJson(resolve));
    server.confirmPairing(candidate?.id ?? '', false);
    expect(await result).toMatchObject({ type: 'evt', event: 'pair.result', data: { ok: false } });
    expect(store.devices).toHaveLength(0);
  });

  it('断线 Resume 重发相同 request id 不会重复执行命令', async () => {
    let calls = 0;
    const { server } = await host({
      dispatch: async (request) => {
        const message = parseMessage(request);
        if (message.type !== 'req') throw new Error('Not a request');
        calls++;
        return { type: 'res', id: message.id, ok: true, result: { accepted: true } };
      },
    });
    const first = await paired(server);
    first.channel.sendJson({ type: 'req', id: 'once', method: 'host.info', params: {} });
    const response = await first.wait((m) => m.type === 'res');
    expect(response).toMatchObject({ ok: true, seq: 1 });
    first.channel.close();
    const next = await client(server, first.key);
    next.channel.sendJson({
      type: 'hello',
      minVersion: 1,
      maxVersion: 1,
      features: ['resume'],
      resume: { token: first.token, seq: 0 },
    });
    expect(await next.wait((m) => m.type === 'welcome')).toMatchObject({ resumed: true });
    await next.wait((m) => m.type === 'res' && m.id === 'once');
    next.channel.sendJson({ type: 'req', id: 'once', method: 'host.info', params: {} });
    await next.wait((m) => m.type === 'res' && m.id === 'once', next.messages.length);
    expect(calls).toBe(1);
  });

  it('不会让小回执越过较大的目录事件，连接与重放均按 seq 顺序交付', async () => {
    const catalog = {
      catalog: [
        { id: 'new', projectId: 'p', title: 'a'.repeat(1700), projectName: 'P', status: 'idle' },
      ],
      projects: [],
      providers: [],
      projectPaths: [],
      theme: 'system',
    };
    cleanup.push(() => updateRemoteCatalog({ ...catalog, catalog: [] }));
    const { server } = await host({
      dispatch: async (request) => {
        const message = parseMessage(request);
        if (message.type !== 'req') throw new Error('Not a request');
        updateRemoteCatalog(catalog);
        return { type: 'res', id: message.id, ok: true, result: { accepted: true } };
      },
    });
    const initial = await paired(server);
    initial.channel.sendJson({ type: 'req', id: 'create', method: 'sessions.create', params: {} });
    const assertOrder = async (conn: Awaited<ReturnType<typeof client>>) => {
      await conn.wait((message) => message.type === 'evt' && message.event === 'catalog.updated');
      await conn.wait((message) => message.type === 'res' && message.id === 'create');
      expect(
        conn.messages.flatMap((message) =>
          'seq' in message && message.seq !== undefined ? [message.seq] : []
        )
      ).toEqual([1, 2]);
    };
    await assertOrder(initial);
    initial.channel.close();
    const resumed = await client(server, initial.key);
    resumed.channel.sendJson({
      type: 'hello',
      minVersion: 1,
      maxVersion: 1,
      features: ['resume'],
      resume: { token: initial.token, seq: 0 },
    });
    expect(await resumed.wait((message) => message.type === 'welcome')).toMatchObject({
      resumed: true,
    });
    await assertOrder(resumed);
  });

  it('二进制响应先交付流描述，Resume 后仍可重新取得相同字节', async () => {
    let calls = 0;
    const data = Buffer.from('binary payload');
    const { server } = await host({
      dispatch: async (request, context) => {
        const message = parseMessage(request);
        if (message.type !== 'req') throw new Error('Not a request');
        calls++;
        context.stream(7, data);
        return {
          type: 'res',
          id: message.id,
          ok: true,
          result: { streamId: 7, size: data.length },
        };
      },
    });
    const first = await paired(server);
    first.channel.sendJson({ type: 'req', id: 'bytes', method: 'files.read', params: {} });
    expect(
      await first.wait((m) => m.type === 'evt' && m.event === 'response.stream')
    ).toMatchObject({ data: { id: 'bytes', streamId: 7, size: data.length } });
    await first.wait((m) => m.type === 'res' && m.id === 'bytes');
    first.channel.close();
    const next = await client(server, first.key);
    const received = new Promise<Uint8Array>((resolve) =>
      next.channel.onBytes((event) => {
        if (event.streamId === 7 && event.final) resolve(event.data);
      })
    );
    next.channel.sendJson({
      type: 'hello',
      minVersion: 1,
      maxVersion: 1,
      features: ['resume'],
      resume: { token: first.token, seq: 0 },
    });
    await next.wait((m) => m.type === 'welcome');
    expect(Buffer.from(await received)).toEqual(data);
    expect(calls).toBe(1);
    // Once ACKed, a subsequent Resume must NOT replay the old stream bytes again.
    next.channel.sendJson({ type: 'ack', seq: 2 });
    await new Promise((r) => setTimeout(r, 30));
    next.channel.close();
    const third = await client(server, first.key);
    let unexpectedBytes = 0;
    third.channel.onBytes(() => {
      unexpectedBytes++;
    });
    third.channel.sendJson({
      type: 'hello',
      minVersion: 1,
      maxVersion: 1,
      features: ['resume'],
      resume: { token: first.token, seq: 2 },
    });
    await third.wait((m) => m.type === 'welcome');
    await new Promise((r) => setTimeout(r, 50));
    expect(unexpectedBytes).toBe(0);
  });

  it('RPC 业务错误经 RemoteHost 原样透传，不会被覆盖为 INTERNAL', async () => {
    const { server } = await host({
      dispatch: async (request) => {
        const message = parseMessage(request);
        if (message.type !== 'req') throw new Error('Not a request');
        return {
          type: 'res',
          id: message.id,
          ok: false,
          error: { code: 'FORBIDDEN', message: 'Operate scope required' },
        };
      },
    });
    const conn = await paired(server);
    conn.channel.sendJson({ type: 'req', id: 'err1', method: 'sessions.abort', params: {} });
    const response = await conn.wait((m) => m.type === 'res' && m.id === 'err1');
    expect(response).toMatchObject({
      type: 'res',
      id: 'err1',
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Operate scope required' },
    });
  });

  it('standby promote 命中 outbox 缺口时下发 resync 并将 seq 重置为 1', async () => {
    const { server } = await host();
    const first = await paired(server);
    const second = await client(server, first.key);
    second.channel.sendJson({
      type: 'hello',
      minVersion: 1,
      maxVersion: 1,
      features: ['resume', 'standby'],
      resume: { token: first.token, seq: 0 },
    });
    await second.wait((m) => m.type === 'welcome');
    await second.wait(
      (m) =>
        m.type === 'evt' &&
        m.event === 'connection.state' &&
        (m.data as { role?: string }).role === 'standby'
    );

    // 只固定网卡快照：Windows 全量并发下枚举 4400 次网卡耗时超过 30 秒。
    // 保留真实 TCP、加密帧、序列号与未 ACK 的 Outbox 溢出。
    vi.mocked(networkInterfaces).mockReturnValue(networkInterfaces());
    cleanup.push(() => {
      vi.mocked(networkInterfaces).mockReset();
    });
    // 超过 Outbox 4096 条上限且未 ACK，制造 replay(0) 缺口（分批让出事件循环避免触发 Channel 单帧队列上限）
    for (let batch = 0; batch < 11; batch++) {
      for (let i = 0; i < 400; i++) server.addressesChanged();
      await new Promise((r) => setTimeout(r, 10));
    }

    const beforePromote = second.messages.length;
    second.channel.sendJson({ type: 'standby.promote' });
    await second.wait((m) => m.type === 'resync', beforePromote);

    const afterResync = second.messages.length;
    server.addressesChanged();
    const nextEvt = await second.wait(
      (m) => m.type === 'evt' && m.event === 'host.addresses',
      afterResync
    );
    expect(nextEvt.type).toBe('evt');
    if (nextEvt.type === 'evt') expect(nextEvt.seq).toBe(1);
  });
});
