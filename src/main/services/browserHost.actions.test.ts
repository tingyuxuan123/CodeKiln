import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BROWSER_ACTION_BUDGET_MS } from '@shared/browser/actions';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  dir: '',
  contents: [] as any[],
  exec: (async () => 'ok') as (script: string) => Promise<unknown>,
}));
vi.mock('../windows/createAppWindow', () => ({ getWorkbenchView: () => null }));
vi.mock('./proxyConfig', () => ({ getProxyConfig: () => ({ attachSession: () => {} }) }));
vi.mock('electron', () => ({
  app: { getPath: () => mock.dir, isPackaged: false },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      webRequest: { onBeforeRequest() {} },
    }),
  },
  WebContentsView: class {
    webContents: any;
    constructor() {
      const listeners: Record<string, ((...args: any[]) => void)[]> = {};
      const contents = {
        id: mock.contents.length + 1,
        url: '',
        on: (name: string, fn: (...args: any[]) => void) => {
          listeners[name] = [...(listeners[name] ?? []), fn];
        },
        once: (name: string, fn: (...args: any[]) => void) => {
          listeners[name] = [...(listeners[name] ?? []), fn];
        },
        emit: (name: string, ...args: any[]) => {
          for (const fn of listeners[name] ?? []) fn(...args);
        },
        setWindowOpenHandler() {},
        getURL: () => contents.url,
        getTitle: () => 'Login',
        getUserAgent: () => 'MockAgent/1.0',
        isLoading: () => false,
        isDestroyed: () => false,
        navigationHistory: {
          clear() {},
          canGoBack: () => false,
          canGoForward: () => false,
        },
        executeJavaScript: (script: string) => mock.exec(script),
        loadURL: async (url: string) => {
          contents.url = url;
        },
        sendInputEvent: vi.fn(),
        insertText: vi.fn(async () => {}),
        debugger: {
          isAttached: () => false,
          attach() {},
          on() {},
          sendCommand: vi.fn(async (method: string) =>
            method === 'Page.captureScreenshot' ? { data: 'img' } : {}
          ),
        },
      };
      mock.contents.push(contents);
      this.webContents = contents;
    }
    setBackgroundColor() {}
    setBounds() {}
    getBounds() {
      return { x: 0, y: 0, width: 400, height: 800 };
    }
    setVisible() {}
  },
}));

import { BrowserHost } from './browserHost';

mock.dir = mkdtempSync(join(tmpdir(), 'browser-actions-'));
afterAll(() => rmSync(mock.dir, { recursive: true, force: true }));
beforeEach(() => {
  mock.contents.length = 0;
  mock.exec = async () => 'ok';
});

const open = async () => {
  const host = new BrowserHost();
  await host.userNavigate('tab-a', 'conv', 'https://example.com');
  const contents = mock.contents[0];
  return { host, contents };
};

it('失效引用不发送输入，错误提供当前页面的可用引用以便安全继续', async () => {
  const { host, contents } = await open();
  mock.exec = async (script) => {
    if (script.includes('const snapshotId =')) {
      return {
        text: '普通登录',
        entries: [{ ref: 'efresh_1', role: 'textbox', name: '账号', kind: 'fill', depth: 0 }],
        diagnostics: [],
        truncated: false,
      };
    }
    return { x: 10, y: 10 };
  };
  await expect(
    host.invoke('conv', 'act', { steps: [{ action: 'type', ref: 'eold_1', text: 'test-user' }] })
  ).resolves.toMatchObject({
    kind: 'browser_act_interrupted',
    completed: 0,
    step: { ordinal: 1, delivery: 'not-dispatched' },
    error: expect.stringContaining('stale'),
    observation: expect.stringContaining('efresh_1'),
  });
  expect(contents.sendInputEvent).not.toHaveBeenCalled();
  expect(contents.insertText).not.toHaveBeenCalled();
  await host.invoke('conv', 'act', {
    steps: [{ action: 'type', ref: 'efresh_1', text: 'test-user' }],
  });
  expect(contents.insertText).toHaveBeenCalledExactlyOnceWith('test-user');
});

it('批次中途找不到按钮时保留完成数，不重放先前输入，也不执行后续步骤', async () => {
  const { host, contents } = await open();
  mock.exec = async (script) => {
    if (script.includes('const snapshotId ='))
      return {
        text: '登录中',
        entries: [{ ref: 'efresh_1', role: 'textbox', name: '账号', kind: 'fill', depth: 0 }],
        diagnostics: [],
        truncated: false,
      };
    return { x: 10, y: 10 };
  };
  await expect(
    host.invoke('conv', 'act', {
      steps: [
        { action: 'type', target: '账号', text: 'test-user' },
        { action: 'click', target: '登录', role: 'button' },
        { action: 'type', target: '账号', text: 'must-not-run' },
      ],
    })
  ).resolves.toMatchObject({
    kind: 'browser_act_interrupted',
    completed: 1,
    step: { ordinal: 2, delivery: 'not-dispatched' },
    error: expect.stringContaining('Target not found'),
    observation: expect.stringContaining('账号'),
  });
  expect(contents.insertText).toHaveBeenCalledExactlyOnceWith('test-user');
  expect(
    contents.sendInputEvent.mock.calls.some(([event]: any[]) => event.type === 'mouseDown')
  ).toBe(false);
});

it('失败反馈没有展示的引用仍不可执行', async () => {
  const { host, contents } = await open();
  mock.exec = async () => ({
    text: '',
    entries: Array.from({ length: 45 }, (_, i) => ({
      ref: `efresh_${i + 1}`,
      role: 'button',
      name: `Button ${i + 1}`,
      kind: 'click',
      depth: 0,
    })),
    diagnostics: [],
    truncated: false,
  });
  const params = (ref: string) => ({ steps: [{ action: 'click', ref }] });
  await expect(host.invoke('conv', 'act', params('eold_1'))).resolves.toMatchObject({
    observation: expect.stringContaining('efresh_40'),
  });
  await expect(host.invoke('conv', 'act', params('efresh_45'))).resolves.toMatchObject({
    error: expect.stringContaining('stale'),
  });
  expect(contents.sendInputEvent).not.toHaveBeenCalled();
});

it('人工介入导致批次停止时不再读取页面或继续输入', async () => {
  const { host, contents } = await open();
  let reads = 0;
  mock.exec = async (script) => {
    if (script.includes('const snapshotId =')) {
      reads++;
      return {
        text: '',
        entries: [{ ref: 'efresh_1', role: 'textbox', name: '账号', kind: 'fill', depth: 0 }],
        diagnostics: [],
        truncated: false,
      };
    }
    contents.emit('input-event', {}, { type: 'mouseDown' });
    return { x: 10, y: 10 };
  };
  await expect(
    host.invoke('conv', 'act', { steps: [{ action: 'type', target: '账号', text: 'test-user' }] })
  ).resolves.toMatchObject({
    completed: 0,
    step: { ordinal: 1, delivery: 'not-dispatched' },
    error: expect.stringContaining('User changed the page'),
  });
  expect(reads).toBe(1);
  expect(contents.sendInputEvent).not.toHaveBeenCalled();
  expect(contents.insertText).not.toHaveBeenCalled();
});

it.each(['cancel', 'budget'] as const)(
  '%s 只结束批次等待，回执区分已完成、可能投递和未执行',
  async (reason) => {
    vi.useFakeTimers();
    const secondDispatched = Promise.withResolvers<void>();
    const releaseSecond = Promise.withResolvers<void>();
    try {
      const { host } = await open();
      let dispatched = 0;
      mock.exec = async (script) => {
        if (script.includes('window.scrollBy') && ++dispatched === 2) {
          secondDispatched.resolve();
          await releaseSecond.promise;
        }
        return 'ok';
      };
      const controller = new AbortController();
      const result = host
        .invoke(
          'conv',
          'act',
          {
            steps: [
              { action: 'scroll', direction: 'right' },
              { action: 'scroll', direction: 'left' },
              { action: 'scroll', direction: 'down' },
            ],
          },
          { signal: controller.signal }
        )
        .catch((error: unknown) => error);

      await secondDispatched.promise;
      if (reason === 'cancel') controller.abort(new Error('Browser action cancelled'));
      else await vi.advanceTimersByTimeAsync(BROWSER_ACTION_BUDGET_MS);
      expect(await result).toMatchObject({
        kind: 'browser_act_interrupted',
        completed: 1,
        step: { ordinal: 2, delivery: 'possibly-dispatched' },
        error: expect.stringMatching(/cancelled|budget exceeded/),
      });

      releaseSecond.resolve();
      // 排在后面的调用要等旧批次退出；旧批次不能补跑第 3 步。
      await host.invoke('conv', 'bounding_box', { ref: 'unused' }).catch(() => {});
      expect(dispatched).toBe(2);
    } finally {
      releaseSecond.resolve();
      vi.useRealTimers();
    }
  }
);

it('同 tab 跨文档导航后重置增量基线：返回最多 40 个新控件而非 15 个，且不报旧页 Gone', async () => {
  const { host, contents } = await open();
  let page = 1;
  contents.loadURL = async (url: string) => {
    contents.url = url;
    page = 2;
    contents.emit('did-navigate');
  };
  mock.exec = async (script) => {
    const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
    if (page === 1) {
      return {
        text: 'Page 1',
        entries: Array.from({ length: 5 }, (_, i) => ({
          ref: `e${id}_${i + 1}`,
          role: 'button',
          name: `Old ${i + 1}`,
          kind: 'click',
          depth: 0,
        })),
        diagnostics: [],
        truncated: false,
      };
    }
    return {
      text: 'Page 2',
      entries: Array.from({ length: 35 }, (_, i) => ({
        ref: `e${id}_${i + 1}`,
        role: 'button',
        name: `New ${i + 1}`,
        kind: 'click',
        depth: 0,
      })),
      diagnostics: [],
      truncated: false,
    };
  };
  await host.invoke('conv', 'read_elements', {});
  const navigated = (await host.invoke('conv', 'navigate', {
    url: 'https://example.com/page2',
  })) as { observation: string };
  expect(navigated.observation).toContain('New 35');
  expect(navigated.observation).not.toContain('Gone:');
});

it('短 ref 生成（无 36 位 UUID 膨胀）且空输入框 / 已选区输入框跳过 Meta+A 与 Backspace', async () => {
  const { host, contents } = await open();
  let preparedPayload: Record<string, unknown> = { x: 10, y: 10, value: '', selected: false };
  let retainedRef = '';
  mock.exec = async (script) => {
    if (script.includes('const snapshotId =')) {
      const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
      const ref = retainedRef || `e${id}_1`;
      return {
        text: '',
        entries: [{ ref, role: 'textbox', name: 'Email', kind: 'fill', depth: 0 }],
        diagnostics: [],
        truncated: false,
      };
    }
    return preparedPayload;
  };
  const read = (await host.invoke('conv', 'read_elements', {})) as { entries: { ref: string }[] };
  const ref = read.entries[0].ref;
  retainedRef = ref;
  expect(ref.length).toBeLessThanOrEqual(16);

  // 空输入框：直接 insertText，不发 Meta+A / Backspace
  await host.invoke('conv', 'type', { ref, text: 'a@b.com' });
  expect(contents.sendInputEvent).not.toHaveBeenCalled();
  expect(contents.insertText).toHaveBeenCalledWith('a@b.com');

  // 非空但页内已全选：同样跳过 Meta+A / Backspace，直接 insertText 覆盖
  contents.insertText.mockClear();
  preparedPayload = { x: 10, y: 10, value: 'old', selected: true };
  await host.invoke('conv', 'type', { ref, text: 'new@b.com' });
  expect(contents.sendInputEvent).not.toHaveBeenCalled();
  expect(contents.insertText).toHaveBeenCalledWith('new@b.com');

  // 目标文本为空字符串时仍需清空，走 Backspace
  contents.insertText.mockClear();
  await host.invoke('conv', 'type', { ref, text: '' });
  expect(contents.sendInputEvent).toHaveBeenCalled();
});

it('连续 ref 填表合批不在步间反复跑 settle 脚本，且最终观察合并为单次脚本执行', async () => {
  const { host } = await open();
  const scripts: string[] = [];
  mock.exec = async (script) => {
    scripts.push(script);
    if (script.includes('const snapshotId =')) {
      const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
      return {
        text: '',
        entries: [
          { ref: `e${id}_1`, role: 'textbox', name: 'User', kind: 'fill', depth: 0 },
          { ref: `e${id}_2`, role: 'textbox', name: 'Pass', kind: 'fill', depth: 0 },
        ],
        diagnostics: [],
        truncated: false,
      };
    }
    return { x: 10, y: 10, value: '', selected: false };
  };
  const read = (await host.invoke('conv', 'read_elements', {})) as { entries: { ref: string }[] };
  scripts.length = 0;

  await host.invoke('conv', 'act', {
    steps: [
      { action: 'fill', ref: read.entries[0].ref, text: 'alice' },
      { action: 'fill', ref: read.entries[1].ref, text: 'secret' },
    ],
  });

  // 2 次 pagePrepareInputScript + 1 次合并的 observeAction（含 settle + read），共 3 次
  expect(scripts).toHaveLength(3);
  expect(scripts[2]).toContain('MutationObserver');
  expect(scripts[2]).toContain('const snapshotId =');
});

it('导航在 dom-ready 后若子资源阻塞 onload，短宽限后快速放行而不卡死 30s', async () => {
  vi.useFakeTimers();
  try {
    const { host, contents } = await open();
    const started = Promise.withResolvers<void>();
    let resolveLoad!: () => void;
    contents.loadURL = () => {
      started.resolve();
      return new Promise<void>((resolve) => {
        resolveLoad = resolve;
      });
    };
    mock.exec = async () => ({ text: 'Loaded', entries: [], diagnostics: [], truncated: false });

    const nav = host.invoke('conv', 'navigate', { url: 'https://example.com/heavy' });
    await started.promise;
    contents.url = 'https://example.com/heavy';
    contents.emit('dom-ready');
    await vi.advanceTimersByTimeAsync(1500);
    await expect(nav).resolves.toMatchObject({ url: 'https://example.com/heavy' });
    resolveLoad();
  } finally {
    vi.useRealTimers();
  }
});

it('子资源未结束时，已就绪主框架可返回首屏引用并完成一次点击', async () => {
  vi.useFakeTimers();
  const slow = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const pending: Promise<unknown>[] = [];
  try {
    const { host, contents } = await open();
    let clicked = false;
    mock.exec = async (script) => {
      const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1];
      if (!id) return { x: 20, y: 30 };
      return {
        text: clicked ? '已确认' : '',
        entries: [{ ref: `e${id}_1`, role: 'button', name: '确认', kind: 'click', depth: 0 }],
        diagnostics: [],
        truncated: false,
      };
    };
    contents.mainFrame = {
      isDestroyed: () => false,
      executeJavaScript: (s: string) => mock.exec(s),
    };
    contents.isLoading = () => true;
    contents.loadURL = (url: string) => {
      contents.url = url;
      started.resolve();
      return slow.promise;
    };
    // Electron's WebContents JS waits for did-stop-loading, even after dom-ready.
    contents.executeJavaScript = async (script: string) => {
      await slow.promise;
      return mock.exec(script);
    };
    contents.sendInputEvent.mockImplementation((input: { type: string }) => {
      if (input.type === 'mouseUp') clicked = true;
    });
    const navigated = vi.fn();
    pending.push(
      host.invoke('conv', 'navigate', { url: 'https://example.com/heavy' }).then(navigated)
    );
    await started.promise;
    contents.emit('did-navigate');
    contents.emit('dom-ready');
    await vi.advanceTimersByTimeAsync(1600);
    expect(navigated).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        observation: expect.stringContaining('确认'),
      })
    );
    const ref = /\[ref=(e[^\]]+)\]/.exec(navigated.mock.calls[0][0].observation)?.[1];
    expect(ref).toBeDefined();

    const clickedResult = vi.fn();
    pending.push(host.invoke('conv', 'click', { ref }).then(clickedResult));
    await vi.advanceTimersByTimeAsync(500);
    expect(clickedResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        observation: expect.stringContaining('已确认'),
      })
    );
    expect(
      contents.sendInputEvent.mock.calls.filter(
        ([input]: [{ type: string }]) => input.type === 'mouseUp'
      )
    ).toHaveLength(1);
  } finally {
    slow.resolve();
    await vi.advanceTimersByTimeAsync(500);
    await Promise.allSettled(pending);
    vi.useRealTimers();
  }
});

it('新主文档导航尚未就绪时，不再用上一页的主框架读取当前回执', async () => {
  const { host, contents } = await open();
  const oldFrame = vi.fn(async () => ({
    text: '旧页面',
    entries: [],
    diagnostics: [],
    truncated: false,
  }));
  contents.mainFrame = { isDestroyed: () => false, executeJavaScript: oldFrame };
  contents.isLoading = () => true;
  contents.emit('dom-ready');
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  mock.exec = async () => ({ text: '新页面', entries: [], diagnostics: [], truncated: false });

  await expect(
    host.invoke('conv', 'navigate', { url: 'https://example.com/next' })
  ).resolves.toMatchObject({
    observation: expect.stringContaining('新页面'),
  });
  expect(oldFrame).not.toHaveBeenCalled();
});

it('可见未遮挡 tab 常规截图走 fromSurface + jpeg 不闪屏，隐藏 tab 仍走 captureBeyondViewport', async () => {
  const { host, contents } = await open();
  contents.emit('dom-ready');
  host.setViewport('tab-a', 'conv', { x: 0, y: 0, width: 400, height: 800 }, false);
  contents.debugger.sendCommand.mockClear();

  const visibleShot = (await host.invoke('conv', 'screenshot', { tabId: 'tab-a' })) as {
    mimeType: string;
  };
  expect(visibleShot.mimeType).toBe('image/jpeg');
  expect(contents.debugger.sendCommand).toHaveBeenCalledWith(
    'Page.captureScreenshot',
    expect.objectContaining({
      format: 'jpeg',
      captureBeyondViewport: false,
      fromSurface: true,
    })
  );

  // 隐藏后自动改走 captureBeyondViewport: true
  host.setViewport('tab-a', 'conv', null);
  contents.debugger.sendCommand.mockClear();
  await host.invoke('conv', 'screenshot', { tabId: 'tab-a' });
  expect(contents.debugger.sendCommand).toHaveBeenCalledWith(
    'Page.captureScreenshot',
    expect.objectContaining({
      format: 'jpeg',
      captureBeyondViewport: true,
    })
  );
});

it('SPA 导航首扫空白时自动等待首屏挂载并重扫，直接返回挂载后的控件', async () => {
  const { host } = await open();
  let mounted = false;
  mock.exec = async (script) => {
    if (script.includes('__ensoWaitContent')) {
      mounted = true;
      return true;
    }
    if (script.includes('const snapshotId =')) {
      const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
      return mounted
        ? {
            text: '欢迎登录',
            entries: [
              { ref: `e${id}_1`, role: 'button', name: '账号密码登录', kind: 'click', depth: 0 },
            ],
            diagnostics: [],
            truncated: false,
          }
        : { text: '', entries: [], diagnostics: [], truncated: false };
    }
    return 'ok';
  };
  const navigated = (await host.invoke('conv', 'navigate', {
    url: 'http://localhost:5173/',
  })) as { observation: string };
  expect(mounted).toBe(true);
  expect(navigated.observation).toContain('账号密码登录');
});

it('browser_device 切换设备后直接返回新视口的页面反馈和可用引用', async () => {
  const { host, contents } = await open();
  contents.emit('dom-ready');
  mock.exec = async (script) => {
    const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
    return {
      text: '移动端登录',
      entries: [{ ref: `e${id}_1`, role: 'button', name: '立即登录', kind: 'click', depth: 0 }],
      diagnostics: [],
      truncated: false,
    };
  };
  const result = (await host.invoke('conv', 'device', {
    tabId: 'tab-a',
    device: { enabled: true, profileId: 'iphone-14-pro' },
  })) as { observation: string; device: { enabled: boolean } };
  expect(result.device.enabled).toBe(true);
  expect(result.observation).toContain('立即登录');
  expect(result.observation).not.toContain('Gone:');
});

it('browser_act 常规控件未命中 target 时，自动通过页内可见文本叶子兜底命中并点击', async () => {
  const { host, contents } = await open();
  mock.exec = async (script) => {
    if (script.includes('const snapshotId =')) {
      return { text: '用户协议 同意', entries: [], diagnostics: [], truncated: false };
    }
    if (script.includes('__ensoFallbackTarget')) {
      return { ref: 'efb_1' };
    }
    return { x: 50, y: 60 };
  };
  const result = (await host.invoke('conv', 'act', {
    steps: [{ action: 'click', target: '同意' }],
  })) as { completed: number };
  expect(result.completed).toBe(1);
  expect(contents.sendInputEvent).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'mouseDown', x: 50, y: 60 })
  );
});

it('尚未打开页面时调用 browser_device 自动建 tab 保存设备配置，后续 navigate 直接沿用', async () => {
  const host = new BrowserHost();
  const state = (await host.invoke('conv-fresh', 'device', {
    device: { enabled: true, profileId: 'iphone-14-pro' },
  })) as { tabId: string; device: { enabled: boolean; profileId?: string } };
  expect(state.tabId).toBeTruthy();
  expect(state.device.enabled).toBe(true);
  expect(state.device.profileId).toBe('iphone-14-pro');

  mock.exec = async () => ({ text: 'Login', entries: [], diagnostics: [], truncated: false });
  const nav = (await host.invoke('conv-fresh', 'navigate', { url: 'http://localhost:5173/' })) as {
    tabId: string;
  };
  expect(nav.tabId).toBe(state.tabId);
  expect(host.state(state.tabId).device?.enabled).toBe(true);
});

it('页面已出现可见弹窗变化时，后台挂起请求不误报「仍在加载请 browser_wait」警告', async () => {
  vi.useFakeTimers();
  try {
    const { host, contents } = await open();
    let dbgMessage: ((event: unknown, method: string, params: unknown) => void) | undefined;
    contents.debugger.on = (name: string, fn: any) => {
      if (name === 'message') dbgMessage = fn;
    };
    contents.emit('dom-ready');
    let clicked = false;
    mock.exec = async (script) => {
      if (script.includes('const snapshotId =')) {
        const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
        return clicked
          ? {
              text: '设置登录密码',
              entries: [
                { ref: `e${id}_1`, role: 'button', name: '暂时跳过', kind: 'click', depth: 0 },
              ],
              diagnostics: [],
              truncated: false,
            }
          : {
              text: '登录',
              entries: [
                { ref: `e${id}_1`, role: 'button', name: '立即登录', kind: 'click', depth: 0 },
              ],
              diagnostics: [],
              truncated: false,
            };
      }
      return { x: 20, y: 30 };
    };
    const origSend = contents.sendInputEvent;
    contents.sendInputEvent = vi.fn((input: any) => {
      origSend(input);
      if (input.type === 'mouseUp') {
        clicked = true;
        // 模拟点击登录后存在一个未结束的后台 Fetch 请求
        dbgMessage?.({}, 'Network.requestWillBeSent', { requestId: 'bg-1', type: 'Fetch' });
      }
    });

    const read = (await host.invoke('conv', 'read_elements', {})) as { entries: { ref: string }[] };
    const promise = host.invoke('conv', 'click', { ref: read.entries[0].ref }) as Promise<{
      observation: string;
      notice?: string;
    }>;
    await vi.advanceTimersByTimeAsync(1500);
    const res = await promise;
    expect(res.observation).toContain('暂时跳过');
    expect(res.notice).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it('browser_wait 超时时附带当前页面可见控件与可用 ref，不必再额外读取页面', async () => {
  vi.useFakeTimers();
  try {
    const { host } = await open();
    mock.exec = async (script) => {
      if (script.includes('const snapshotId =')) {
        const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
        return {
          text: '设置登录密码',
          entries: [{ ref: `e${id}_1`, role: 'button', name: '暂时跳过', kind: 'click', depth: 0 }],
          diagnostics: [],
          truncated: false,
        };
      }
      return false;
    };
    const waiting = host
      .invoke('conv', 'wait', { kind: 'text', text: '首页', timeoutMs: 300 })
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(500);
    const err = (await waiting) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('timed out');
    expect(err.message).toContain('设置登录密码');
    expect(err.message).toContain('暂时跳过');
    const refMatch = /\[ref=(e[^\]]+)\]/.exec(err.message);
    expect(refMatch).toBeTruthy();
    // 超时附带的 ref 可直接用于后续点击
    vi.useRealTimers();
    mock.exec = async () => ({ x: 10, y: 20 });
    await expect(host.invoke('conv', 'click', { ref: refMatch![1] })).resolves.toBeDefined();
  } finally {
    vi.useRealTimers();
  }
});

it('等待目标文本期间弹出阻塞弹窗且网络空闲时，提前中止等待并返回弹窗按钮，不干等 8s', async () => {
  vi.useFakeTimers();
  try {
    const { host } = await open();
    mock.exec = async (script) => {
      if (script.includes('const snapshotId =')) {
        const id = /const snapshotId = "([^"]+)"/.exec(script)?.[1] ?? 'x';
        return {
          text: '设置登录密码 暂时跳过 去设置',
          entries: [
            { ref: `e${id}_1`, role: 'button', name: '暂时跳过', kind: 'click', depth: 0 },
            { ref: `e${id}_2`, role: 'button', name: '去设置', kind: 'click', depth: 0 },
          ],
          diagnostics: [],
          truncated: false,
        };
      }
      return 'blocked-by-modal';
    };
    const waiting = host
      .invoke('conv', 'wait', { kind: 'text', text: '车辆管理', timeoutMs: 8000 })
      .catch((error: unknown) => error);
    // 推进 1s（远小于 8000ms）就应该已经提前退出
    await vi.advanceTimersByTimeAsync(1000);
    const err = (await waiting) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/dialog|modal/i);
    expect(err.message).toContain('暂时跳过');
  } finally {
    vi.useRealTimers();
  }
});

it('browser_act 找不到 target 且页面静止无在途请求时提前结束，不空转 3 秒', async () => {
  vi.useFakeTimers();
  try {
    const { host } = await open();
    mock.exec = async (script) => {
      if (script.includes('const snapshotId =')) {
        return {
          text: '登录页面',
          entries: [{ ref: 'e1_1', role: 'button', name: '立即登录', kind: 'click', depth: 0 }],
          diagnostics: [],
          truncated: false,
        };
      }
      return null;
    };
    const act = host.invoke('conv', 'act', {
      steps: [{ action: 'click', target: '账号密码登录' }],
    });
    // 推进 1s（远小于 3000ms）即应提前报错返回
    await vi.advanceTimersByTimeAsync(1000);
    await expect(act).resolves.toMatchObject({
      kind: 'browser_act_interrupted',
      error: expect.stringContaining('Target not found'),
    });
  } finally {
    vi.useRealTimers();
  }
});
