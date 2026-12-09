import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RemoteHost } from '../../main/services/remoteHost/server';
import { RemoteStore } from '../../main/services/remoteHost/store';
import {
  connectHost,
  createHostRequester,
  type HostClient,
  pairLocal,
  RemoteRpcError,
} from './host';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function localHost() {
  const dir = mkdtempSync(join(tmpdir(), 'codekiln-mcp-host-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = new RemoteStore({
    file: join(dir, 'vault'),
    name: 'Test CodeKiln',
    secure: {
      available: () => true,
      encrypt: (value) => Buffer.from(value),
      decrypt: (value) => value.toString(),
    },
  });
  const host = new RemoteHost(store, { directPort: 0 });
  cleanup.push(() => host.stop());
  await host.start();
  await host.configureDirect(true, 8799);
  return { host, store };
}

describe('CodeKiln MCP pairing', () => {
  it('matches the local confirmation code, reconnects as the paired device, and preserves read scope', async () => {
    const { host, store } = await localHost();
    const endpoint = await pairLocal(host.beginPairing(), (code) => {
      expect(store.devices).toHaveLength(0);
      expect(code).toBe(host.status().pending?.code);
      host.confirmPairing(host.status().pending?.id ?? '', true);
    });
    expect(store.devices).toMatchObject([{ name: 'CodeKiln MCP', scope: 'read' }]);
    expect(endpoint.port).toBe(host.status().direct.port);
    const client = await connectHost(endpoint);
    cleanup.push(() => client.close());
    await expect(client.request('catalog.get', {})).resolves.toMatchObject({ projects: [] });
    await expect(client.request('sessions.create', {})).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('does not produce credentials after the operator rejects the pairing', async () => {
    const { host, store } = await localHost();
    let verified = false;
    await expect(
      pairLocal(host.beginPairing(), (code) => {
        verified = true;
        expect(code).toBe(host.status().pending?.code);
        host.confirmPairing(host.status().pending?.id ?? '', false);
      })
    ).rejects.toThrow('配对未获确认，请检查 CodeKiln。');
    expect(verified).toBe(true);
    expect(store.devices).toHaveLength(0);
  });
});

describe('CodeKiln MCP host requester', () => {
  it('reconnects once before sending when the cached client is already closed', async () => {
    let connects = 0;
    let firstClosed = false;
    const first: HostClient = {
      request: async () => {
        throw new Error('should not use closed client');
      },
      get closed() {
        return firstClosed;
      },
      close() {
        firstClosed = true;
      },
    };
    const second: HostClient = {
      request: async (method) => ({ method, ok: true }),
      get closed() {
        return false;
      },
      close() {},
    };
    const requester = createHostRequester(async () => {
      connects++;
      return connects === 1 ? first : second;
    });

    firstClosed = true;
    await expect(requester.request('catalog.get', {})).resolves.toEqual({
      method: 'catalog.get',
      ok: true,
    });
    expect(connects).toBe(2);
  });

  it('does not retry a request that fails after being sent on an open client', async () => {
    let connects = 0;
    let calls = 0;
    let isClosed = false;
    const requester = createHostRequester(async () => {
      connects++;
      return {
        request: async () => {
          calls++;
          isClosed = true;
          throw new Error('CodeKiln 连接已关闭，未收到请求回执。');
        },
        get closed() {
          return isClosed;
        },
        close() {
          isClosed = true;
        },
      };
    });

    await expect(requester.request('sessions.create', {})).rejects.toThrow('未收到请求回执');
    expect(connects).toBe(1);
    expect(calls).toBe(1);
  });

  it('deduplicates concurrent reconnects and maps connection failure to NOT_CONNECTED', async () => {
    let connects = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stale: HostClient = {
      request: async () => ({ ok: false }),
      closed: true,
      close() {},
    };
    const fresh: HostClient = {
      request: async (method) => ({ method }),
      closed: false,
      close() {},
    };
    const requester = createHostRequester(async () => {
      connects++;
      if (connects === 1) return stale;
      await gate;
      return fresh;
    });

    const p1 = requester.request('catalog.get', {});
    const p2 = requester.request('sessions.open', { sessionId: 's1' });
    release();
    await expect(Promise.all([p1, p2])).resolves.toEqual([
      { method: 'catalog.get' },
      { method: 'sessions.open' },
    ]);
    expect(connects).toBe(2);

    const failing = createHostRequester(async () => {
      throw new Error('ECONNREFUSED');
    });
    await expect(failing.request('catalog.get', {})).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });
    expect(await failing.request('catalog.get', {}).catch((e) => e)).toBeInstanceOf(RemoteRpcError);
  });
});
