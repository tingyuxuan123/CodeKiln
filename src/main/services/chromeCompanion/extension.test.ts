import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { ChromeCompanionBridge } from './bridge';

function event<T>() {
  const handlers = new Set<(v: T) => void>();
  return {
    addListener: (f: (v: T) => void) => handlers.add(f),
    fire: (v: T) => {
      for (const f of handlers) f(v);
    },
  };
}
const extensionId = 'abcdefghijklmnopabcdefghijklmnop';
const origin = `chrome-extension://${extensionId}`;
const session = {
  sessionId: 'test',
  generation: 'g',
  status: 'idle',
  createdAt: 1,
  assistantName: '助手',
  providerId: 'p',
  modelId: 'm',
};
const model = { providerId: 'p', modelId: 'm', providerName: 'P', modelName: 'M' };
const dir = mkdtempSync(join(tmpdir(), 'companion-mv3-'));
const bridge = new ChromeCompanionBridge({
  tokenPath: join(dir, 'token'),
  ports: [0],
  getAuthPayload: () => ({ hostName: 'test', models: [model] }),
});
afterEach(async () => {
  await bridge.stop();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('pairs the actual background over loopback, single-flights prompts and restores a Worker snapshot on reconnect', async () => {
  let creates = 0,
    prompts = 0,
    reloads = 0;
  const port = await bridge.start();
  bridge.setRequestHandler(async (method) => {
    if (method === 'session.list') return { sessions: creates ? [session] : [] };
    if (method === 'session.snapshot') {
      reloads++;
      return {
        ...session,
        seq: 7,
        baseIndex: 15,
        messages: [{ role: 'assistant', content: [{ type: 'text', text: 'restored' }] }],
        pendingApprovals: [],
        pendingAsks: [],
      };
    }
    if (method === 'session.create') {
      creates++;
      return session;
    }
    if (method === 'session.prompt') {
      prompts++;
      return { accepted: true, sessionId: 'test' };
    }
    throw new Error('unexpected method');
  });
  const settings = {
    token: bridge.pairingToken(),
    assistantName: '小满',
    avatarEmoji: '',
    autoAdoptCurrentTab: true,
  };
  const storage: Record<string, unknown> = { codekilnCompanionSettings: settings };
  const area = {
    get: async () => storage,
    set: async (patch: Record<string, unknown>) => Object.assign(storage, patch),
    remove: async (k: string) => {
      delete storage[k];
    },
  };
  const onConnect = event<unknown>(),
    onMessage = event<unknown>(),
    posts: unknown[] = [];
  const chrome = {
    runtime: {
      id: extensionId,
      getURL: (file: string) => `${origin}/${file}`,
      onConnect,
      onMessage: event(),
    },
    sidePanel: { setPanelBehavior: async () => {} },
    storage: { local: area, session: area },
    debugger: { onDetach: event() },
    tabs: {
      query: async () => [],
      onCreated: event(),
      onUpdated: event(),
      onRemoved: event(),
      onActivated: event(),
    },
    tabGroups: { onRemoved: event() },
  };
  vi.stubGlobal('chrome', chrome);
  vi.stubGlobal(
    'WebSocket',
    class extends WebSocket {
      constructor() {
        super(`ws://127.0.0.1:${port}`, { origin });
      }
    }
  );
  // Load the MV3 entry for its event registrations without merging Chrome ambient types
  // into the Main TS project. The extension is checked by chrome:typecheck independently.
  await vi.importActual('../../../../packages/chrome-companion/src/background/index.ts');
  onConnect.fire({
    name: 'codekiln-sidepanel',
    sender: { id: extensionId, url: `${origin}/sidepanel.html` },
    onMessage,
    onDisconnect: event(),
    postMessage: (m: unknown) => posts.push(m),
  });
  await vi.waitFor(
    () =>
      expect(posts).toContainEqual(
        expect.objectContaining({
          type: 'state',
          state: expect.objectContaining({ connection: 'connected' }),
        })
      ),
    { timeout: 3000 }
  );
  for (const requestId of ['a', 'b'])
    onMessage.fire({ type: 'send_prompt', requestId, text: 'hello' });
  await vi.waitFor(() =>
    expect(posts).toContainEqual({ type: 'prompt_result', requestId: 'a', ok: true })
  );
  expect(creates).toBe(1);
  expect(prompts).toBe(1);
  expect(JSON.stringify(posts)).not.toContain(settings.token);
  onMessage.fire({ type: 'reconnect' });
  await vi.waitFor(
    () =>
      expect(posts).toContainEqual(
        expect.objectContaining({
          type: 'state',
          state: expect.objectContaining({
            baseIndex: 15,
            messages: [{ role: 'assistant', content: [{ type: 'text', text: 'restored' }] }],
          }),
        })
      ),
    { timeout: 3000 }
  );
  expect(reloads).toBe(1);
  expect(prompts).toBe(1);
  onMessage.fire({ type: 'save_settings', patch: { token: '' } });
  await vi.waitFor(() => expect(bridge.isConnected()).toBe(false));
});
