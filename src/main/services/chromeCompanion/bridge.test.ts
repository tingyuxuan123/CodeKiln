import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createChannel, hello, parseHello } from '../../../shared/chromeCompanion/channel';
import { CHROME_COMPANION_PROTOCOL } from '../../../shared/chromeCompanion/protocol';
import { ChromeCompanionBridge, readOrCreateCompanionToken } from './bridge';

const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

function connectWs(port: number, origin?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
      ...(origin !== undefined ? { headers: { origin } } : {}),
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextFrame(ws: WebSocket): Promise<ArrayBuffer> {
  ws.binaryType = 'arraybuffer';
  return new Promise((resolve, reject) => {
    const closed = () => reject(new Error('socket closed'));
    ws.once('message', (data) => {
      ws.off('close', closed);
      if (data instanceof ArrayBuffer) resolve(data);
      else reject(new Error('expected binary'));
    });
    ws.once('close', closed);
  });
}

async function handshake(ws: WebSocket, token: string) {
  const client = hello();
  const response = new Promise<unknown>((resolve) =>
    ws.once('message', (data) => resolve(JSON.parse(data.toString())))
  );
  ws.send(JSON.stringify(client));
  const server = parseHello(await response);
  if (!server) throw new Error('invalid hello');
  const channel = await createChannel('extension', token, EXT_ORIGIN, client, server);
  const send = async (value: unknown) => ws.send(await channel.seal(value));
  const read = async () => channel.open(await nextFrame(ws));
  const auth = read();
  await send({ type: 'auth', assistantName: '小满' });
  return { send, read, auth: await auth };
}

describe('ChromeCompanionBridge', () => {
  const dirs: string[] = [];
  const bridges: ChromeCompanionBridge[] = [];

  const tempDir = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codekiln-chrome-bridge-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    for (const bridge of bridges.splice(0)) {
      await bridge.stop();
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists a 64-char hex token with 0600 permissions and reuses it across restarts', () => {
    const tokenPath = path.join(tempDir(), 'token');
    const first = readOrCreateCompanionToken(tokenPath);
    if (process.platform !== 'win32') chmodSync(tokenPath, 0o644);
    const second = readOrCreateCompanionToken(tokenPath);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
    if (process.platform !== 'win32') {
      expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    }
  });

  it('never broadcasts the pairing token and rejects a legacy bearer handshake', async () => {
    const bridge = new ChromeCompanionBridge({
      tokenPath: path.join(tempDir(), 'token'),
      ports: [0],
    });
    bridges.push(bridge);
    const port = await bridge.start();
    expect(bridge.status()).not.toHaveProperty('token');
    const ws = await connectWs(port, EXT_ORIGIN);
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    ws.send(JSON.stringify({ type: 'auth', token: bridge.pairingToken(), protocol: 1 }));
    await closed;
    expect(bridge.isConnected()).toBe(false);
  });

  it('rejects non-extension HTTP origins at WebSocket upgrade (CSWSH protection)', async () => {
    const bridge = new ChromeCompanionBridge({
      tokenPath: path.join(tempDir(), 'token'),
      ports: [0],
    });
    bridges.push(bridge);
    const port = await bridge.start();

    await expect(connectWs(port, 'https://evil.example')).rejects.toThrow(/403/);
    await expect(connectWs(port, 'http://127.0.0.1:3000')).rejects.toThrow(/403/);
    await expect(connectWs(port)).rejects.toThrow(/403/);
  });

  it('authenticates chrome-extension clients with valid token and handles bidirectional RPC', async () => {
    const bridge = new ChromeCompanionBridge({
      tokenPath: path.join(tempDir(), 'token'),
      ports: [0],
      getAuthPayload: async () => ({
        hostName: 'CodeKiln Test',
        defaultModel: { providerId: 'openai', modelId: 'gpt-5' },
        models: [
          {
            providerId: 'openai',
            providerName: 'OpenAI',
            modelId: 'gpt-5',
            modelName: 'GPT-5',
          },
        ],
      }),
    });
    bridges.push(bridge);
    bridge.setRequestHandler(async (method, params) => {
      if (method === 'session.list') return { echo: params.tag ?? 'ok' };
      throw new Error(`unexpected ${method}`);
    });
    const port = await bridge.start();
    expect(bridge.status().listening).toBe(true);
    expect(bridge.status().connected).toBe(false);

    const ws = await connectWs(port, EXT_ORIGIN);
    const { read, send, auth: authReply } = await handshake(ws, bridge.pairingToken());
    expect(authReply).toMatchObject({
      type: 'auth_result',
      ok: true,
      protocol: CHROME_COMPANION_PROTOCOL,
      hostName: 'CodeKiln Test',
    });
    expect(bridge.status().connected).toBe(true);

    // Extension -> Main RPC
    const reqReplyPromise = read();
    await send({
      type: 'req',
      id: 'r1',
      method: 'session.list',
      params: {},
    });
    expect(await reqReplyPromise).toEqual({
      type: 'res',
      id: 'r1',
      ok: true,
      result: { echo: 'ok' },
    });

    // Main -> Extension browser RPC
    bridge.setTurn('t1');
    const browserReqPromise = read();
    const callPromise = bridge.callBrowser('tabs.list', {});
    const browserReq = await browserReqPromise;
    expect(browserReq).toMatchObject({ type: 'browser_req', method: 'tabs.list', turnId: 't1' });
    if (!browserReq || typeof browserReq !== 'object' || !('id' in browserReq))
      throw new Error('missing id');
    await send({
      type: 'browser_res',
      id: browserReq.id,
      ok: true,
      result: { tabs: [] },
    });
    expect(await callPromise).toEqual({ tabs: [] });
    const signal = new AbortController();
    const sent = read();
    const cancel = bridge.callBrowser('tabs.list', {}, signal.signal);
    const request = await sent;
    const cancelled = read();
    signal.abort();
    await expect(cancel).rejects.toThrow();
    expect(await cancelled).toMatchObject({
      type: 'browser_cancel',
      id: Reflect.get(Object(request), 'id'),
    });

    // Token regeneration rotates secret and disconnects active socket
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    const oldToken = bridge.pairingToken();
    const newToken = bridge.regenerateToken();
    expect(newToken).not.toBe(oldToken);
    expect(newToken).toMatch(/^[0-9a-f]{64}$/);
    await closed;
    expect(bridge.status().connected).toBe(false);
  });

  it('rejects wrong tokens and closes socket', async () => {
    const bridge = new ChromeCompanionBridge({
      tokenPath: path.join(tempDir(), 'token'),
      ports: [0],
    });
    bridges.push(bridge);
    const port = await bridge.start();
    const ws = await connectWs(port, EXT_ORIGIN);
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    await expect(handshake(ws, '0'.repeat(64))).rejects.toThrow();
    await closed;
    expect(bridge.status().connected).toBe(false);
  });
});
