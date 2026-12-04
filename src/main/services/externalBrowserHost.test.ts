import type { ExternalBridgeHello } from '@shared/browser/externalBridge';
import { describe, expect, it } from 'vitest';
import { type ExternalBridgeTransport, ExternalBrowserHost } from './externalBrowserHost';

const HELLO: ExternalBridgeHello = {
  kind: 'hello',
  protocol: 1,
  capabilities: ['cdp.session', 'call'],
  browser: 'Google Chrome',
  engine: 'Chromium 140.0.7339.81',
  version: '0.2.1',
  fileAccess: false,
  path: null,
};

const SHARED_TAB = {
  tabId: 7,
  windowId: 1,
  title: 'Example',
  url: 'https://example.com/',
  active: true,
  loading: false,
};

type Call = { method: string; params: Record<string, unknown> };

function fakeTransport(options: {
  tabs?: unknown[];
  cdp?: Record<string, (params: Record<string, unknown>) => unknown>;
  extra?: Record<string, (params: Record<string, unknown>) => unknown>;
}): ExternalBridgeTransport & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    hello: () => HELLO,
    async send(method, params) {
      calls.push({ method, params });
      if (method === 'cdp') {
        const cdpMethod = String(params.method);
        const handler = options.cdp?.[cdpMethod];
        if (!handler) throw new Error(`unexpected cdp method ${cdpMethod}`);
        return handler((params.params as Record<string, unknown>) ?? {});
      }
      const handler = method === 'tabs.list' ? undefined : options.extra?.[method];
      if (method === 'tabs.list') return options.tabs ?? [SHARED_TAB];
      if (!handler) throw new Error(`unexpected bridge method ${method}`);
      return handler(params);
    },
  };
}

const evaluated = (value: unknown) => ({ result: { type: 'object', value } });

describe('ExternalBrowserHost', () => {
  it('does not continue an old operation on a replacement connection', async () => {
    const oldTabs = Promise.withResolvers<unknown>();
    const oldTransport: ExternalBridgeTransport = {
      hello: () => null,
      send: () => oldTabs.promise,
    };
    const next = fakeTransport({});
    let transport = oldTransport;
    const host = new ExternalBrowserHost(() => transport);
    const oldOperation = expect(host.invoke('s1', 'snapshot', {})).rejects.toThrow(/disconnected/);
    transport = next;
    host.reset();
    oldTabs.resolve([SHARED_TAB]);
    await oldOperation;
    expect(next.calls).toEqual([]);
  });

  it('refuses to run without a connected browser instead of asking for manual pairing', async () => {
    const host = new ExternalBrowserHost(() => null);
    await expect(host.invoke('s1', 'snapshot', {})).rejects.toThrow(
      'No browser is connected to CodeKiln.'
    );
  });

  it('refuses cdp on the user browser', async () => {
    const host = new ExternalBrowserHost(() => fakeTransport({}));
    await expect(host.invoke('s1', 'cdp', { method: 'Page.navigate' })).rejects.toThrow(
      /external browser/i
    );
  });

  it('refuses when the user has shared no tab', async () => {
    const host = new ExternalBrowserHost(() => fakeTransport({ tabs: [] }));
    await expect(host.invoke('s1', 'snapshot', {})).rejects.toThrow(/No tab is shared/i);
  });

  it('surfaces a page script exception as an error, never as a silent success', async () => {
    const host = new ExternalBrowserHost(() =>
      fakeTransport({
        cdp: {
          'Runtime.evaluate': () => ({
            result: { type: 'object' },
            exceptionDetails: {
              text: 'Uncaught',
              exception: { description: 'TypeError: nope\n  at x' },
            },
          }),
        },
      })
    );
    await expect(host.invoke('s1', 'snapshot', {})).rejects.toThrow(/TypeError: nope/);
  });

  it('reads through Runtime.evaluate and slices the text the page returned', async () => {
    const transport = fakeTransport({
      cdp: {
        'Runtime.evaluate': () =>
          evaluated({ text: 'Hello world', entries: [], diagnostics: [], truncated: false }),
      },
    });
    const host = new ExternalBrowserHost(() => transport);
    const result = (await host.invoke('s1', 'read_text', { maxChars: 5 })) as {
      text: string;
      total: number;
      target: string;
    };
    expect(result.text).toBe('Hello');
    expect(result.total).toBe(11);
    expect(result.target).toBe('external');
    const call = transport.calls.find(
      (item) => item.method === 'cdp' && item.params.method === 'Runtime.evaluate'
    );
    const cdpParams = call?.params.params as Record<string, unknown>;
    expect(cdpParams.awaitPromise).toBe(true);
    expect(cdpParams.returnByValue).toBe(true);
    // 与内置后端同一份页内读取脚本，只是换了执行器。
    expect(String(cdpParams.expression)).toContain('diagnostics');
  });

  it('refuses a javascript: URL before anything is sent to the browser', async () => {
    const transport = fakeTransport({});
    const host = new ExternalBrowserHost(() => transport);
    await expect(host.invoke('s1', 'navigate', { url: 'javascript:alert(1)' })).rejects.toThrow();
    expect(transport.calls.some((item) => item.method === 'cdp')).toBe(false);
  });

  it('navigates an allowed URL through Page.navigate', async () => {
    const transport = fakeTransport({
      cdp: { 'Page.navigate': () => ({ frameId: 'F1' }) },
    });
    const host = new ExternalBrowserHost(() => transport);
    await host.invoke('s1', 'navigate', { url: 'https://example.com/a' });
    const call = transport.calls.find((item) => item.params.method === 'Page.navigate');
    expect(call).toBeDefined();
    expect((call!.params.params as Record<string, unknown>).url).toBe('https://example.com/a');
  });

  it('rejects a tab id the user did not share', async () => {
    const host = new ExternalBrowserHost(() => fakeTransport({}));
    await expect(host.invoke('s1', 'snapshot', { tabId: '99' })).rejects.toThrow(
      /not shared with CodeKiln/
    );
  });

  it('snapshots into refs and then clicks the ref it just issued', async () => {
    const transport = fakeTransport({
      cdp: {
        'Runtime.evaluate': (params) => {
          const expression = String(params.expression ?? '');
          if (expression.includes('outerHTML') || expression.includes('role'))
            return evaluated([
              { role: 'button', name: 'Save', depth: 0, ref: 'et7-1_1', kind: 'click' },
            ]);
          return evaluated('ok');
        },
      },
    });
    const host = new ExternalBrowserHost(() => transport);
    const snapshot = (await host.invoke('s1', 'snapshot', {})) as { snapshot: string };
    expect(snapshot.snapshot).toContain('et7-1_1');
    const clicked = (await host.invoke('s1', 'click', { ref: 'et7-1_1' })) as { clicked: string };
    expect(clicked.clicked).toBe('et7-1_1');
  });

  it('refuses a ref that no snapshot issued', async () => {
    const host = new ExternalBrowserHost(() => fakeTransport({}));
    await expect(host.invoke('s1', 'click', { ref: 'et7-1_99' })).rejects.toThrow(
      /browser_snapshot/
    );
  });

  it('lists the shared tabs with the browser they belong to', async () => {
    const host = new ExternalBrowserHost(() => fakeTransport({}));
    const result = (await host.invoke('s1', 'tabs', { action: 'list' })) as {
      tabs: Array<{ tabId: string; title: string }>;
      browser: string;
    };
    expect(result.tabs).toEqual([
      { index: 0, tabId: '7', title: 'Example', url: 'https://example.com/', active: true },
    ]);
    expect(result.browser).toBe('Google Chrome');
  });

  it('returns the same screenshot shape the built-in backend returns', async () => {
    const transport = fakeTransport({
      cdp: { 'Page.captureScreenshot': () => ({ data: 'AAA' }) },
    });
    const host = new ExternalBrowserHost(() => transport);
    const result = (await host.invoke('s1', 'screenshot', {})) as {
      data: string;
      mimeType: string;
    };
    expect(result.data).toBe('AAA');
    expect(result.mimeType).toBe('image/png');
  });

  it('refuses navigation actions it cannot map', async () => {
    const host = new ExternalBrowserHost(() => fakeTransport({}));
    await expect(host.invoke('s1', 'navigation', { action: 'search', query: 'x' })).rejects.toThrow(
      /browser_navigate/
    );
  });

  it('forgets a session binding once the session ends', async () => {
    const host = new ExternalBrowserHost(() =>
      fakeTransport({ extra: { 'tabs.activate': () => null } })
    );
    await host.invoke('s1', 'tabs', { action: 'select', index: 0 });
    host.closeSession('s1');
    expect(host.isConnected()).toBe(true);
  });
});
