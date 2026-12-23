import { parseBrowserActInterruption } from '@shared/browser/actionReceipt';
import { BROWSER_ACTION_BUDGET_MS } from '@shared/browser/actions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CompanionBrowserMethod,
  CompanionTabSummary,
} from '../../../shared/chromeCompanion/protocol';
import { ChromeCompanionBrowserHost, type CompanionBrowserTransport } from './browserHost';

function createMockTransport(options?: {
  connected?: boolean;
  tabs?: CompanionTabSummary[];
  prepareResult?: unknown;
  onCall?: (method: CompanionBrowserMethod, params: Record<string, unknown>) => unknown;
}): CompanionBrowserTransport & {
  calls: Array<{ method: CompanionBrowserMethod; params: Record<string, unknown> }>;
  setTabs(tabs: CompanionTabSummary[]): void;
} {
  let tabs: CompanionTabSummary[] = options?.tabs ?? [
    {
      tabId: 101,
      windowId: 1,
      title: 'OpenMuse',
      url: 'https://github.com/OpenMuseAgent/OpenMuse',
      active: true,
      loading: false,
    },
  ];
  const calls: Array<{ method: CompanionBrowserMethod; params: Record<string, unknown> }> = [];
  return {
    calls,
    isConnected: () => options?.connected ?? true,
    tabs: () => tabs,
    setTabs(next) {
      tabs = next;
    },
    callBrowser: vi.fn(async (method, params) => {
      calls.push({ method, params });
      if (options?.onCall) {
        const custom = await options.onCall(method, params);
        if (custom !== undefined) return custom;
      }
      if (method === 'tabs.list') return { tabs };
      if (method === 'overlay.update') return { ok: true };
      if (method === 'tabs.navigate') {
        const url = String(params.url ?? '');
        tabs = tabs.map((t) => (t.tabId === params.tabId ? { ...t, url, title: 'Navigated' } : t));
        return tabs.find((t) => t.tabId === params.tabId);
      }
      if (method === 'cdp') {
        if (params.method === 'Page.getLayoutMetrics')
          return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 800 } };
        if (params.method === 'Runtime.evaluate') {
          const expr = String(
            (params.params as { expression?: string } | undefined)?.expression ?? ''
          );
          if (expr.includes('scrollIntoView') && expr.includes('getBoundingClientRect')) {
            return {
              result: {
                value: options?.prepareResult ?? {
                  x: 320,
                  y: 180,
                  tag: 'INPUT',
                  type: 'text',
                  value: '',
                  selected: false,
                },
              },
            };
          }
          if (expr.includes("'nonempty'")) {
            const filled = (options?.prepareResult as { value?: string })?.value;
            return { result: { value: filled ? 'nonempty' : 'empty' } };
          }
          if (expr.includes('const snapshotId =')) {
            return {
              result: {
                value: {
                  url: tabs[0]?.url ?? '',
                  title: tabs[0]?.title ?? '',
                  documentId: 1,
                  text: 'OpenMuse archive',
                  diagnostics: [],
                  truncated: false,
                  entries: [
                    { role: 'text', name: 'OpenMuse archive', depth: 0 },
                    {
                      role: 'link',
                      name: 'nanoMuse',
                      depth: 0,
                      ref: 'e1',
                      kind: 'click',
                      value: 'https://github.com/nano-muse/nanoMuse',
                    },
                    { role: 'textbox', name: 'Search', depth: 0, ref: 'e2', kind: 'fill' },
                  ],
                },
              },
            };
          }
          if (expr.includes('document.title')) {
            return {
              result: {
                value: { url: tabs[0]?.url ?? '', title: tabs[0]?.title ?? '', documentId: 1 },
              },
            };
          }
          return { result: { value: 'ok' } };
        }
        if (params.method === 'Page.captureScreenshot') {
          return { data: 'ZmFrZS1qcGVn' };
        }
        return {};
      }
      return { ok: true };
    }),
  };
}

describe('ChromeCompanionBrowserHost', () => {
  it('fails explicitly when the Chrome companion extension is disconnected', async () => {
    const transport = createMockTransport({ connected: false });
    const host = new ChromeCompanionBrowserHost(transport);
    await expect(host.invoke('s1', 'snapshot', {})).rejects.toThrow(/Chrome/);
  });

  it('dispatches trusted CDP mouse events for click and keeps turn overlay active until finishTurn', async () => {
    const transport = createMockTransport();
    const host = new ChromeCompanionBrowserHost(transport);

    const snap = (await host.invoke('s1', 'snapshot', {})) as {
      tabId: string;
      url: string;
      snapshot: string;
    };
    expect(snap.tabId).toBe('101');
    expect(snap.snapshot).toContain('[ref=e1]');

    // Unknown ref must be rejected before executing on page
    await expect(host.invoke('s1', 'click', { ref: 'e999' })).rejects.toThrow(/ref/i);

    // Known ref clicks using real CDP Input.dispatchMouseEvent and emits visual click pointer cue
    await host.invoke('s1', 'click', { ref: 'e1' });
    const clickPointer = transport.calls.find(
      (c) =>
        c.method === 'overlay.update' &&
        (c.params.pointer as { kind?: string } | undefined)?.kind === 'click'
    );
    expect(clickPointer?.params.pointer).toMatchObject({ x: 320, y: 180, kind: 'click' });
    const cdpMethods = transport.calls
      .filter((c) => c.method === 'cdp')
      .map(
        (c) =>
          `${c.params.method}:${(c.params.params as { type?: string } | undefined)?.type ?? ''}`
      );
    expect(cdpMethods).toContain('Input.dispatchMouseEvent:mouseMoved');
    expect(cdpMethods).toContain('Input.dispatchMouseEvent:mousePressed');
    expect(cdpMethods).toContain('Input.dispatchMouseEvent:mouseReleased');

    // Overlay stays active between tool calls while the turn is running (updated to thinking label)
    const overlayUpdates = transport.calls.filter((c) => c.method === 'overlay.update');
    expect(overlayUpdates.at(-1)?.params.active).toBe(true);

    // Explicitly finishing the turn dismisses the overlay cleanly
    await host.finishTurn('s1');
    const afterFinish = transport.calls.filter((c) => c.method === 'overlay.update').at(-1);
    expect(afterFinish?.params.active).toBe(false);
  });

  it('fails explicitly instead of pretending success when click target is stale or covered', async () => {
    const transport = createMockTransport({ prepareResult: 'covered' });
    const host = new ChromeCompanionBrowserHost(transport);
    await host.invoke('s1', 'snapshot', {});
    await expect(host.invoke('s1', 'click', { ref: 'e1' })).rejects.toThrow(/covered|遮挡/i);
  });

  it('uses trusted CDP Input.insertText and emits visual fill pointer cue for typing into inputs', async () => {
    const transport = createMockTransport();
    const host = new ChromeCompanionBrowserHost(transport);
    await host.invoke('s1', 'snapshot', {});
    await host.invoke('s1', 'type', { ref: 'e2', text: '香仓物联', submit: false });
    const fillPointer = transport.calls.find(
      (c) =>
        c.method === 'overlay.update' &&
        (c.params.pointer as { kind?: string } | undefined)?.kind === 'fill'
    );
    expect(fillPointer?.params.pointer).toMatchObject({
      x: 320,
      y: 180,
      kind: 'fill',
    });
    expect(
      JSON.stringify(transport.calls.filter((c) => c.method === 'overlay.update'))
    ).not.toContain('香仓物联');
    const insertCall = transport.calls.find(
      (c) => c.method === 'cdp' && c.params.method === 'Input.insertText'
    );
    expect(insertCall?.params.params).toEqual({ text: '香仓物联' });
  });

  it('sends selectAll command and Backspace before inserting text when clearing a non-empty input', async () => {
    const transport = createMockTransport({
      prepareResult: {
        x: 320,
        y: 180,
        tag: 'INPUT',
        type: 'text',
        value: '旧包装标准',
        selected: false,
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    await host.invoke('s1', 'snapshot', {});
    await host.invoke('s1', 'type', { ref: 'e2', text: '200kg/桶', submit: false });

    const keyCalls = transport.calls.filter(
      (c) => c.method === 'cdp' && c.params.method === 'Input.dispatchKeyEvent'
    );
    const selectAllCall = keyCalls.find((c) => {
      const p = c.params.params as { type?: string; commands?: string[] } | undefined;
      return p?.type === 'rawKeyDown' && p.commands?.includes('selectAll');
    });
    const backspaceCall = keyCalls.find((c) => {
      const p = c.params.params as { type?: string; key?: string } | undefined;
      return p?.type === 'rawKeyDown' && p.key === 'Backspace';
    });
    expect(selectAllCall).toBeDefined();
    expect(backspaceCall).toBeDefined();

    const insertCall = transport.calls.find(
      (c) => c.method === 'cdp' && c.params.method === 'Input.insertText'
    );
    expect(insertCall?.params.params).toEqual({ text: '200kg/桶' });
  });

  it('blocks disallowed URLs and unsafe CDP methods', async () => {
    const transport = createMockTransport();
    const host = new ChromeCompanionBrowserHost(transport);

    await expect(host.invoke('s1', 'navigate', { url: 'javascript:alert(1)' })).rejects.toThrow();
    await expect(host.invoke('s1', 'navigate', { url: 'chrome://settings' })).rejects.toThrow();
    await expect(
      host.invoke('s1', 'cdp', { method: 'Network.getCookies', params: {} })
    ).rejects.toThrow();
    await expect(host.invoke('s1', 'downloads', { action: 'list' })).rejects.toThrow();
  });

  it('keeps turn overlay active around screenshot (extension cdpEngine atomically pauses during capture)', async () => {
    const transport = createMockTransport();
    const host = new ChromeCompanionBrowserHost(transport);
    const result = (await host.invoke('s1', 'screenshot', {})) as {
      data: string;
      mimeType: string;
      tabId: string;
    };
    expect(result.data).toBe('ZmFrZS1qcGVn');
    expect(result.mimeType).toBe('image/jpeg');

    const lastOverlay = transport.calls.filter((c) => c.method === 'overlay.update').at(-1);
    expect(lastOverlay?.params.active).toBe(true);
  });
});

const tab: CompanionTabSummary = {
  tabId: 42,
  windowId: 1,
  url: 'https://example.org/',
  title: 'Example',
  active: true,
  loading: false,
};

function expression(params: Record<string, unknown>): string {
  return String((params.params as { expression?: string })?.expression ?? '');
}

describe('companion session targeting and cancellation', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['navigate', { tabId: 'bad', url: tab.url }],
    ['navigate', { tabId: '42', url: tab.url }],
    ['close', { tabId: null }],
    ['close', { tabId: '42' }],
    ['tabs', { action: 'close', index: 5 }],
    ['tabs', { action: 'select', tabId: 'bad', index: 0 }],
    ['tabs', { action: 'close', index: -1 }],
    ['tabs', { action: 'close', tabId: '42' }],
    ['cdp', { method: 'Runtime.evaluate', params: { expression: '1' } }],
    ['lock', {}],
  ] as const)('rejects %s %j without side effects', async (op, params) => {
    const transport = createMockTransport();
    const host = new ChromeCompanionBrowserHost(transport);
    await host.invoke('s1', 'screenshot', {});
    transport.calls.length = 0;
    await expect(host.invoke('s1', op, params)).rejects.toThrow();
    expect(transport.calls.filter((c) => c.method !== 'tabs.list')).toEqual([]);
  });

  it('never silently retargets after a pinned tab leaves the group', async () => {
    const transport = createMockTransport({ tabs: [tab, { ...tab, tabId: 77, active: false }] });
    const host = new ChromeCompanionBrowserHost(transport);
    host.setSessionTab('s1', 77);
    await expect(host.invoke('s1', 'screenshot', {})).resolves.toMatchObject({ tabId: '77' });
    transport.setTabs([tab]);
    host.syncTabs([tab]);
    await expect(host.invoke('s1', 'navigate', { url: tab.url })).rejects.toThrow();
    await expect(host.invoke('s1', 'close', {})).rejects.toThrow();
    expect(transport.calls.some((c) => ['tabs.close', 'tabs.navigate'].includes(c.method))).toBe(
      false
    );
    host.setSessionTab('s1', 42);
    await expect(host.invoke('s1', 'screenshot', {})).resolves.toMatchObject({ tabId: '42' });
  });

  it('rejects explicit tabIds outside the managed group and opens given URLs in new group tabs', async () => {
    const groupTab = { ...tab, tabId: 42 };
    const transport = createMockTransport({
      tabs: [groupTab],
      onCall: (method, params) => {
        if (method === 'tabs.open') {
          const created = { ...groupTab, tabId: 43, url: String(params.url) };
          transport.setTabs([groupTab, created]);
          return created;
        }
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    for (const [op, params] of [
      ['navigate', { url: 'https://other.example/', tabId: '999' }],
      ['snapshot', { tabId: 999 }],
      ['screenshot', { tabId: '999' }],
      ['close', { tabId: '999' }],
    ] as const) {
      await expect(host.invoke('s1', op, params)).rejects.toThrow();
    }
    expect(transport.calls.filter((c) => c.method !== 'tabs.list')).toEqual([]);

    await expect(
      host.invoke('s1', 'navigate', { url: 'https://given.example/page', newTab: true })
    ).resolves.toMatchObject({ tabId: '43' });
    const mutating = transport.calls.filter((c) => c.method !== 'tabs.list');
    expect(mutating.some((c) => c.method === 'tabs.open')).toBe(true);
    expect(
      mutating.some(
        (c) =>
          (c.method === 'tabs.navigate' || c.method === 'tabs.close') &&
          (c.params.tabId === 42 || c.params.tabId === 999 || c.params.tabId === '999')
      )
    ).toBe(false);
  });

  it('opens the first URL exactly once', async () => {
    const transport = createMockTransport({
      tabs: [],
      onCall: (method) => {
        if (method === 'tabs.open') {
          transport.setTabs([tab]);
          return tab;
        }
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    await expect(host.invoke('s1', 'navigate', { url: tab.url })).resolves.toMatchObject({
      tabId: '42',
    });
    expect(
      transport.calls.filter((c) => ['tabs.open', 'tabs.navigate'].includes(c.method))
    ).toEqual([{ method: 'tabs.open', params: { url: tab.url, active: true } }]);
  });

  it('does not close another tab that moved into a previously listed index', async () => {
    const replacement = { ...tab, tabId: 43 };
    const transport = createMockTransport({ tabs: [tab, replacement] });
    const host = new ChromeCompanionBrowserHost(transport);
    await host.invoke('s', 'tabs', { action: 'list' });
    transport.setTabs([replacement]);
    await expect(host.invoke('s', 'tabs', { action: 'close', index: 0 })).rejects.toThrow();
    expect(transport.calls.some((c) => c.method === 'tabs.close')).toBe(false);
  });

  it('does not dispatch another key when the event loop runs past the budget before its timer', async () => {
    vi.useFakeTimers();
    const transport = createMockTransport({
      onCall: (_method, params) => {
        if (params.method === 'Input.dispatchKeyEvent')
          vi.setSystemTime(Date.now() + BROWSER_ACTION_BUDGET_MS + 1);
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    const result = await host.invoke('s', 'act', {
      steps: [
        { action: 'press', key: 'Enter' },
        { action: 'press', key: 'Tab' },
      ],
    });
    expect(parseBrowserActInterruption(result, 2)).toMatchObject({
      completed: 0,
      step: { ordinal: 1, delivery: 'possibly-dispatched' },
    });
    expect(
      transport.calls.filter((c) => c.params.method === 'Input.dispatchKeyEvent')
    ).toHaveLength(1);
  });

  it('rejects a wait that first matches after the deadline', async () => {
    vi.useFakeTimers();
    const transport = createMockTransport({
      onCall: (_, params) => {
        if (expression(params).includes('blocked-by-modal')) {
          vi.setSystemTime(Date.now() + 100);
          return { result: { value: true } };
        }
      },
    });
    await expect(
      new ChromeCompanionBrowserHost(transport).invoke('s', 'wait', {
        kind: 'text',
        text: 'done',
        timeoutMs: 50,
      })
    ).rejects.toThrow(/timed out/);
  });

  it('evicts old tab snapshots and forgets session data on clear', async () => {
    const tabs = Array.from({ length: 32 }, (_, tabId) => ({ ...tab, tabId }));
    const transport = createMockTransport({ tabs });
    const host = new ChromeCompanionBrowserHost(transport);
    for (const { tabId } of tabs) await host.invoke('s', 'snapshot', { tabId });
    await expect(host.invoke('s', 'click', { tabId: 0, ref: 'e1' })).rejects.toThrow(/ref/i);
    host.clearSession('s');
    await expect(host.invoke('s', 'click', { tabId: 31, ref: 'e1' })).rejects.toThrow(/ref/i);
    expect(transport.calls.some((c) => c.params.method === 'Input.dispatchMouseEvent')).toBe(false);
  });

  it('checks the guard again after tab discovery, before navigating', async () => {
    let revoked = false;
    const transport = createMockTransport({
      onCall: (method) => {
        if (method === 'tabs.list') revoked = true;
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    await expect(
      host.invoke(
        's1',
        'navigate',
        { url: tab.url },
        {
          guard: () => {
            if (revoked) throw new Error('revoked');
          },
        }
      )
    ).rejects.toThrow(/revoked/);
    expect(transport.calls.map((c) => c.method)).toEqual(['tabs.list']);
  });

  it('maps Electron direction aliases back to CDP arrow keys', async () => {
    const transport = createMockTransport();
    await new ChromeCompanionBrowserHost(transport).invoke('s1', 'press_key', {
      key: 'Shift+ArrowLeft',
    });
    const events = transport.calls
      .filter((c) => c.params.method === 'Input.dispatchKeyEvent')
      .map((c) => c.params.params);
    expect(events).toMatchObject(
      ['rawKeyDown', 'keyUp'].map((type) => ({
        type,
        key: 'ArrowLeft',
        code: 'ArrowLeft',
        windowsVirtualKeyCode: 37,
        modifiers: 8,
      }))
    );
  });

  it('polls through a transient modal and returns only a positive match', async () => {
    const results: unknown[] = [false, 'blocked-by-modal', true];
    const transport = createMockTransport({
      onCall: (_, params) => {
        if (expression(params).includes('blocked-by-modal'))
          return { result: { value: results.shift() } };
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    await expect(
      host.invoke('s1', 'wait', { kind: 'text', text: 'done', timeoutMs: 1200 })
    ).resolves.toMatchObject({ matched: true });
    expect(results).toEqual([]);
  });

  it.each([
    [false, /timed out/i],
    ['blocked-by-modal', /modal/i],
  ] as const)('does not report success on %j', async (value, error) => {
    vi.useFakeTimers();
    let polls = 0;
    const transport = createMockTransport({
      onCall: (_, params) => {
        if (expression(params).includes('blocked-by-modal')) {
          polls++;
          return { result: { value } };
        }
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    const pending = expect(
      host.invoke('s1', 'wait', { kind: 'url', text: 'done', timeoutMs: 2000 })
    ).rejects.toThrow(error);
    await vi.advanceTimersByTimeAsync(2100);
    await pending;
    expect(polls).toBeGreaterThan(1);
    if (value) expect(polls).toBeLessThan(20);
  });

  it('aborts a pending poll without touching the page or showing another overlay', async () => {
    const controller = new AbortController();
    let count = 0;
    const transport = createMockTransport({
      onCall: (_, params) => {
        if (expression(params).includes('blocked-by-modal')) {
          count = transport.calls.length;
          controller.abort();
          return { result: { value: false } };
        }
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    await expect(
      host.invoke('s1', 'wait', { kind: 'text', text: 'done' }, { signal: controller.signal })
    ).rejects.toThrow(/abort/i);
    expect(transport.calls).toHaveLength(count);
  });

  it('returns a parseable receipt and stops at an undelivered wait', async () => {
    const transport = createMockTransport({
      onCall: (_, params) => {
        if (expression(params).includes('blocked-by-modal')) return { result: { value: false } };
      },
    });
    const host = new ChromeCompanionBrowserHost(transport);
    const result = await host.invoke('s1', 'act', {
      steps: [
        { action: 'press', key: 'Enter' },
        { action: 'wait', text: 'done', timeoutMs: 30 },
        { action: 'press', key: 'Tab' },
      ],
    });
    expect(parseBrowserActInterruption(result, 3)).toMatchObject({
      completed: 1,
      step: { ordinal: 2, delivery: 'not-dispatched' },
      error: expect.stringMatching(/timed out/),
    });
    expect(
      transport.calls.filter((c) => c.params.method === 'Input.dispatchKeyEvent')
    ).toHaveLength(2);
  });

  it.each(['disconnect', 'abort', 'budget'])(
    'tracks possible delivery after %s and never replays',
    async (reason) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const transport = createMockTransport({
        onCall: (_, params) => {
          if (params.method !== 'Input.dispatchKeyEvent') return;
          if (reason === 'abort') controller.abort();
          if (reason === 'disconnect') throw new Error('lost');
          return new Promise(() => {});
        },
      });
      const host = new ChromeCompanionBrowserHost(transport);
      const pending = host.invoke(
        's1',
        'act',
        {
          steps: [
            { action: 'press', key: 'Enter' },
            { action: 'press', key: 'Tab' },
          ],
        },
        { signal: controller.signal }
      );
      await vi.advanceTimersByTimeAsync(BROWSER_ACTION_BUDGET_MS + 1);
      expect(parseBrowserActInterruption(await pending, 2)).toMatchObject({
        completed: 0,
        step: { ordinal: 1, delivery: 'possibly-dispatched' },
      });
      expect(
        transport.calls.filter((c) => c.params.method === 'Input.dispatchKeyEvent')
      ).toHaveLength(1);
    }
  );
});
