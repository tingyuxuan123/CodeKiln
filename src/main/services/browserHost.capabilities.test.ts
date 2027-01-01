import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  dir: '',
  userAgent: 'MockAgent/1.0',
  contents: [] as MockContents[],
  exec: async (_script: string): Promise<unknown> => 'ok',
  commands: [] as { method: string; params: unknown }[],
}));
class MockContents extends EventEmitter {
  id = mock.contents.length + 1;
  url = '';
  userAgent = mock.userAgent;
  firstNavigationUA?: string;
  destroyed = false;
  inputs: unknown[] = [];
  overlays: { world: number; code: string }[] = [];
  async executeJavaScriptInIsolatedWorld(world: number, scripts: { code: string }[]) {
    this.overlays.push({ world, code: scripts[0].code });
  }
  navigationHistory = { canGoBack: () => false, canGoForward: () => false, clear() {} };
  debugger = {
    isAttached: () => true,
    attach() {},
    detach() {},
    on() {},
    sendCommand: async (method: string, params: unknown) => {
      mock.commands.push({ method, params });
      return method === 'Page.captureScreenshot' ? { data: 'image' } : {};
    },
  };
  setWindowOpenHandler() {}
  setDevToolsWebContents() {}
  openDevTools() {}
  getURL() {
    return this.url;
  }
  getUserAgent() {
    return this.userAgent;
  }
  setUserAgent(value: string) {
    this.userAgent = value;
  }
  getTitle() {
    return 'Page';
  }
  isLoading() {
    return false;
  }
  isDestroyed() {
    return this.destroyed;
  }
  isDevToolsOpened() {
    return false;
  }
  executeJavaScript(script: string) {
    return mock.exec(script);
  }
  async loadURL(url: string) {
    this.firstNavigationUA ??= this.getUserAgent();
    this.url = url;
    this.emit('dom-ready');
    this.emit('did-navigate');
  }
  sendInputEvent(input: unknown) {
    this.inputs.push(input);
    this.emit('input-event', {}, input);
  }
  async insertText(text: string) {
    this.inputs.push(text);
  }
  stop() {}
  reload() {
    this.emit('did-navigate');
  }
  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('destroyed');
  }
}
vi.mock('../windows/createAppWindow', () => ({ getWorkbenchView: () => null }));
vi.mock('./proxyConfig', () => ({ getProxyConfig: () => ({ attachSession() {} }) }));
vi.mock('electron', () => ({
  app: { getPath: () => mock.dir, isPackaged: false },
  session: {
    fromPartition: () => ({
      on() {},
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      webRequest: { onBeforeRequest() {} },
      cookies: { flushStore: async () => {} },
      flushStorageData: async () => {},
    }),
  },
  WebContentsView: class {
    webContents = new MockContents();
    constructor() {
      mock.contents.push(this.webContents);
    }
    setBackgroundColor() {}
    setVisible() {}
    setBounds() {}
    getBounds() {
      return { x: 0, y: 0, width: 1280, height: 800 };
    }
  },
}));

import { BrowserHost } from './browserHost';

afterEach(() => {
  vi.useRealTimers();
  rmSync(mock.dir, { recursive: true, force: true });
});
beforeEach(() => {
  mock.dir = mkdtempSync(join(tmpdir(), 'browser-capabilities-'));
  mock.userAgent = 'MockAgent/1.0';
  mock.contents.length = 0;
  mock.commands.length = 0;
  mock.exec = async () => 'ok';
});
const open = async () => {
  const host = new BrowserHost();
  await host.navigate('conv', 'https://example.test');
  const tabId = host.state('conv').tabId;
  if (!tabId) throw new Error('No tab');
  return { host, tabId, contents: mock.contents[0] };
};

// MasterGo 会把带 Electron 的网页当作自己的桌面端，在登录页挂载前解析客户端版本失败。
it.each([
  ['codekiln/0.3.67 Chrome/150.0.7871.224 Electron/43.4.1', 'Chrome/150.0.7871.224'],
  ['CodeKiln/0.4.0-beta.1 Chrome/151.0.0.0 Electron/44.0.0', 'Chrome/151.0.0.0'],
  ['Chrome/152.1.2.3 Electron/45.0.0', 'Chrome/152.1.2.3'],
  ['Chrome/153.0.0.0 OtherElectron/2', 'Chrome/153.0.0.0 OtherElectron/2'],
])('首次导航和设备预览只去掉宿主标识，保留 Chromium 版本：%s', async (original, expected) => {
  const prefix =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';
  mock.userAgent = `${prefix} ${original} Safari/537.36`;
  const desktop = `${prefix} ${expected} Safari/537.36`;
  const { host, tabId, contents } = await open();
  try {
    expect(contents.firstNavigationUA).toBe(desktop);
    await host.setDevice(tabId, 'conv', { enabled: true, profileId: 'iphone-14-pro' });
    expect(
      mock.commands.findLast((c) => c.method === 'Emulation.setUserAgentOverride')?.params
    ).toMatchObject({ userAgent: `${desktop} Mobile` });
    await host.setDevice(tabId, 'conv', { enabled: false });
    expect(contents.getUserAgent()).toBe(desktop);
  } finally {
    await host.dispose();
  }
});

it('仅可见页在隔离世界跟随真实坐标，截图与接管清除指针，不把输入值送进动效', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async (script) =>
    script.includes('const snapshotId =')
      ? { text: '', entries: [], diagnostics: [], truncated: false }
      : 'ok';
  await host.invoke('conv', 'click_xy', { tabId, x: 20, y: 40 });
  expect(contents.overlays).toEqual([]);
  host.setViewport(tabId, 'conv', { x: 0, y: 0, width: 600, height: 500 });
  await host.invoke('conv', 'click_xy', { tabId, x: 27, y: 49, text: 'private' });
  const cue = contents.overlays.findLast((overlay) => overlay.code.includes('[27,49,"click"]'))!;
  expect(cue.world).toBeGreaterThan(999);
  expect(cue.code).toContain('[27,49,"click"]');
  expect(cue.code).not.toContain('private');
  await host.invoke('conv', 'screenshot', { tabId });
  expect(contents.overlays.at(-1)!.code).toContain('.remove()');
  expect(contents.overlays.at(-1)!.code).not.toContain('[27,49');
  await host.invoke('conv', 'click_xy', { tabId, x: 30, y: 50 });
  host.setManual(tabId, 'conv', true);
  expect(contents.overlays.at(-1)!.code).not.toContain('[30,50');
  await host.dispose();
});

it('原生浮层只显示于真实前台网页上方，遮挡与切换期间不能触发接管', async () => {
  const { host, tabId } = await open();
  const children: Electron.WebContentsView[] = [];
  const contentView = {
    children,
    addChildView(view: Electron.WebContentsView, index?: number) {
      const old = children.indexOf(view);
      if (old >= 0) children.splice(old, 1);
      children.splice(index ?? children.length, 0, view);
    },
    removeChildView(view: Electron.WebContentsView) {
      const index = children.indexOf(view);
      if (index >= 0) children.splice(index, 1);
    },
  };
  host.setHostWindow(
    () => ({ contentView, isDestroyed: () => false }) as unknown as Electron.BrowserWindow
  );
  const page = { x: 10, y: 10, width: 640, height: 400 };
  host.setViewport(tabId, 'conv', page);
  expect(children).toHaveLength(1);
  host.setManual(tabId, 'conv', true);
  expect(children).toHaveLength(2);
  const control = children[1];
  expect(control.webContents).not.toBe(children[0].webContents);
  host.setOverlayActive(true);
  expect(children).not.toContain(control);
  host.setOverlayActive(false);
  expect(children.at(-1)).toBe(control);
  host.setViewport(tabId, 'wrong', page);
  expect(children).not.toContain(control);
  host.setViewport(tabId, 'conv', page);
  await host.closeTab(tabId);
  expect(children).not.toContain(control);
  await host.dispose();
});

it('Agent 在操作和思考间隙都保护用户输入，显式接管放行，交还和停轮切换控制权', async () => {
  const { host, tabId, contents } = await open();
  const turn = new AbortController();
  mock.exec = async () => ({ text: 'ok', entries: [], diagnostics: [], truncated: false });
  const input = (type: string) => {
    const event = { preventDefault: vi.fn() };
    contents.emit(type === 'keyDown' ? 'before-input-event' : 'before-mouse-event', event, {
      type,
      key: 'Enter',
      x: 4,
      y: 15,
      button: 'left',
    });
    return event.preventDefault.mock.calls.length;
  };
  const probe = () => ['mouseMove', 'mouseDown', 'mouseUp', 'mouseWheel', 'keyDown'].map(input);
  const allowed = [0, 0, 0, 0, 0];
  const blocked = [1, 1, 1, 1, 1];
  await host.setLocked('conv', true);
  expect(probe()).toEqual(allowed);
  await host.invoke('conv', 'read_elements', { tabId }, { turnSignal: turn.signal });
  expect(probe()).toEqual(blocked);
  const native = contents.sendInputEvent.bind(contents);
  contents.sendInputEvent = (event) => {
    if (input((event as { type: string }).type) === 0) native(event);
  };
  await host.invoke('conv', 'press_key', { tabId, key: 'Enter' }, { turnSignal: turn.signal });
  expect(contents.inputs).toContainEqual(
    expect.objectContaining({ type: 'keyDown', keyCode: 'Enter' })
  );
  await expect(host.userNavigate(tabId, 'conv', 'https://other.test/')).rejects.toThrow(
    /take over/i
  );
  expect(contents.getURL()).toBe('https://example.test/');
  expect(() => host.reload(tabId)).toThrow(/take over/i);
  expect(() => host.stop(tabId)).toThrow(/take over/i);
  expect(() => host.goForward(tabId)).toThrow(/take over/i);
  await expect(host.setDevice(tabId, 'conv', { enabled: false })).rejects.toThrow(/take over/i);
  expect((await host.setDesignMode(tabId, true)).designMode).toBe(false);
  expect(host.setDevTools(tabId, true).devtoolsOpen).toBe(false);
  host.setManual(tabId, 'conv', true);
  expect(probe()).toEqual(allowed);
  await host.userNavigate(tabId, 'conv', 'https://other.test/');
  host.setManual(tabId, 'conv', false);
  expect(probe()).toEqual(blocked);
  turn.abort();
  expect(probe()).toEqual(allowed);
  expect(host.state(tabId).automation).toBeUndefined();
  expect(host.state(tabId).locked).toBe(true);
  await host.dispose();
});

it('交还后若重读卡住，结束回合仍立即撤掉保护，迟到读取不解除下次 Agent 的重读要求', async () => {
  const { host, tabId, contents } = await open();
  const turn = new AbortController();
  const initial = { text: 'ok', entries: [], diagnostics: [], truncated: false };
  mock.exec = async () => initial;
  await host.invoke('conv', 'read_text', { tabId }, { turnSignal: turn.signal });
  host.setManual(tabId, 'conv', true);
  host.setManual(tabId, 'conv', false);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<typeof initial>();
  mock.exec = async () => {
    entered.resolve();
    return release.promise;
  };
  const request = new AbortController();
  const read = host
    .invoke('conv', 'read_text', { tabId }, { turnSignal: turn.signal, signal: request.signal })
    .catch(String);
  await entered.promise;
  turn.abort();
  request.abort();
  expect(host.state(tabId).automation).toBeUndefined();
  const preventDefault = vi.fn();
  contents.emit('before-input-event', { preventDefault }, { type: 'keyDown' });
  expect(preventDefault).not.toHaveBeenCalled();
  release.resolve(initial);
  await read;
  await expect(host.invoke('conv', 'press_key', { tabId, key: 'Enter' })).rejects.toThrow(
    /browser_read/
  );
  await host.dispose();
});

it('页面持有不会泄露到同会话其他标签，用户接管中停止后仍能手动操作', async () => {
  const { host, tabId, contents } = await open();
  const turn = new AbortController();
  mock.exec = async () => ({ text: 'ok', entries: [], diagnostics: [], truncated: false });
  await host.invoke('conv', 'read_text', { tabId }, { turnSignal: turn.signal });
  const { opened } = (await host.invoke('conv', 'tabs', { action: 'new' })) as { opened: string };
  await host.userNavigate(opened, 'conv', 'https://other.example.test');
  const preventDefault = vi.fn();
  mock.contents[1].emit('before-input-event', { preventDefault }, { type: 'keyDown' });
  expect(preventDefault).not.toHaveBeenCalled();
  contents.emit('before-input-event', { preventDefault }, { type: 'keyDown' });
  expect(preventDefault).toHaveBeenCalledOnce();
  host.setManual(tabId, 'conv', true);
  turn.abort();
  contents.emit('before-input-event', { preventDefault }, { type: 'keyDown' });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(host.state(tabId).automation?.phase).toBe('manual');
  await host.dispose();
});

it('同轮等待期间保留指针和接管入口，截图时临时移除，回合结束立即清除', async () => {
  const { host, tabId, contents } = await open();
  const turn = new AbortController();
  const opts = { turnSignal: turn.signal };
  host.setViewport(tabId, 'conv', { x: 0, y: 0, width: 680, height: 480 });
  mock.exec = async (script) =>
    script.includes('const snapshotId =')
      ? { text: 'ok', entries: [], diagnostics: [], truncated: false }
      : 'ok';
  await host.invoke('conv', 'click_xy', { tabId, x: 45, y: 77 }, opts);
  expect(host.state(tabId).automation).toEqual({ phase: 'agent' });
  expect(contents.overlays.at(-1)?.code).toContain('[45,77,"click"]');
  await host.invoke('conv', 'screenshot', { tabId }, opts);
  expect(contents.overlays.at(-2)?.code).toContain('.remove()');
  expect(contents.overlays.at(-1)?.code).toContain('[45,77,"move"]');
  turn.abort();
  expect(host.state(tabId).automation).toBeUndefined();
  expect(contents.overlays.at(-1)?.code).not.toContain('[45,77');
  await host.dispose();
});

it('用户接管后旧轮结束不抹掉手动状态，切换页面不把旧落点画在新文档', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async (script) =>
    script.includes('const snapshotId =')
      ? { text: 'ok', entries: [], diagnostics: [], truncated: false }
      : 'ok';
  const turn = new AbortController();
  host.setViewport(tabId, 'conv', { x: 0, y: 0, width: 680, height: 480 });
  await host.invoke('conv', 'click_xy', { tabId, x: 45, y: 77 }, { turnSignal: turn.signal });
  contents.emit('did-navigate');
  contents.emit('dom-ready');
  expect(contents.overlays.at(-1)?.code).not.toContain('[45,77');
  expect(host.state(tabId).automation).toEqual({ phase: 'agent' });
  host.setManual(tabId, 'conv', true);
  turn.abort();
  expect(host.state(tabId).automation).toEqual({ phase: 'manual' });
  await host.dispose();
});

it('批次按实际执行发布步骤和核对阶段，完成后清理，状态不携带页面输入或调用参数', async () => {
  const { host, tabId, contents } = await open();
  const events: unknown[] = [];
  const sent: number[] = [];
  host.onState((owner, id, state) => {
    if (owner === 'conv' && id === tabId) {
      events.push(state.automation ?? null);
      sent.push(contents.inputs.length);
    }
  });
  mock.exec = async () => ({
    text: 'private text',
    entries: [],
    diagnostics: [],
    truncated: false,
  });
  await host.invoke(
    'conv',
    'act',
    {
      tabId,
      steps: [
        { action: 'press', key: 'Tab' },
        { action: 'press', key: 'Enter' },
      ],
    },
    { toolCallId: 'act-1' }
  );
  expect(events).toEqual([
    { phase: 'running', toolCallId: 'act-1', completed: 0, total: 2, action: 'press' },
    { phase: 'running', toolCallId: 'act-1', completed: 1, total: 2, action: 'press' },
    { phase: 'running', toolCallId: 'act-1', completed: 2, total: 2 },
    null,
  ]);
  expect(sent[0]).toBe(0);
  expect(sent[1]).toBeGreaterThan(0);
  expect(host.state(tabId).automation).toBeUndefined();
  await host.dispose();
});

it('正在执行的批次先让用户操作，交还后向 worker 返回真实断点并要求重读，绝不续点旧按钮', async () => {
  const { host, tabId, contents } = await open();
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<boolean>();
  mock.exec = async (script) => {
    if (script.includes('let matched;')) {
      reached.resolve();
      return release.promise;
    }
    return { text: 'Ready', entries: [], diagnostics: [], truncated: false };
  };
  const finish = vi.fn();
  const result = host
    .invoke(
      'conv',
      'act',
      {
        tabId,
        steps: [
          { action: 'wait', text: 'ready' },
          { action: 'press', key: 'Enter' },
        ],
      },
      { toolCallId: 'paused', signal: new AbortController().signal }
    )
    .then((value) => {
      finish();
      return value;
    });
  await reached.promise;
  host.setManual(tabId, 'conv', true);
  release.resolve(true);
  await new Promise((resolve) => setImmediate(resolve));
  expect(finish).not.toHaveBeenCalled();
  host.setManual(tabId, 'conv', false);
  await expect(result).resolves.toMatchObject({
    completed: 0,
    step: { ordinal: 1, delivery: 'not-dispatched' },
    error: expect.stringContaining('browser_read'),
  });
  expect(contents.inputs).toEqual([]);
  await host.dispose();
});

it('明确接管会截断等待中的批次，快速交还后也不重放排队输入；新动作需要先读取页面', async () => {
  const { host, tabId, contents } = await open();
  const hit = Promise.withResolvers<void>();
  const release = Promise.withResolvers<boolean>();
  mock.exec = async (script) => {
    if (script.includes('let matched;')) {
      hit.resolve();
      return release.promise;
    }
    return { text: 'Ready', entries: [], diagnostics: [], truncated: false };
  };
  const result = host.invoke('conv', 'act', {
    tabId,
    steps: [
      { action: 'wait', text: 'go' },
      { action: 'press', key: 'Enter' },
    ],
  });
  await hit.promise;
  const queued = host.invoke('conv', 'press_key', { tabId, key: 'Enter' }).catch((e) => String(e));
  expect(() => host.setManual(tabId, 'other', true)).toThrow(/owner/);
  expect(host.setManual(tabId, 'conv', true).automation?.phase).toBe('manual');
  expect(host.state(tabId).locked).toBe(false);
  expect((await host.setDesignMode(tabId, false)).automation?.phase).toBe('manual');
  expect(host.setDevTools(tabId, false).automation?.phase).toBe('manual');
  expect((await host.setDevice(tabId, 'conv', { enabled: false })).automation?.phase).toBe(
    'manual'
  );
  const paused = host.invoke('conv', 'press_key', { tabId, key: 'Tab' }).catch((e) => String(e));
  await expect(host.invoke('conv', 'tabs', { action: 'close', index: 0 })).rejects.toThrow(
    /manual/i
  );
  await host.userNavigate(tabId, 'conv', 'https://user.example.test');
  expect(host.setManual(tabId, 'conv', false).automation?.phase).toBe('recheck');
  release.resolve(true);
  expect(await result).toMatchObject({
    kind: 'browser_act_interrupted',
    completed: 0,
    step: { ordinal: 1, delivery: 'not-dispatched' },
    error: expect.stringMatching(/manual/i),
  });
  expect(await queued).toMatch(/manual/i);
  expect(await paused).toMatch(/manual/i);
  await expect(host.invoke('conv', 'press_key', { tabId, key: 'Enter' })).rejects.toThrow(
    /browser_read/
  );
  expect(contents.inputs).toEqual([]);
  await host.invoke('conv', 'read_elements', { tabId });
  expect(host.state(tabId).automation).toBeUndefined();
  await host.invoke('conv', 'press_key', { tabId, key: 'Tab' });
  expect(contents.inputs).toContainEqual(
    expect.objectContaining({ type: 'keyDown', keyCode: 'Tab' })
  );
  expect(contents.inputs).not.toContainEqual(expect.objectContaining({ keyCode: 'Enter' }));
  await host.dispose();
});

it('网页进程意外销毁时按原 tab 标识清除实时状态', async () => {
  const { host, tabId, contents } = await open();
  const events: string[] = [];
  host.onState((_, id, state) => events.push(`${id}:${state.automation?.phase ?? 'idle'}`));
  const start = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<boolean>();
  mock.exec = async (script) => {
    if (script.includes('let matched;')) {
      start.resolve();
      return gate.promise;
    }
    return 'ok';
  };
  const result = host.invoke(
    'conv',
    'act',
    { tabId, steps: [{ action: 'wait', text: 'ok' }] },
    { toolCallId: 'lost' }
  );
  await start.promise;
  contents.close();
  gate.resolve(true);
  await result;
  expect(events).toContain(`${tabId}:idle`);
  await host.dispose();
});

it('接管后取消卡住的旧调用，grace 到期不得误关人工页面', async () => {
  const { host, tabId, contents } = await open();
  vi.useFakeTimers();
  const gate = Promise.withResolvers<boolean>();
  const controller = new AbortController();
  mock.exec = async () => gate.promise;
  const waiting = host
    .invoke('conv', 'wait', { tabId, kind: 'text', text: 'ready' }, { signal: controller.signal })
    .catch(String);
  await vi.advanceTimersByTimeAsync(1);
  host.setManual(tabId, 'conv', true);
  controller.abort();
  await vi.advanceTimersByTimeAsync(3000);
  expect(contents.destroyed).toBe(false);
  expect(host.state(tabId).automation?.phase).toBe('manual');
  gate.resolve(true);
  await waiting;
  await host.dispose();
});

it('交还后先读到旧文档，迟来的新文档必须再次读取', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async () => ({ text: 'old page', entries: [], diagnostics: [], truncated: false });
  host.setManual(tabId, 'conv', true);
  host.setManual(tabId, 'conv', false);
  await host.invoke('conv', 'read_text', { tabId });
  contents.emit('did-navigate');
  await expect(host.invoke('conv', 'press_key', { tabId, key: 'Enter' })).rejects.toThrow(
    /browser_read/
  );
  expect(contents.inputs).toEqual([]);
  await host.dispose();
});

it('等待恢复期间接管，旧的选中请求不得再展示页面', async () => {
  const { host, tabId } = await open();
  host.setViewport(tabId, 'conv', { x: 0, y: 0, width: 560, height: 440 });
  host.reload(tabId);
  await host.hibernateAll();
  const reveal = vi.fn();
  host.onReveal(reveal);
  const select = host.invoke('conv', 'tabs', { action: 'select', tabId });
  host.setManual(tabId, 'conv', true);
  await expect(select).rejects.toThrow(/manual/i);
  expect(reveal).not.toHaveBeenCalled();
  await host.dispose();
});

it('接管不占用别的标签页，不允许 Agent 读取或切换后关闭被接管的标签页', async () => {
  const { host, tabId } = await open();
  host.setManual(tabId, 'conv', true);
  await expect(host.invoke('conv', 'read_text', { tabId })).rejects.toThrow(/manual/i);
  await expect(host.invoke('conv', 'tabs', { action: 'close', tabId })).rejects.toThrow(/manual/i);
  await expect(
    host.invoke('conv', 'act', { tabId, steps: [{ action: 'press', key: 'Enter' }] })
  ).resolves.toMatchObject({ completed: 0, step: null, kind: 'browser_act_interrupted' });
  const { opened } = (await host.invoke('conv', 'tabs', { action: 'new' })) as { opened: string };
  await host.invoke('conv', 'press_key', { tabId: opened, key: 'Tab' });
  expect(mock.contents[0].inputs).toEqual([]);
  expect(mock.contents[1].inputs.length).toBeGreaterThan(0);
  await host.closeTab(tabId);
  expect(() => host.setManual(tabId, 'conv', false)).toThrow(/closed/);
  await host.dispose();
});

it('已经发出的输入遇到接管仍是待核对，不继续下一步', async () => {
  const { host, tabId, contents } = await open();
  const send = contents.sendInputEvent.bind(contents);
  contents.sendInputEvent = (event) => {
    send(event);
    if ((event as { type: string }).type === 'keyUp')
      queueMicrotask(() => host.setManual(tabId, 'conv', true));
  };
  const done = await host.invoke('conv', 'act', {
    tabId,
    steps: [
      { action: 'press', key: 'Tab' },
      { action: 'press', key: 'Enter' },
    ],
  });
  expect(done).toMatchObject({
    kind: 'browser_act_interrupted',
    step: { ordinal: 1, delivery: 'possibly-dispatched' },
  });
  expect(host.state(tabId).automation?.phase).toBe('manual');
  expect(contents.inputs).not.toContainEqual(expect.objectContaining({ keyCode: 'Enter' }));
  await host.dispose();
});

it('点击直接返回新控件和正文，可沿用先前已呈现的存活 ref', async () => {
  const { host, tabId, contents } = await open();
  let changed = false;
  let retainedRef = '';
  mock.exec = async (script) => {
    if (script.includes('const snapshotId =')) {
      const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
      return {
        text: changed ? 'Ready' : 'Open',
        entries: [
          { role: 'button', name: 'Open', depth: 0, ref: retainedRef || `e${id}_1`, kind: 'click' },
          ...(changed
            ? [{ role: 'textbox', name: 'Query', depth: 0, ref: `e${id}_2`, kind: 'fill' }]
            : []),
        ],
        diagnostics: [],
        truncated: false,
      };
    }
    return { x: 20, y: 30 };
  };
  const initial = (await host.invoke('conv', 'read_elements', { tabId })) as {
    entries: { ref: string }[];
  };
  const ref = initial.entries[0].ref;
  retainedRef = ref;
  const send = contents.sendInputEvent.bind(contents);
  contents.sendInputEvent = (input: unknown) => {
    send(input);
    changed = true;
  };
  const clicked = (await host.invoke('conv', 'click', { tabId, ref })) as { observation: string };
  expect(clicked.observation).toContain('Query');
  expect(clicked.observation).toContain('Ready');
  await expect(host.invoke('conv', 'click', { tabId, ref })).resolves.toBeDefined();
  await host.dispose();
});

it('合批只用一个队列槽，成功按序执行，首错停止并说明已完成步骤', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async () => ({ text: 'Ready', entries: [], diagnostics: [], truncated: false });
  const result = (await host.invoke('conv', 'act' as never, {
    tabId,
    steps: [
      { action: 'press', key: 'Tab' },
      { action: 'press', key: 'Enter' },
    ],
  })) as { completed: number; observation: string };
  expect(result.completed).toBe(2);
  expect(contents.inputs.filter((v) => (v as { type?: string }).type === 'keyDown')).toHaveLength(
    2
  );
  contents.inputs.length = 0;
  await expect(
    host.invoke('conv', 'act' as never, {
      tabId,
      steps: [
        { action: 'press', key: 'Tab' },
        { action: 'click', ref: 'e999' },
        { action: 'press', key: 'Enter' },
      ],
    })
  ).resolves.toMatchObject({
    kind: 'browser_act_interrupted',
    completed: 1,
    step: { ordinal: 2, delivery: 'not-dispatched' },
  });
  expect(contents.inputs).not.toContainEqual(expect.objectContaining({ keyCode: 'Enter' }));
  await host.dispose();
});

it('合批拒绝坏的后续步骤、跨 tab 注入；中途人工操作后不继续发送输入', async () => {
  const { host, tabId, contents } = await open();
  await expect(
    host.invoke('conv', 'act' as never, {
      tabId,
      steps: [
        { action: 'press', key: 'Tab' },
        { action: 'press', key: 'Enter', tabId: 'other' },
      ],
    })
  ).rejects.toThrow();
  expect(contents.inputs).toEqual([]);
  const send = contents.sendInputEvent.bind(contents);
  contents.sendInputEvent = (input: unknown) => {
    send(input);
    if ((input as { type?: string }).type === 'keyUp')
      queueMicrotask(() => contents.emit('input-event', {}, { type: 'mouseDown' }));
  };
  await expect(
    host.invoke('conv', 'act' as never, {
      tabId,
      steps: [
        { action: 'press', key: 'Tab' },
        { action: 'press', key: 'Enter' },
      ],
    })
  ).resolves.toMatchObject({
    completed: 0,
    step: { ordinal: 1, delivery: 'possibly-dispatched' },
    error: expect.stringMatching(/changed|manual|user/i),
  });
  expect(contents.inputs).not.toContainEqual(expect.objectContaining({ keyCode: 'Enter' }));
  await host.dispose();
});

it('指定 tab 仍校验归属，用户操作后普通会话及 raw CDP 无需重新授权', async () => {
  const { host, tabId, contents } = await open();
  await expect(
    host.invoke('other', 'cdp', { tabId, method: 'Runtime.evaluate', params: {} })
  ).rejects.toThrow(/owner|belong/);
  contents.emit('input-event', {}, { type: 'mouseDown' });
  expect(
    await host.invoke('conv', 'cdp', { tabId, method: 'Runtime.evaluate', params: {} })
  ).toEqual({});
  await host.dispose();
});

it('连续操作按可见标签解析刚出现的控件，原生输入只投递一次', async () => {
  const { host, tabId, contents } = await open();
  let opened = false;
  mock.exec = async (script) => {
    if (!script.includes('const snapshotId =')) return { x: 20, y: 30 };
    const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
    return {
      text: opened ? 'Ready' : '',
      entries: [
        { role: 'button', name: 'Open', depth: 0, ref: `e${id}_1`, kind: 'click' },
        ...(opened
          ? [{ role: 'textbox', name: 'Query', depth: 0, ref: `e${id}_2`, kind: 'fill' }]
          : []),
      ],
      diagnostics: [],
      truncated: false,
    };
  };
  const send = contents.sendInputEvent.bind(contents);
  contents.sendInputEvent = (input: unknown) => {
    send(input);
    if ((input as { type?: string }).type === 'mouseUp') opened = true;
  };
  const result = (await host.invoke('conv', 'act', {
    tabId,
    steps: [
      { action: 'click', target: 'Open', role: 'button' },
      { action: 'type', target: 'Query', text: 'hello' },
    ],
  })) as { completed: number };
  expect(result.completed).toBe(2);
  expect(contents.inputs.filter((input) => input === 'hello')).toHaveLength(1);
  expect(
    contents.inputs.filter((input) => (input as { type?: string }).type === 'mouseDown')
  ).toHaveLength(1);
  await host.dispose();
});

it('批次等待中取消不向后续步骤投递', async () => {
  const { host, tabId, contents } = await open();
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  mock.exec = async () => {
    started();
    return new Promise<never>(() => {});
  };
  const controller = new AbortController();
  const act = host.invoke(
    'conv',
    'act',
    {
      tabId,
      steps: [
        { action: 'wait', text: 'Not here' },
        { action: 'press', key: 'Enter' },
      ],
    },
    { signal: controller.signal }
  );
  await waiting;
  controller.abort();
  await expect(act).resolves.toMatchObject({
    completed: 0,
    step: { ordinal: 1, delivery: 'not-dispatched' },
    error: expect.stringMatching(/abort/i),
  });
  expect(contents.inputs).toEqual([]);
  await host.dispose();
});
it('用户点击可协助在途等待完成，排队操作仍可继续', async () => {
  const { host, tabId, contents } = await open();
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  let complete!: (value: boolean) => void;
  const result = new Promise<boolean>((resolve) => {
    complete = resolve;
  });
  mock.exec = async () => {
    started();
    return result;
  };
  const wait = host.invoke('conv', 'wait', {
    tabId,
    kind: 'text',
    text: 'not here',
    timeoutMs: 5000,
  });
  const queued = host.invoke('conv', 'press_key', { tabId, key: 'Enter' });
  const completed = Promise.all([
    expect(wait).resolves.toMatchObject({ matched: true }),
    expect(queued).resolves.toMatchObject({ url: 'https://example.test/' }),
  ]);
  await waiting;
  contents.emit('input-event', {}, { type: 'mouseDown' });
  complete(true);
  await completed;
  expect(contents.inputs).toContainEqual(expect.objectContaining({ keyCode: 'Enter' }));
  await host.dispose();
});
it('Agent 原生输入不误判人工操作；人工操作使旧引用失效，新快照可继续', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async (script) => {
    const snapshotId = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
    return {
      text: 'Save',
      entries: [{ role: 'button', name: 'Save', depth: 0, ref: `e${snapshotId}_1`, kind: 'click' }],
      diagnostics: [],
      truncated: false,
    };
  };
  const first = (await host.invoke('conv', 'read_elements', { tabId })) as {
    entries: { ref: string }[];
  };
  await host.invoke('conv', 'press_key', { tabId, key: 'Control+A' });
  expect(contents.inputs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] }),
    ])
  );
  contents.emit('input-event', {}, { type: 'mouseDown' });
  await expect(host.invoke('conv', 'click', { tabId, ref: first.entries[0].ref })).rejects.toThrow(
    /stale/
  );
  const next = (await host.invoke('conv', 'read_elements', { tabId })) as {
    entries: { ref: string }[];
  };
  expect(next.entries[0].ref).not.toBe(first.entries[0].ref);
  mock.exec = async () => ({ x: 20, y: 30 });
  await expect(
    host.invoke('conv', 'click', { tabId, ref: next.entries[0].ref })
  ).resolves.toMatchObject({
    url: 'https://example.test/',
    title: 'Page',
  });
  await host.dispose();
});
it('Agent 清空输入触发 SPA replaceState 后仍能继续填入文字', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async (script) => {
    const snapshotId = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
    return {
      text: 'Search',
      entries: [
        { role: 'textbox', name: 'Search', depth: 0, ref: `e${snapshotId}_1`, kind: 'fill' },
      ],
      diagnostics: [],
      truncated: false,
    };
  };
  const snapshot = (await host.invoke('conv', 'read_elements', { tabId })) as {
    entries: { ref: string }[];
  };
  mock.exec = async () => ({ x: 20, y: 30 });
  const send = contents.sendInputEvent.bind(contents);
  contents.sendInputEvent = (input: unknown) => {
    send(input);
    if ((input as { keyCode?: string }).keyCode === 'Backspace') {
      contents.url = 'https://example.test/?q=';
      contents.emit('did-navigate-in-page', {}, contents.url, true);
    }
  };

  await expect(
    host.invoke('conv', 'fill', { tabId, ref: snapshot.entries[0].ref, value: 'new query' })
  ).resolves.toMatchObject({ url: 'https://example.test/?q=' });
  expect(contents.inputs).toContain('new query');
  await host.dispose();
});
it('Agent 滚动触发 hash 更新仅推送 URL，不让已有引用失效', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async (script) => {
    const snapshotId = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
    return {
      text: 'Save',
      entries: [{ role: 'button', name: 'Save', depth: 0, ref: `e${snapshotId}_1`, kind: 'click' }],
      diagnostics: [],
      truncated: false,
    };
  };
  const snapshot = (await host.invoke('conv', 'read_elements', { tabId })) as {
    entries: { ref: string }[];
  };
  const urls: string[] = [];
  host.onState((_session, _id, state) => urls.push(state.url));
  mock.exec = async (script) => {
    contents.url = 'https://example.test/#section';
    contents.emit('did-navigate-in-page', {}, contents.url, true);
    if (script.includes('const snapshotId ='))
      return {
        text: 'Save',
        entries: [
          { role: 'button', name: 'Save', depth: 0, ref: snapshot.entries[0].ref, kind: 'click' },
        ],
        diagnostics: [],
        truncated: false,
      };
    return 'ok';
  };
  await host.invoke('conv', 'scroll', { tabId, direction: 'down' });
  expect(urls).toContain('https://example.test/#section');
  mock.exec = async () => ({ x: 20, y: 30 });
  await expect(
    host.invoke('conv', 'click', { tabId, ref: snapshot.entries[0].ref })
  ).resolves.toMatchObject({ url: 'https://example.test/#section' });
  await host.dispose();
});
it('真实键盘输入不永久暂停当前会话的浏览器工具', async () => {
  const { host, tabId, contents } = await open();
  await host.invoke('conv', 'cdp', { tabId, method: 'Runtime.evaluate' });
  contents.emit('input-event', {}, { type: 'rawKeyDown' });
  await expect(host.invoke('conv', 'press_key', { tabId, key: 'Enter' })).resolves.toBeDefined();
  await host.userNavigate(tabId, 'conv', 'https://example.test/next');
  host.reload(tabId);
  host.stop(tabId);
  await expect(host.invoke('conv', 'press_key', { tabId, key: 'Tab' })).resolves.toBeDefined();
  await host.dispose();
});
it('只读正文和翻页不消耗控件引用，读取新控件才替换它们', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async (script) => {
    const snapshotId = /const snapshotId = "([^"]+)"/.exec(script)?.[1];
    if (!snapshotId) return { x: 10, y: 10 };
    return {
      text: 'abcdef',
      entries: [{ role: 'button', name: 'Save', depth: 0, ref: `e${snapshotId}_1`, kind: 'click' }],
      diagnostics: [],
      truncated: false,
    };
  };
  const first = (await host.invoke('conv', 'read_elements', { tabId })) as {
    entries: { ref: string }[];
  };
  const page = (await host.invoke('conv', 'read_text', { tabId, maxChars: 3 })) as {
    text: string;
    nextCursor: string;
  };
  expect(page.text).toBe('abc');
  await expect(
    host.invoke('conv', 'read_text', { tabId, cursor: page.nextCursor })
  ).resolves.toMatchObject({ text: 'def' });
  await host.invoke('conv', 'click', { tabId, ref: first.entries[0].ref });
  expect(contents.inputs).toContainEqual(expect.objectContaining({ type: 'mouseDown' }));

  const second = (await host.invoke('conv', 'read_elements', { tabId })) as typeof first;
  await host.invoke('conv', 'read_elements', { tabId });
  await expect(host.invoke('conv', 'click', { tabId, ref: second.entries[0].ref })).rejects.toThrow(
    /stale/
  );
  await host.dispose();
});
it.each(['read_elements', 'snapshot'] as const)(
  '人工操作期间迟到的 %s 不重新发布失效引用',
  async (op) => {
    const { host, tabId, contents } = await open();
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    let complete!: (value: unknown) => void;
    const result = new Promise<unknown>((resolve) => {
      complete = resolve;
    });
    mock.exec = async () => {
      started();
      return result;
    };
    const reading = host.invoke('conv', op, { tabId });
    const rejected = expect(reading).rejects.toThrow(/page changed|refresh/i);
    await waiting;
    contents.emit('input-event', {}, { type: 'mouseDown' });
    complete(op === 'snapshot' ? [] : { text: '', entries: [], diagnostics: [], truncated: false });
    await rejected;
    mock.exec = async () => ({
      text: 'Current page',
      entries: [],
      diagnostics: [],
      truncated: false,
    });
    await expect(host.invoke('conv', 'read_text', { tabId })).resolves.toMatchObject({
      text: 'Current page',
    });
    await host.dispose();
  }
);
it('协作模式仍支持显式取消等待，取消后下次工具可正常执行', async () => {
  const { host, tabId } = await open();
  const controller = new AbortController();
  mock.exec = async () => false;
  const waiting = host.invoke(
    'conv',
    'wait',
    { tabId, kind: 'text', text: 'not yet', timeoutMs: 5000 },
    { signal: controller.signal }
  );
  const rejected = expect(waiting).rejects.toThrow(/abort/i);
  controller.abort();
  await rejected;
  await expect(host.invoke('conv', 'cdp', { tabId, method: 'Runtime.evaluate' })).resolves.toEqual(
    {}
  );
  await host.dispose();
});
it('取消中的迟到点击不得穿透到下一次操作，也不得提前释放 tab 队列', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async (script) => {
    const snapshotId = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
    return {
      text: 'Save',
      entries: [{ role: 'button', name: 'Save', depth: 0, ref: `e${snapshotId}_1`, kind: 'click' }],
      diagnostics: [],
      truncated: false,
    };
  };
  const first = (await host.invoke('conv', 'read_elements', { tabId })) as {
    entries: { ref: string }[];
  };
  let started!: () => void;
  const preparing = new Promise<void>((resolve) => {
    started = resolve;
  });
  let complete!: (value: unknown) => void;
  const point = new Promise<unknown>((resolve) => {
    complete = resolve;
  });
  mock.exec = async () => {
    started();
    return point;
  };
  const controller = new AbortController();
  const click = host.invoke(
    'conv',
    'click',
    { tabId, ref: first.entries[0].ref },
    {
      signal: controller.signal,
    }
  );
  const rejected = expect(click).rejects.toThrow(/abort/i);
  await preparing;
  controller.abort();
  await rejected;
  let nextFinished = false;
  const next = host.invoke('conv', 'cdp', { tabId, method: 'Runtime.evaluate' }).then(() => {
    nextFinished = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(nextFinished).toBe(false);
  complete({ x: 20, y: 30 });
  await next;
  expect(contents.inputs).toHaveLength(0);
  await host.dispose();
});
it('永不 settle 的操作取消后在 grace 内保留队列，超时关闭 tab 并回收排队调用', async () => {
  const { host, tabId, contents } = await open();
  vi.useFakeTimers();
  let started!: () => void;
  const preparing = new Promise<void>((resolve) => {
    started = resolve;
  });
  mock.exec = async () => {
    started();
    return new Promise<never>(() => {});
  };
  const controller = new AbortController();
  const waiting = host.invoke(
    'conv',
    'wait',
    { tabId, kind: 'text', text: 'never' },
    {
      signal: controller.signal,
    }
  );
  const rejected = expect(waiting).rejects.toThrow(/abort/i);
  await preparing;
  let queuedError: unknown;
  const queued = host.invoke('conv', 'press_key', { tabId, key: 'Enter' }).catch((error) => {
    queuedError = error;
  });
  controller.abort();
  await rejected;
  await vi.advanceTimersByTimeAsync(1999);
  expect(contents.isDestroyed()).toBe(false);
  expect(queuedError).toBeUndefined();

  await vi.advanceTimersByTimeAsync(1);
  expect(contents.isDestroyed()).toBe(true);
  expect(queuedError).toBeInstanceOf(Error);
  expect(String(queuedError)).toMatch(/closed/i);
  await queued;
  expect(contents.inputs).toHaveLength(0);
  mock.exec = async () => 'ok';
  await expect(
    host.invoke('conv', 'navigate', { url: 'https://example.test/recovered' })
  ).resolves.toBeDefined();
  await host.dispose();
});
it('排队 caller 的取消立即拒绝，不必等待占用 tab 的底层操作退出', async () => {
  const { host, tabId, contents } = await open();
  vi.useFakeTimers();
  let started!: () => void;
  const preparing = new Promise<void>((resolve) => {
    started = resolve;
  });
  let complete!: (value: boolean) => void;
  const result = new Promise<boolean>((resolve) => {
    complete = resolve;
  });
  mock.exec = async () => {
    started();
    return result;
  };
  const waiting = host.invoke('conv', 'wait', { tabId, kind: 'text', text: 'ready' });
  await preparing;
  const controller = new AbortController();
  let queuedError: unknown;
  const queued = host
    .invoke('conv', 'press_key', { tabId, key: 'Enter' }, { signal: controller.signal })
    .catch((error) => {
      queuedError = error;
    });
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(queuedError).toBeInstanceOf(Error);
  expect(String(queuedError)).toMatch(/abort/i);
  complete(true);
  await Promise.all([waiting, queued]);
  expect(contents.inputs).toHaveLength(0);
  await host.dispose();
});
it('grace 内底层操作已退出则清掉回收计时器，不关闭仍可协作的 tab', async () => {
  const { host, tabId, contents } = await open();
  vi.useFakeTimers();
  let started!: () => void;
  const preparing = new Promise<void>((resolve) => {
    started = resolve;
  });
  let complete!: (value: boolean) => void;
  const result = new Promise<boolean>((resolve) => {
    complete = resolve;
  });
  mock.exec = async () => {
    started();
    return result;
  };
  const controller = new AbortController();
  const waiting = host.invoke(
    'conv',
    'wait',
    { tabId, kind: 'text', text: 'ready' },
    {
      signal: controller.signal,
    }
  );
  const rejected = expect(waiting).rejects.toThrow(/abort/i);
  await preparing;
  controller.abort();
  await rejected;
  complete(true);
  await expect(host.invoke('conv', 'cdp', { tabId, method: 'Runtime.evaluate' })).resolves.toEqual(
    {}
  );
  await vi.advanceTimersByTimeAsync(2000);
  expect(contents.isDestroyed()).toBe(false);
  await host.dispose();
});
it('取消的旧 tab 在 grace 内被关闭并同 id 重建时，超时不误关新 tab', async () => {
  const { host, tabId } = await open();
  vi.useFakeTimers();
  let started!: () => void;
  const preparing = new Promise<void>((resolve) => {
    started = resolve;
  });
  mock.exec = async () => {
    started();
    return new Promise<never>(() => {});
  };
  const controller = new AbortController();
  const waiting = host.invoke(
    'conv',
    'wait',
    { tabId, kind: 'text', text: 'never' },
    {
      signal: controller.signal,
    }
  );
  const rejected = expect(waiting).rejects.toThrow(/abort/i);
  await preparing;
  controller.abort();
  await rejected;
  await host.closeTab(tabId);
  mock.exec = async () => 'ok';
  await host.userNavigate(tabId, 'conv', 'https://example.test/reopened');

  await vi.advanceTimersByTimeAsync(2000);

  expect(mock.contents[1].isDestroyed()).toBe(false);
  await expect(host.invoke('conv', 'cdp', { tabId, method: 'Runtime.evaluate' })).resolves.toEqual(
    {}
  );
  await host.dispose();
});
it('grace 超时关闭 tab 后，迟到点击结果也不能向恢复后的 tab 发送原生输入', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async (script) => {
    const snapshotId = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
    return {
      text: 'Save',
      entries: [{ role: 'button', name: 'Save', depth: 0, ref: `e${snapshotId}_1`, kind: 'click' }],
      diagnostics: [],
      truncated: false,
    };
  };
  const snapshot = (await host.invoke('conv', 'read_elements', { tabId })) as {
    entries: { ref: string }[];
  };
  vi.useFakeTimers();
  let started!: () => void;
  const preparing = new Promise<void>((resolve) => {
    started = resolve;
  });
  let complete!: (point: unknown) => void;
  const point = new Promise<unknown>((resolve) => {
    complete = resolve;
  });
  mock.exec = async () => {
    started();
    return point;
  };
  const controller = new AbortController();
  const click = host.invoke(
    'conv',
    'click',
    { tabId, ref: snapshot.entries[0].ref },
    {
      signal: controller.signal,
    }
  );
  const rejected = expect(click).rejects.toThrow(/abort/i);
  await preparing;
  controller.abort();
  await rejected;
  await vi.advanceTimersByTimeAsync(2000);
  expect(contents.isDestroyed()).toBe(true);
  mock.exec = async () => 'ok';
  await host.invoke('conv', 'navigate', { url: 'https://example.test/recovered' });
  complete({ x: 20, y: 30 });
  await vi.advanceTimersByTimeAsync(100);
  expect(contents.inputs).toHaveLength(0);
  expect(mock.contents[1].inputs).toHaveLength(0);
  await host.dispose();
});
it.each(['destroyed', 'throwing'] as const)(
  '导航取消遇到 %s webContents 仍拒绝调用且不抛 Main 未捕获异常',
  async (mode) => {
    const { host, tabId, contents } = await open();
    let started!: () => void;
    const navigating = new Promise<void>((resolve) => {
      started = resolve;
    });
    let complete!: () => void;
    const loaded = new Promise<void>((resolve) => {
      complete = resolve;
    });
    contents.loadURL = async () => {
      started();
      return loaded;
    };
    const stop = vi.fn(() => {
      throw new Error('webContents already destroyed');
    });
    contents.stop = stop;
    const controller = new AbortController();
    const navigation = host.invoke(
      'conv',
      'navigate',
      { tabId, url: 'https://example.test/next' },
      {
        signal: controller.signal,
      }
    );
    const rejected = expect(navigation).rejects.toThrow(/abort/i);
    await navigating;
    if (mode === 'destroyed') contents.close();
    controller.abort();
    await rejected;
    expect(stop).toHaveBeenCalledTimes(mode === 'destroyed' ? 0 : 1);
    complete();
    await host.dispose();
  }
);
it('取消拖拽会释放已经按下的鼠标，不影响后续协作操作', async () => {
  const { host, tabId, contents } = await open();
  mock.exec = async () => ({ from: { x: 10, y: 20 }, to: { x: 100, y: 200 } });
  const controller = new AbortController();
  const send = contents.sendInputEvent.bind(contents);
  contents.sendInputEvent = (input: unknown) => {
    send(input);
    if ((input as { type: string }).type === 'mouseDown') controller.abort();
  };
  await expect(
    host.invoke(
      'conv',
      'drag',
      { tabId, fromX: 10, fromY: 20, toX: 100, toY: 200 },
      {
        signal: controller.signal,
      }
    )
  ).rejects.toThrow(/abort/i);
  await vi.waitFor(() =>
    expect(contents.inputs).toContainEqual(
      expect.objectContaining({ type: 'mouseUp', button: 'left' })
    )
  );
  await host.dispose();
});
it('已打开调试器时拒绝 Agent 取得控制权，不关闭用户调试会话', async () => {
  const { host, tabId, contents } = await open();
  const turn = new AbortController();
  host.setDevTools(tabId, true);
  const result = await host.invoke(
    'conv',
    'act',
    { tabId, steps: [{ action: 'press', key: 'Enter' }] },
    { turnSignal: turn.signal }
  );
  expect(result).toMatchObject({
    kind: 'browser_act_interrupted',
    step: null,
    completed: 0,
    error: expect.stringContaining('DevTools'),
  });
  expect(contents.inputs).toEqual([]);
  expect(host.state(tabId)).toMatchObject({ devtoolsOpen: true });
  expect(host.state(tabId).automation).toBeUndefined();
  await host.dispose();
});

it('DevTools 占用 CDP 时拒绝改设备模拟，但仍允许关闭设备预览', async () => {
  const { host, tabId } = await open();
  await host.setDevice(tabId, 'conv', { enabled: true, width: 393, height: 852 });
  host.setDevTools(tabId, true);
  await expect(
    host.setDevice(tabId, 'conv', { enabled: true, width: 440, height: 956 })
  ).rejects.toThrow(/DevTools/);
  expect(host.state(tabId).device).toMatchObject({ width: 393, height: 852 });
  await expect(host.setDevice(tabId, 'conv', { enabled: false })).resolves.toMatchObject({
    device: { enabled: false },
  });
  await host.dispose();
});
it('关闭走统一路径，不在搜索或持久恢复清单留下已关闭标签', async () => {
  const { host, tabId } = await open();
  await host.invoke('conv', 'close', { tabId });
  expect(host.listSearchableTabs().some((entry) => entry.tabId === tabId)).toBe(false);
  await host.dispose();
});
it('invoke 无 tabId 的 release 释放本会话全部保留标记，显式 tabId 只释放目标', async () => {
  const { host, tabId: first } = await open();
  await host.invoke('conv', 'lock', { tabId: first });
  await host.invoke('conv', 'navigate', { url: 'https://example.test/second', newTab: true });
  const second = host.state('conv').tabId;
  if (!second) throw new Error('No second tab');
  await host.invoke('conv', 'lock', { tabId: second });
  await host.navigate('other', 'https://example.test/other');
  const other = host.state('other').tabId;
  if (!other) throw new Error('No other tab');
  await host.invoke('other', 'lock', { tabId: other });

  expect(await host.invoke('conv', 'lock', { tabId: first, release: true })).toEqual({
    locked: false,
  });
  expect(host.state(first).locked).toBe(false);
  expect(host.state(second).locked).toBe(true);
  await host.invoke('conv', 'lock', { tabId: first });
  expect(await host.invoke('conv', 'lock', { release: true })).toEqual({ locked: false });
  expect(host.state(first).locked).toBe(false);
  expect(host.state(second).locked).toBe(false);
  expect(host.state(other).locked).toBe(true);
  await host.dispose();
});
