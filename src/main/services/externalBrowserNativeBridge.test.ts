import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalBrowserBridge } from './externalBrowserBridge';

const running: ExternalBrowserBridge[] = [];
const dirs: string[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const bridge of running.splice(0)) await bridge.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const hello = {
  type: 'hello',
  protocol: 1,
  capabilities: ['cdp.session'],
  browser: 'Google Chrome',
};

function endpointFile() {
  const dir = mkdtempSync(join(tmpdir(), 'ck-test-'));
  dirs.push(dir);
  return join(dir, 'discovery', 'endpoint.json');
}

async function startBridge(tcp = false, endpointPath = endpointFile()) {
  const bridge = new ExternalBrowserBridge({
    endpointPath,
    tcp,
    timeoutMs: 150,
    authTimeoutMs: 300,
  });
  running.push(bridge);
  await bridge.start();
  const endpoint = JSON.parse(readFileSync(endpointPath, 'utf8'));
  return { bridge, endpointPath, endpoint };
}

function frame(data: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(data));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
}

async function clientFor(endpoint: { socket?: string; port?: number }) {
  const socket = endpoint.socket
    ? createConnection(endpoint.socket)
    : createConnection(endpoint.port!, '127.0.0.1');
  sockets.push(socket);
  const frames: Array<Record<string, unknown>> = [];
  let buffered = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4) {
      const length = buffered.readUInt32LE();
      if (buffered.length < 4 + length) return;
      frames.push(JSON.parse(buffered.subarray(4, 4 + length).toString('utf8')));
      buffered = buffered.subarray(length + 4);
    }
  });
  await once(socket, 'connect');
  return { socket, frames };
}

async function authenticate(
  client: Awaited<ReturnType<typeof clientFor>>,
  key: string,
  greeting: unknown = hello
): Promise<string> {
  await vi.waitFor(() => expect(client.frames[0]?.type).toBe('challenge'));
  const challenge = client.frames[0]!.challenge;
  const nonce = randomBytes(32).toString('hex');
  const sign = (side: string) =>
    createHmac('sha256', Buffer.from(key, 'hex'))
      .update(`${side}:${challenge}:${nonce}`)
      .digest('hex');
  client.socket.write(
    Buffer.concat([frame({ type: 'auth', nonce, proof: sign('host') }), frame(greeting)])
  );
  return sign('app');
}

describe('ExternalBrowserBridge native-host transport', () => {
  it.skipIf(process.platform === 'win32')(
    'uses a private Unix socket with no user secret',
    async () => {
      const { bridge, endpoint, endpointPath } = await startBridge();
      expect(Object.keys(endpoint)).toEqual(['socket']);
      expect(statSync(dirname(endpoint.socket)).mode & 0o777).toBe(0o700);
      expect(statSync(endpoint.socket).mode & 0o777).toBe(0o600);
      expect(statSync(endpointPath).mode & 0o777).toBe(0o600);
      const { socket, frames } = await clientFor(endpoint);
      await vi.waitFor(() => expect(frames).toEqual([{ type: 'bridge', connected: true }]));
      expect(bridge.isConnected()).toBe(false);
      const message = frame(hello);
      socket.write(message.subarray(0, 2));
      socket.write(message.subarray(2));
      await vi.waitFor(() => expect(bridge.hello()?.browser).toBe('Google Chrome'));
    }
  );

  it('rejects a wrong or missing Windows host proof and rotates it on restart', async () => {
    const { bridge, endpoint, endpointPath } = await startBridge(true);
    const { socket, frames } = await clientFor(endpoint);
    const closed = once(socket, 'close');
    socket.write(frame({ type: 'auth', proof: 'wrong' }));
    await closed;
    expect(frames).toEqual([
      { type: 'challenge', challenge: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
    expect(bridge.isConnected()).toBe(false);
    const idle = await clientFor(endpoint);
    await once(idle.socket, 'close');
    await bridge.stop();
    expect(() => readFileSync(endpointPath, 'utf8')).toThrow();
    const restarted = await startBridge(true, endpointPath);
    expect(restarted.endpoint.proof).not.toEqual(endpoint.proof);
  });

  it('answers framed requests, rejects work on disconnect, and does not replay it', async () => {
    const { bridge, endpoint } = await startBridge(true);
    const connect = async () => {
      const client = await clientFor(endpoint);
      const appProof = await authenticate(client, endpoint.proof);
      await vi.waitFor(() => expect(bridge.isConnected()).toBe(true));
      expect(client.frames[1]).toEqual({ type: 'bridge', connected: true, proof: appProof });
      return client;
    };
    const first = await connect();
    const result = bridge.send('tabs.list', {});
    await vi.waitFor(() => expect(first.frames[2]?.method).toBe('tabs.list'));
    first.socket.write(frame({ id: first.frames[2]!.id, result: ['tab'] }));
    await expect(result).resolves.toEqual(['tab']);
    const pending = expect(bridge.send('cdp', { tabId: 7 })).rejects.toThrow(/disconnected/);
    first.socket.destroy();
    await pending;
    const second = await connect();
    expect(second.frames).toHaveLength(2);
  });

  it('rejects incompatible greetings and oversized outbound messages', async () => {
    const { bridge, endpoint } = await startBridge(true);
    const bad = await clientFor(endpoint);
    const closed = once(bad.socket, 'close');
    await authenticate(bad, endpoint.proof, { ...hello, protocol: 99 });
    await closed;
    expect(bridge.hello()).toBeNull();
    const good = await clientFor(endpoint);
    await authenticate(good, endpoint.proof);
    await vi.waitFor(() => expect(bridge.isConnected()).toBe(true));
    await expect(bridge.send('cdp', { text: 'a'.repeat(1024 * 1024) })).rejects.toThrow(
      /too large/
    );
    await expect(bridge.send('cdp', {})).rejects.toThrow(/did not answer/);
  });
});
