import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChromeCdpEngine } from './cdpEngine';
import type { ManagedTabGroup } from './tabGroup';

const evaluate = {
  tabId: 10,
  method: 'Runtime.evaluate',
  params: { expression: '1+1', awaitPromise: true, returnByValue: true },
};
const shot = { tabId: 10, method: 'Page.captureScreenshot', params: { format: 'jpeg' } };
const mouse = {
  tabId: 10,
  method: 'Input.dispatchMouseEvent',
  params: { type: 'mousePressed', x: 240, y: 310, button: 'left' },
};

describe('ChromeCdpEngine turn-locked overlay and pointer mirroring', () => {
  const sentMessages: Array<{ tabId: number; payload: Record<string, unknown> }> = [];
  const cdpCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const originalChrome = (globalThis as Record<string, unknown>).chrome;
  const takeover = vi.fn();
  const checkGroup = vi.fn(async (tabId: number, _allowBlank?: boolean) => ({
    id: tabId,
    windowId: 1,
    url: 'https://a.test',
  }));
  const drawImage = vi.fn();
  let onDetach: (source: { tabId: number }, reason: string) => void;

  beforeEach(() => {
    sentMessages.length = 0;
    cdpCalls.length = 0;
    vi.clearAllMocks();
    checkGroup.mockReset();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 1920, height: 1080, close: vi.fn() }))
    );
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return { drawImage };
        }
        async convertToBlob() {
          return new Blob(['thumb']);
        }
      }
    );
    (globalThis as Record<string, unknown>).chrome = {
      debugger: {
        onDetach: {
          addListener: (fn: typeof onDetach) => {
            onDetach = fn;
          },
        },
        attach: vi.fn(async () => {}),
        detach: vi.fn(async () => {}),
        sendCommand: vi.fn(async (_target, method: string, params?: Record<string, unknown>) => {
          cdpCalls.push({ method, params });
          if (method === 'Page.captureScreenshot') return { data: 'abc' };
          return {};
        }),
      },
      tabs: {
        update: vi.fn(async () => ({})),
        remove: vi.fn(async () => {}),
        sendMessage: vi.fn(async (tabId: number, payload: Record<string, unknown>) => {
          sentMessages.push({ tabId, payload });
          return { ok: true, hidden: payload.active === false };
        }),
      },
      windows: { update: vi.fn(async () => {}) },
      scripting: {
        executeScript: vi.fn(async () => []),
      },
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    (globalThis as Record<string, unknown>).chrome = originalChrome;
  });

  function createEngine(onPreview?: (tabId: number, dataUrl: string) => void) {
    const fakeGroup = {
      isManagedTab: vi.fn(async () => true),
      assertManagedTab: checkGroup,
    } as unknown as ManagedTabGroup;
    return new ChromeCdpEngine(
      fakeGroup,
      takeover,
      () => ({
        assistantName: '小满',
        avatarEmoji: '✨',
      }),
      onPreview
    );
  }

  it('ignores mid-turn active:false while turnActive is true, and atomically pauses/restores around screenshot', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    await engine.showWorkingOverlay(10, '工作中...');

    // Stale/mid-turn active:false must NOT hide the Notch while turnActive is true
    await engine.execute('overlay.update', { tabId: 10, active: false });
    expect(sentMessages.at(-1)?.payload.active).toBe(true);

    // Screenshot atomically hides then immediately restores overlay
    const countBefore = sentMessages.length;
    await engine.execute('cdp', { tabId: 10, method: 'Page.captureScreenshot', params: {} });
    const duringShot = sentMessages.slice(countBefore).map((m) => m.payload.active);
    expect(duringShot).toEqual([false, true]);

    // Clearing overlays at turn end dismisses it
    await engine.clearAllOverlays();
    expect(sentMessages.at(-1)?.payload.active).toBe(false);
    expect(chrome.debugger.detach).toHaveBeenCalledWith({ tabId: 10 });
    expect(engine.isAttached(10)).toBe(false);
  });

  it('mirrors CDP mousePressed and insertText into visual click and fill pointer cues', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);

    await engine.execute('cdp', {
      tabId: 10,
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mousePressed', x: 240, y: 310, button: 'left' },
    });
    expect(sentMessages.at(-1)?.payload.pointer).toMatchObject({
      x: 240,
      y: 310,
      kind: 'click',
    });

    vi.useFakeTimers();
    vi.advanceTimersByTime(420);
    await engine.execute('cdp', {
      tabId: 10,
      method: 'Input.insertText',
      params: { text: '供方送至需方' },
    });
    expect(sentMessages.at(-1)?.payload.pointer).toMatchObject({
      x: 240,
      y: 310,
      kind: 'fill',
    });
    await engine.execute('overlay.update', {
      tabId: 10,
      active: true,
      pointer: { x: 1, y: 2, kind: 'fill', textPreview: '供方送至需方' },
    });
    expect(JSON.stringify(sentMessages)).not.toContain('供方送至需方');
  });

  it('emits live JPEG preview thumbnails on screenshot and post-action CDP commands', async () => {
    const previews: Array<{ tabId: number; dataUrl: string }> = [];
    const engine = createEngine((tabId, dataUrl) => previews.push({ tabId, dataUrl }));
    engine.setTurnActive(true);

    // First CDP action attaches debugger and triggers immediate preview thumbnail
    await engine.execute('cdp', evaluate);
    const thumb = { tabId: 10, dataUrl: `data:image/jpeg;base64,${btoa('thumb')}` };
    await vi.waitFor(() => expect(previews).toEqual([thumb]));
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 480, 270);

    // Never publish the original full-resolution screenshot to the panel.
    previews.length = 0;
    await engine.execute('cdp', {
      tabId: 10,
      method: 'Page.captureScreenshot',
      params: { format: 'png' },
    });
    await vi.waitFor(() => expect(previews).toEqual([thumb]));
  });

  it('未授权或已停止时不允许任何新操作；同轮 running 不重置租约', async () => {
    const engine = createEngine();
    await expect(engine.execute('cdp', evaluate)).rejects.toThrow();
    engine.setTurnActive(true);
    const signal = engine.turnSignal();
    engine.setTurnActive(true);
    expect(engine.turnSignal()).toBe(signal);
    void engine.detachAll();
    expect(signal?.aborted).toBe(true);
    await expect(engine.execute('tabs.focus', { tabId: 10 })).rejects.toThrow();
    await engine.showWorkingOverlay(10);
    expect(sentMessages).toEqual([]);
    expect(chrome.debugger.attach).not.toHaveBeenCalled();
  });

  it('初始空白页的激活事件不注入脚本，也不应意外撤销同页排队的管理操作', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    checkGroup.mockImplementation(async (id, allowBlank) => {
      if (!allowBlank) throw new Error('blank');
      return { id, windowId: 1, url: 'about:blank' };
    });
    const restore = engine.restoreOverlayIfActive(10);
    await expect(engine.execute('tabs.focus', { tabId: 10 })).resolves.toMatchObject({ ok: true });
    await restore;
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
    expect(engine.isTracking(10)).toBe(true);
  });

  it('等待分组校验的任务也被跟踪，停止后新一轮不会复活旧任务', async () => {
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof checkGroup>>>();
    checkGroup.mockReturnValueOnce(gate.promise);
    const engine = createEngine();
    engine.setTurnActive(true);
    const pending = engine.execute('cdp', evaluate);
    await vi.waitFor(() => expect(checkGroup).toHaveBeenCalled());
    expect(engine.isTracking(10)).toBe(true);
    await engine.clearAllOverlays();
    engine.setTurnActive(true);
    gate.resolve({ id: 10, windowId: 1, url: 'https://a.test' });
    await expect(pending).rejects.toThrow();
    expect(chrome.debugger.attach).not.toHaveBeenCalled();
    expect(sentMessages.some(({ payload }) => payload.active)).toBe(false);
  });

  it('并发命令只 attach 一次，旧代 attach 晚到先 detach 再允许新代接管', async () => {
    const gate = Promise.withResolvers<void>();
    vi.mocked(chrome.debugger.attach).mockReturnValueOnce(gate.promise);
    const engine = createEngine();
    engine.setTurnActive(true);
    const old = Promise.allSettled([
      engine.execute('cdp', evaluate),
      engine.execute('cdp', evaluate),
    ]);
    await vi.waitFor(() => expect(chrome.debugger.attach).toHaveBeenCalled());
    expect(chrome.debugger.attach).toHaveBeenCalledTimes(1);
    const clean = engine.detachAll();
    engine.setTurnActive(true);
    const current = Promise.all([engine.execute('cdp', evaluate), engine.execute('cdp', evaluate)]);
    gate.resolve();
    expect((await old).map((v) => v.status)).toEqual(['rejected', 'rejected']);
    await Promise.all([clean, current]);
    expect(chrome.debugger.detach).toHaveBeenCalledTimes(1);
    expect(chrome.debugger.attach).toHaveBeenCalledTimes(2);
    expect(cdpCalls).toHaveLength(2);
  });

  it('逐请求撤销会回收迟到的 attach，不会影响同轮后续命令', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    const controller = new AbortController();
    vi.mocked(chrome.debugger.attach).mockImplementationOnce(async () => {
      controller.abort();
    });
    await expect(engine.execute('cdp', evaluate, controller.signal)).rejects.toThrow();
    expect(cdpCalls).toHaveLength(0);
    expect(chrome.debugger.detach).toHaveBeenCalledTimes(1);
    await engine.execute('cdp', evaluate);
    expect(cdpCalls).toHaveLength(1);
  });

  it('不抢别的 debugger；丢失调试连接后不自动重试带副作用的命令', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    vi.mocked(chrome.debugger.attach).mockRejectedValueOnce(
      new Error('Another debugger is already attached')
    );
    await expect(engine.execute('cdp', mouse)).rejects.toThrow();
    expect(cdpCalls).toHaveLength(0);
    vi.mocked(chrome.debugger.sendCommand).mockRejectedValueOnce(
      new Error('Debugger is not attached')
    );
    await expect(engine.execute('cdp', mouse)).rejects.toThrow();
    expect(chrome.debugger.sendCommand).toHaveBeenCalledTimes(1);
    expect(engine.isTurnActive()).toBe(false);
  });

  it('用户取消调试时同步撤销整轮，正在截图的任务不能恢复覆层或投递缩略图', async () => {
    const preview = vi.fn();
    const engine = createEngine(preview);
    engine.setTurnActive(true);
    await engine.showWorkingOverlay(10);
    const gate = Promise.withResolvers<unknown>();
    vi.mocked(chrome.debugger.sendCommand).mockReturnValueOnce(gate.promise);
    const pending = engine.execute('cdp', shot);
    await vi.waitFor(() => expect(chrome.debugger.sendCommand).toHaveBeenCalled());
    onDetach({ tabId: 10 }, 'canceled_by_user');
    expect(engine.isTurnActive()).toBe(false);
    expect(takeover).toHaveBeenCalledWith(10, 'debugger-detached');
    gate.resolve({ data: 'abc' });
    await expect(pending).rejects.toThrow();
    expect(sentMessages.at(-1)?.payload.active).toBe(false);
    expect(preview).not.toHaveBeenCalled();
  });

  it('截图必须确认立即隐藏，拒绝只有旧版 ok 回执的覆层', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    await engine.showWorkingOverlay(10);
    vi.mocked(chrome.tabs.sendMessage).mockResolvedValueOnce({ ok: true });
    await expect(engine.execute('cdp', shot)).rejects.toThrow();
    expect(cdpCalls).toHaveLength(0);
  });

  it('同一 tab 预览和截图串行，较旧预览不再覆盖新图', async () => {
    const preview = vi.fn();
    const engine = createEngine(preview);
    engine.setTurnActive(true);
    await engine.execute('cdp', mouse);
    const gate = Promise.withResolvers<unknown>();
    vi.mocked(chrome.debugger.sendCommand).mockReturnValueOnce(gate.promise);
    const pending = engine.capturePreviewIfDue(10, true);
    await vi.waitFor(() => expect(chrome.debugger.sendCommand).toHaveBeenCalledTimes(2));
    const next = engine.execute('cdp', shot);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(chrome.debugger.sendCommand).toHaveBeenCalledTimes(2);
    gate.resolve({ data: 'abc' });
    await Promise.all([pending, next]);
    await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
  });

  it('脱组后不再发送调试命令，也不通过窗口更新夺回焦点', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    vi.mocked(chrome.debugger.attach).mockImplementationOnce(async () => {
      checkGroup.mockRejectedValue(new Error('not managed'));
    });
    await expect(engine.execute('cdp', evaluate)).rejects.toThrow();
    expect(cdpCalls).toHaveLength(0);
    expect(chrome.debugger.detach).toHaveBeenCalledTimes(1);
    expect(engine.isTurnActive()).toBe(false);
    expect(takeover).toHaveBeenCalledWith(10, 'tab-ungrouped');
    checkGroup.mockReset();
    engine.setTurnActive(true);
    vi.mocked(chrome.tabs.update).mockImplementationOnce(async () => {
      checkGroup.mockRejectedValue(new Error('not managed'));
      return { id: 10, groupId: -1, windowId: 1, active: true };
    });
    await expect(engine.execute('tabs.focus', { tabId: 10 })).rejects.toThrow();
    expect(chrome.windows.update).not.toHaveBeenCalled();
  });

  it('单独取消截图后旧任务不恢复覆层，下一项授权指令会恢复工作状态', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    await engine.showWorkingOverlay(10);
    const controller = new AbortController();
    vi.mocked(chrome.debugger.sendCommand).mockImplementationOnce(async () => {
      controller.abort();
      return { data: 'abc' };
    });
    await expect(engine.execute('cdp', shot, controller.signal)).rejects.toThrow();
    expect(sentMessages.at(-1)?.payload.active).toBe(false);
    await engine.execute('cdp', evaluate);
    expect(sentMessages.at(-1)?.payload.active).toBe(true);
  });

  it('停止时未完成的动态注入不会再发送激活消息', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    vi.mocked(chrome.tabs.sendMessage).mockRejectedValueOnce(new Error('no receiver'));
    vi.mocked(chrome.scripting.executeScript).mockImplementationOnce(async () => {
      void engine.detachAll();
      return [];
    });
    await engine.showWorkingOverlay(10);
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    expect(sentMessages.some(({ payload }) => payload.active)).toBe(false);
  });

  it('旧代按需注入结束后才启动新代覆层，避免旧脚本清理新 UI', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    const gate = Promise.withResolvers<unknown[]>();
    vi.mocked(chrome.tabs.sendMessage).mockRejectedValueOnce(new Error('no receiver'));
    vi.mocked(chrome.scripting.executeScript).mockReturnValueOnce(gate.promise);
    const old = engine.showWorkingOverlay(10, '旧代');
    await vi.waitFor(() => expect(chrome.scripting.executeScript).toHaveBeenCalled());
    await engine.detachAll();
    engine.setTurnActive(true);
    const next = engine.showWorkingOverlay(10, '新代');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(sentMessages.some(({ payload }) => payload.active)).toBe(false);
    gate.resolve([]);
    await Promise.all([old, next]);
    expect(
      sentMessages.filter(({ payload }) => payload.active).map(({ payload }) => payload.label)
    ).toEqual(['新代']);
  });

  it('授权关闭在 tabs.remove 前解除跟踪，避免 onRemoved 把正常关闭误判为用户接管', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    await engine.execute('cdp', mouse);
    vi.mocked(chrome.tabs.remove).mockImplementationOnce(async () => {
      expect(engine.isTracking(10)).toBe(false);
    });
    await expect(engine.execute('tabs.close', { tabId: 10 })).resolves.toMatchObject({ ok: true });
    expect(engine.isTurnActive()).toBe(true);
    expect(chrome.debugger.detach).toHaveBeenCalledTimes(1);
  });

  it('注入后才激活，CDP Escape 只在实际派发期间设置一次性标识', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    vi.mocked(chrome.tabs.sendMessage).mockRejectedValueOnce(new Error('no receiver'));
    vi.mocked(chrome.debugger.sendCommand).mockImplementationOnce(async () => {
      expect(sentMessages.at(-1)?.payload).toEqual({
        type: 'codekiln_overlay_escape',
        armed: true,
      });
      return {};
    });
    await engine.execute('cdp', {
      tabId: 10,
      method: 'Input.dispatchKeyEvent',
      params: {
        type: 'rawKeyDown',
        key: 'Escape',
        code: 'Escape',
        modifiers: 0,
        windowsVirtualKeyCode: 27,
      },
    });
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    expect(sentMessages.at(-1)?.payload).toEqual({ type: 'codekiln_overlay_escape', armed: false });
  });

  it('permits only a parameterless layout metrics read on the managed tab', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    await engine.execute('cdp', { tabId: 10, method: 'Page.getLayoutMetrics', params: {} });
    expect(cdpCalls).toContainEqual({ method: 'Page.getLayoutMetrics', params: {} });
  });

  it.each([
    ['Page.getLayoutMetrics', { targetId: 11 }],
    ['Target.getTargets', {}],
    ['Page.navigate', { url: 'https://a.test' }],
    ['Runtime.evaluate', { ...evaluate.params, contextId: 2 }],
    ['Runtime.evaluate', { expression: 'x', returnByValue: false }],
    ['Input.insertText', { text: null }],
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: Infinity, y: 0 }],
    [
      'Input.dispatchKeyEvent',
      { type: 'rawKeyDown', key: 'x', code: 'KeyX', modifiers: 2, commands: ['paste'] },
    ],
    ['Page.captureScreenshot', { clip: { x: 0, y: 0, width: -1, height: 90, scale: 1 } }],
    ['Page.captureScreenshot', { fromSurface: false }],
  ])('拒绝未授权 CDP 或非法参数：%s', async (method, params) => {
    const engine = createEngine();
    engine.setTurnActive(true);
    await expect(engine.execute('cdp', { tabId: 10, method, params })).rejects.toThrow();
    expect(chrome.debugger.attach).not.toHaveBeenCalled();
    expect(sentMessages).toHaveLength(0);
  });

  it('导航拒绝非 HTTP(S) 目标', async () => {
    const engine = createEngine();
    engine.setTurnActive(true);
    await expect(
      engine.execute('tabs.navigate', { tabId: 10, url: 'javascript:alert(0)' })
    ).rejects.toThrow();
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });
});
