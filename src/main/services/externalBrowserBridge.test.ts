import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { ExternalBrowserBridge, readOrCreatePairingToken } from './externalBrowserBridge';

const dir = () => mkdtempSync(join(tmpdir(), 'codekiln-bridge-'));

let running: ExternalBrowserBridge[] = [];

afterEach(async () => {
  for (const bridge of running) await bridge.stop();
  running = [];
});

async function startBridge(options?: { timeoutMs?: number }) {
  const tokenPath = join(dir(), 'browser-bridge-token');
  const bridge = new ExternalBrowserBridge({
    tokenPath,
    ports: [0],
    ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  running.push(bridge);
  const port = await bridge.start();
  return { bridge, port, token: bridge.pairingToken() };
}

/** 连上并通过配对；返回客户端，此时它已经收过 {type:'bridge'}。 */
async function pair(port: number, token: string): Promise<WebSocket> {
  const client = new WebSocket(`ws://127.0.0.1:${port}/`);
  await new Promise<void>((resolve, reject) => {
    client.once('open', () => resolve());
    client.once('error', reject);
  });
  const accepted = new Promise<boolean>((resolve) => {
    client.once('message', (data) => {
      const parsed = JSON.parse(data.toString()) as { type?: string; connected?: boolean };
      resolve(parsed.type === 'bridge' && parsed.connected === true);
    });
    client.once('close', () => resolve(false));
  });
  client.send(JSON.stringify({ type: 'auth', token }));
  expect(await accepted).toBe(true);
  return client;
}

describe('readOrCreatePairingToken', () => {
  it('writes a 32 byte hex token only its owner can read', () => {
    const path = join(dir(), 'nested', 'browser-bridge-token');
    const token = readOrCreatePairingToken(path);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('keeps the token across restarts, so the user pairs once', () => {
    const path = join(dir(), 'browser-bridge-token');
    expect(readOrCreatePairingToken(path)).toBe(readOrCreatePairingToken(path));
  });
});

describe('ExternalBrowserBridge', () => {
  it('refuses a connection without the right pairing token', async () => {
    const { port } = await startBridge();
    const client = new WebSocket(`ws://127.0.0.1:${port}/`);
    await new Promise<void>((resolve) => client.once('open', () => resolve()));
    const code = await new Promise<number>((resolve) => {
      client.once('close', (value) => resolve(value));
      client.send(JSON.stringify({ type: 'auth', token: 'b'.repeat(64) }));
    });
    expect(code).toBe(4403);
  });

  it('refuses a first frame that is not an auth frame', async () => {
    const { port } = await startBridge();
    const client = new WebSocket(`ws://127.0.0.1:${port}/`);
    await new Promise<void>((resolve) => client.once('open', () => resolve()));
    const code = await new Promise<number>((resolve) => {
      client.once('close', (value) => resolve(value));
      client.send(JSON.stringify({ id: 'r1', method: 'tabs.list', params: {} }));
    });
    expect(code).toBe(4403);
  });

  it('accepts the token and reports the connection to listeners', async () => {
    const { bridge, port, token } = await startBridge();
    const seen: boolean[] = [];
    bridge.onConnectionChange((connected) => seen.push(connected));
    const client = await pair(port, token);
    expect(bridge.isConnected()).toBe(true);
    expect(seen).toEqual([true]);
    client.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bridge.isConnected()).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('answers a request with what the extension reported', async () => {
    const { bridge, port, token } = await startBridge();
    const client = await pair(port, token);
    client.on('message', (data) => {
      const request = JSON.parse(data.toString()) as { id: string; method: string };
      client.send(JSON.stringify({ id: request.id, result: { echo: request.method } }));
    });
    await expect(bridge.send('tabs.list', {})).resolves.toEqual({ echo: 'tabs.list' });
  });

  it('turns an error frame into a rejection', async () => {
    const { bridge, port, token } = await startBridge();
    const client = await pair(port, token);
    client.on('message', (data) => {
      const request = JSON.parse(data.toString()) as { id: string };
      client.send(JSON.stringify({ id: request.id, error: 'Unknown method nope' }));
    });
    await expect(bridge.send('nope', {})).rejects.toThrow(/Unknown method nope/);
  });

  it('rejects what was in flight when the browser disconnects', async () => {
    const { bridge, port, token } = await startBridge();
    const client = await pair(port, token);
    const inFlight = bridge.send('cdp', { tabId: 7 });
    client.close();
    await expect(inFlight).rejects.toThrow(/disconnected/);
  });

  it('gives up on a request the extension never answers', async () => {
    const { bridge, port, token } = await startBridge({ timeoutMs: 60 });
    await pair(port, token);
    await expect(bridge.send('cdp', { tabId: 7 })).rejects.toThrow(/did not answer/);
  });

  it('keeps the hello and drops a connection speaking another protocol', async () => {
    const { bridge, port, token } = await startBridge();
    const client = await pair(port, token);
    client.send(
      JSON.stringify({
        type: 'hello',
        protocol: 1,
        capabilities: ['cdp.session'],
        browser: 'Google Chrome',
        engine: 'Chromium 140',
        version: '0.2.1',
        fileAccess: false,
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bridge.hello()?.browser).toBe('Google Chrome');
    const closed = new Promise<number>((resolve) => client.once('close', (code) => resolve(code)));
    client.send(JSON.stringify({ type: 'hello', protocol: 99, capabilities: [] }));
    expect(await closed).toBe(4426);
    expect(bridge.hello()).toBeNull();
  });
});
