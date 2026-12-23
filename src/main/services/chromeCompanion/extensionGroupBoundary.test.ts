import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { ChromeCompanionBridge } from './bridge';

function event<T>() {
  const handlers = new Set<(v: T) => void>();
  return {
    addListener: (f: (v: T) => void) => handlers.add(f),
    removeListener: (f: (v: T) => void) => handlers.delete(f),
    fire: (v: T) => {
      for (const f of handlers) f(v);
    },
  };
}

const extensionId = 'abcdefghijklmnopabcdefghijklmnop';
const origin = `chrome-extension://${extensionId}`;

interface MockTab {
  id: number;
  windowId: number;
  groupId: number;
  url: string;
  title: string;
  active: boolean;
  status: string;
  index: number;
}

it('never moves or mutates the user tab when sharing current page; creates a group-owned copy instead', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'companion-group-boundary-'));
  const bridge = new ChromeCompanionBridge({
    tokenPath: join(dir, 'token'),
    ports: [0],
    getAuthPayload: () => ({
      hostName: 'test',
      models: [{ providerId: 'p', modelId: 'm', providerName: 'P', modelName: 'M' }],
    }),
  });
  try {
    const port = await bridge.start();
    const promptCalls: Record<string, unknown>[] = [];
    bridge.setRequestHandler(async (method, params) => {
      if (method === 'session.list') return { sessions: [] };
      if (method === 'session.create')
        return {
          sessionId: 's-boundary',
          generation: 'g1',
          status: 'idle',
          createdAt: 1,
          assistantName: '小满',
          providerId: 'p',
          modelId: 'm',
        };
      if (method === 'session.prompt') {
        promptCalls.push(params as Record<string, unknown>);
        return { accepted: true, sessionId: 's-boundary' };
      }
      if (method === 'session.close' || method === 'session.snapshot') return {};
      throw new Error(`unexpected method ${method}`);
    });

    const tabs: MockTab[] = [
      {
        id: 101,
        windowId: 1,
        groupId: -1,
        url: 'https://user-current.test/docs?keep=1',
        title: '用户正在看的文档',
        active: true,
        status: 'complete',
        index: 0,
      },
      {
        id: 102,
        windowId: 1,
        groupId: 77,
        url: 'https://user-group.test/page',
        title: '用户自己分组里的页面',
        active: false,
        status: 'complete',
        index: 1,
      },
    ];
    let nextId = 500;
    const groupCalls: { tabIds: number[]; groupId?: number }[] = [];
    const updateCalls: number[] = [];
    const removeCalls: number[] = [];
    const createCalls: { url?: string; active?: boolean }[] = [];
    const getTab = (id: number) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) throw new Error(`missing tab ${id}`);
      return tab;
    };
    const areaFor = (store: Record<string, unknown>) => ({
      get: async (key?: string | string[] | Record<string, unknown>) => {
        if (typeof key === 'string') return { [key]: store[key] };
        return { ...store };
      },
      set: async (patch: Record<string, unknown>) => {
        Object.assign(store, patch);
      },
      remove: async (key: string) => {
        delete store[key];
      },
    });
    const localStore: Record<string, unknown> = {
      codekilnCompanionSettings: {
        token: bridge.pairingToken(),
        assistantName: '小满',
        avatarEmoji: '✨',
        autoAdoptCurrentTab: true,
      },
    };
    const sessionStore: Record<string, unknown> = {};
    const onConnect = event<unknown>(),
      onMessage = event<unknown>();
    const posts: Record<string, unknown>[] = [];
    const chrome = {
      runtime: {
        id: extensionId,
        getURL: (file: string) => `${origin}/${file}`,
        onConnect,
        onMessage: event(),
      },
      sidePanel: { setPanelBehavior: async () => {} },
      storage: {
        local: { ...areaFor(localStore), setAccessLevel: async () => {} },
        session: areaFor(sessionStore),
      },
      debugger: { onDetach: event() },
      scripting: { executeScript: async () => [] },
      tabs: {
        query: async (q: { active?: boolean; currentWindow?: boolean; groupId?: number }) =>
          tabs
            .filter(
              (t) =>
                (q.active === undefined || t.active === q.active) &&
                (q.currentWindow === undefined || !q.currentWindow || t.windowId === 1) &&
                (q.groupId === undefined || t.groupId === q.groupId)
            )
            .map((t) => ({ ...t })),
        get: async (id: number) => ({ ...getTab(id) }),
        create: async ({ url, active = true }: { url?: string; active?: boolean }) => {
          createCalls.push({ url, active });
          if (active) for (const t of tabs) t.active = false;
          const tab: MockTab = {
            id: nextId++,
            windowId: 1,
            groupId: -1,
            url: url ?? 'about:blank',
            title: '',
            active,
            status: 'complete',
            index: tabs.length,
          };
          tabs.push(tab);
          return { ...tab };
        },
        group: async ({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) => {
          groupCalls.push({ tabIds: [...tabIds], groupId });
          const target = groupId ?? 900;
          for (const id of tabIds) getTab(id).groupId = target;
          return target;
        },
        update: async (id: number, patch: Partial<MockTab>) => {
          updateCalls.push(id);
          Object.assign(getTab(id), patch);
          return { ...getTab(id) };
        },
        remove: async (id: number) => {
          removeCalls.push(id);
        },
        sendMessage: async () => ({ ok: true }),
        onCreated: event(),
        onUpdated: event(),
        onRemoved: event(),
        onActivated: event(),
      },
      tabGroups: {
        TAB_GROUP_ID_NONE: -1,
        get: async (id: number) => ({ id, windowId: 1, title: '小满' }),
        update: async () => ({}),
        onRemoved: event(),
      },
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
    await vi.importActual('../../../../packages/chrome-companion/src/background/index.ts');
    onConnect.fire({
      name: 'codekiln-sidepanel',
      sender: { id: extensionId, url: `${origin}/sidepanel.html` },
      onMessage,
      onDisconnect: event(),
      postMessage: (m: Record<string, unknown>) => posts.push(m),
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

    const original101 = { ...getTab(101) };
    const original102 = { ...getTab(102) };

    // 1. 自动带入当前页：当前活动页 101 不在 Agent 分组，必须新建组内标签页，101 原样保留
    onMessage.fire({
      type: 'send_prompt',
      requestId: 'p1',
      text: '总结当前页',
      includeCurrentPage: true,
    });
    await vi.waitFor(() =>
      expect(posts).toContainEqual({ type: 'prompt_result', requestId: 'p1', ok: true })
    );
    expect(promptCalls).toHaveLength(1);
    const ctx1 = promptCalls[0]?.pageContext as { tabId: number; url: string } | undefined;
    expect(ctx1).toBeDefined();
    expect(ctx1?.tabId).not.toBe(101);
    expect(ctx1?.url).toBe(original101.url);
    const copy1 = getTab(ctx1!.tabId);
    expect(copy1.groupId).toBe(900);
    expect(copy1.url).toBe(original101.url);

    // 原标签 101、102 的分组、URL、序号、active 完全未变（新副本在后台打开）；没有任何 group/update/remove 指向它们
    expect(getTab(101)).toEqual(original101);
    expect(getTab(101).active).toBe(true);
    expect(getTab(102)).toEqual(original102);
    expect(groupCalls.every((c) => !c.tabIds.some((id) => id === 101 || id === 102))).toBe(true);
    expect(updateCalls).not.toContain(101);
    expect(updateCalls).not.toContain(102);
    expect(removeCalls).toEqual([]);

    // 2. 切回用户自己在分组 77 里的标签页 102，再发消息：同样后台新建组内副本，不动分组 77 的原页
    onMessage.fire({ type: 'abort' });
    getTab(101).active = false;
    getTab(102).active = true;
    onMessage.fire({
      type: 'send_prompt',
      requestId: 'p2',
      text: '再看这个',
      includeCurrentPage: true,
    });
    await vi.waitFor(() =>
      expect(posts).toContainEqual({ type: 'prompt_result', requestId: 'p2', ok: true })
    );
    expect(promptCalls).toHaveLength(2);
    const ctx2 = promptCalls[1]?.pageContext as { tabId: number; url: string } | undefined;
    expect(ctx2?.tabId).not.toBe(101);
    expect(ctx2?.tabId).not.toBe(102);
    expect(ctx2?.url).toBe(original102.url);
    expect(getTab(ctx2!.tabId).groupId).toBe(900);
    expect(getTab(102).groupId).toBe(77);
    expect(getTab(102).url).toBe(original102.url);
    expect(getTab(101).groupId).toBe(-1);
    expect(getTab(101).url).toBe(original101.url);

    // 3. 手动「新开当前页」：当前组外页面切到 chrome:// 等受限页时不新建也不动原页
    onMessage.fire({ type: 'abort' });
    getTab(102).active = false;
    const restricted: MockTab = {
      id: 103,
      windowId: 1,
      groupId: -1,
      url: 'chrome://extensions/',
      title: '扩展程序',
      active: true,
      status: 'complete',
      index: 3,
    };
    tabs.push(restricted);
    const beforeCreates = createCalls.length;
    const original103 = { ...getTab(103) };
    onMessage.fire({ type: 'adopt_active_tab' });
    await new Promise((r) => setTimeout(r, 50));
    expect(createCalls).toHaveLength(beforeCreates);
    expect(getTab(103)).toEqual(original103);
    expect(removeCalls).toEqual([]);

    // 4. 输入框挂载芯片携带 contextTab：即使当前活动页是受限的 chrome:// 页，也只为芯片 URL 建组内副本
    onMessage.fire({
      type: 'send_prompt',
      requestId: 'p3',
      text: '处理我挂载的这个页面',
      includeCurrentPage: true,
      contextTab: { tabId: 102, url: 'https://explicit-chip.test/form' },
    });
    await vi.waitFor(() =>
      expect(posts).toContainEqual({ type: 'prompt_result', requestId: 'p3', ok: true })
    );
    expect(promptCalls).toHaveLength(3);
    const ctx3 = promptCalls[2]?.pageContext as { tabId: number; url: string } | undefined;
    expect(ctx3).toBeDefined();
    expect(ctx3?.url).toBe('https://explicit-chip.test/form');
    expect(ctx3?.tabId).not.toBe(101);
    expect(ctx3?.tabId).not.toBe(102);
    expect(getTab(ctx3!.tabId).groupId).toBe(900);
    expect(getTab(102).groupId).toBe(77);
    expect(getTab(101)).toEqual({ ...original101, active: false });

    // 5. 用户点 × 移除卡片（includeCurrentPage: false）：即使 autoAdoptCurrentTab 为 true 也不附带页面
    onMessage.fire({ type: 'abort' });
    getTab(103).active = false;
    getTab(101).active = true;
    onMessage.fire({
      type: 'send_prompt',
      requestId: 'p4',
      text: '纯文字聊聊',
      includeCurrentPage: false,
    });
    await vi.waitFor(() =>
      expect(posts).toContainEqual({ type: 'prompt_result', requestId: 'p4', ok: true })
    );
    expect(promptCalls).toHaveLength(4);
    expect(promptCalls[3]?.pageContext).toBeUndefined();
    expect(promptCalls[3]?.text).toBe('纯文字聊聊');
  } finally {
    await bridge.stop();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});
