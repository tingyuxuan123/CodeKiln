import { parseBrowserActInterruption } from '@shared/browser/actionReceipt';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { ChromeCompanionBrowserHost, type CompanionBrowserTransport } from './browserHost';
import { projectMessage } from './projection';

const tab = {
  tabId: 5,
  windowId: 1,
  active: true,
  loading: false,
  title: 'Fixture',
  url: 'https://example.org/',
};

/** Execute the actual scripts against a DOM; simulate only layout and trusted input. */
function fixture(html: string, framed = false) {
  const makeDocument = (content: string, frame?: Element) => {
    const { document } = parseHTML(`<html><body>${content}</body></html>`);
    const window = { document, frameElement: frame };
    Object.defineProperties(document, {
      defaultView: { value: window },
      hasFocus: { value: () => true },
      visibilityState: { value: 'visible' },
      activeElement: { value: document.body, writable: true },
      elementFromPoint: {
        value: (x: number) => document.body.children[Math.floor(x / 100)] ?? null,
        writable: true,
      },
    });
    for (const el of document.querySelectorAll('*')) {
      Object.defineProperties(el, {
        scrollIntoView: { value: () => {} },
        getBoundingClientRect: {
          value: () => {
            const x = Array.from(document.body.children).indexOf(el) * 100;
            const y = el.tagName === 'IFRAME' ? 30 : 0;
            return { x, y, left: x, right: x + 90, top: y, bottom: y + 20, width: 90, height: 20 };
          },
        },
      });
    }
    return { document, window };
  };
  const top = makeDocument(framed ? '<iframe></iframe>' : html);
  const frame = top.document.querySelector('iframe');
  const child = frame ? makeDocument(html, frame) : top;
  if (frame)
    Object.defineProperties(frame, {
      contentDocument: { value: child.document },
      clientLeft: { value: 2 },
      clientTop: { value: 3 },
    });
  const calls: Record<string, unknown>[] = [];
  const performance = { timeOrigin: 1 };
  const hooks: {
    onInput?: (method: string, params: Record<string, unknown>) => void;
    failRead?: boolean;
    viewport?: { innerWidth: number; innerHeight: number };
    layout?: { clientWidth: number; clientHeight: number };
    onCapture?: () => void;
  } = {};
  const transport: CompanionBrowserTransport = {
    isConnected: () => true,
    tabs: () => [tab],
    async callBrowser(method, params) {
      if (method === 'tabs.list') return { tabs: [tab] };
      if (method !== 'cdp') return {};
      const data = params.params as Record<string, unknown>;
      if (params.method === 'Page.getLayoutMetrics') {
        const cssLayoutViewport = hooks.layout ?? {
          clientWidth: hooks.viewport?.innerWidth ?? 900,
          clientHeight: hooks.viewport?.innerHeight ?? 800,
        };
        return { cssLayoutViewport, cssVisualViewport: { ...cssLayoutViewport, scale: 1 } };
      }
      if (params.method === 'Runtime.evaluate') {
        const expr = String(data.expression);
        if (
          hooks.failRead &&
          (expr.includes('const snapshotId =') || expr.includes('const REF_ATTR ='))
        )
          throw new Error('page replaced');
        const context = {
          window: top.window,
          document: top.document,
          location: { href: tab.url },
          performance,
          innerWidth: 900,
          innerHeight: 800,
          ...hooks.viewport,
          getComputedStyle: () => ({}),
          NodeFilter: { SHOW_TEXT: 4 },
          requestAnimationFrame: (fn: () => void) => fn(),
          MutationObserver: class {
            observe() {}
            disconnect() {}
          },
        };
        const value = await new Function(...Object.keys(context), `return ${expr}`)(
          ...Object.values(context)
        );
        return { result: { value } };
      }
      calls.push({ method: params.method, ...data });
      if (params.method === 'Page.captureScreenshot') {
        hooks.onCapture?.();
        return { data: 'jpeg' };
      }
      hooks.onInput?.(String(params.method), data);
      return {};
    },
  };
  const host = new ChromeCompanionBrowserHost(transport);
  const snapshot = async () => {
    const result = (await host.invoke('s', 'snapshot', {})) as { snapshot: string };
    return [...result.snapshot.matchAll(/\[ref=([^\]]+)\]/g)].map((match) => match[1]!);
  };
  return { host, snapshot, top: top.document, page: child.document, performance, calls, hooks };
}

describe('Chrome page identity and input', () => {
  it('ignores page-overridden viewport globals and rejects invalid browser metrics before input', async () => {
    const { host, hooks, calls, top } = fixture('');
    hooks.viewport = { innerWidth: 2000, innerHeight: 1121 };
    hooks.layout = { clientWidth: 1457, clientHeight: 817 };
    top.elementFromPoint = () => top.body;
    const drag = { fromX: 1898, fromY: 800, toX: 1898, toY: 1050 };
    await expect(host.invoke('s', 'drag', drag)).rejects.toThrow(/1457.*817/);
    hooks.layout = { clientWidth: 0, clientHeight: 817 };
    await expect(host.invoke('s', 'click_xy', { x: 5, y: 5 })).rejects.toThrow(/viewport/);
    expect(calls).toEqual([]);
  });

  it('does not return a coordinate mapping when the viewport changes during capture', async () => {
    const { host, hooks } = fixture('');
    hooks.onCapture = () => {
      hooks.layout = { clientWidth: 800, clientHeight: 700 };
    };
    await expect(host.invoke('s', 'screenshot', {})).rejects.toThrow(/viewport changed/);
  });

  it('distinguishes the live CSS viewport from cropped and full-page captures', async () => {
    const { host, hooks } = fixture('');
    hooks.viewport = { innerWidth: 1457, innerHeight: 817 };
    await expect(host.invoke('s', 'screenshot', {})).resolves.toMatchObject({
      viewport: { width: 1457, height: 817 },
      capture: 'viewport',
    });
    hooks.viewport = { innerWidth: 960, innerHeight: 720 };
    await expect(host.invoke('s', 'screenshot', { fullPage: true })).resolves.toMatchObject({
      viewport: { width: 960, height: 720 },
      capture: 'fullPage',
    });
    await expect(
      host.invoke('s', 'screenshot', { clip: { x: 10, y: 15, width: 100, height: 40 } })
    ).resolves.toMatchObject({ capture: 'clip' });
  });

  it.each([
    ['drag', { fromX: 1898, fromY: 800, toX: 1898, toY: 1050 }],
    ['drag', { fromX: 100, fromY: 800, toX: 100, toY: 817 }],
    ['click_xy', { x: 1457, y: 1 }],
  ] as const)(
    'refuses out-of-viewport %s before moving and projects only safe bounds',
    async (op, args) => {
      const { host, hooks, calls, top } = fixture('<button>Open</button>');
      hooks.viewport = { innerWidth: 1457, innerHeight: 817 };
      top.elementFromPoint = () => top.body;
      const error = await host.invoke('s', op, args).catch((e: Error) => e.message);
      expect(calls).toEqual([]);
      expect(error).toEqual(expect.stringMatching(/CSS viewport.*1457.*817/));
      const project = (text: string) =>
        projectMessage({
          role: 'toolResult',
          toolName: op === 'drag' ? 'browser_drag' : 'browser_mouse_click_xy',
          isError: true,
          content: [{ type: 'text', text }],
        });
      expect(project(String(error)).errorMessage).toMatch(/超出.*1457.*817/);
      expect(JSON.stringify(project(`${error} private`))).not.toMatch(/private|1457/);
    }
  );

  it('uses fresh bounds and never rescales valid CSS input on a high-DPI page', async () => {
    const { host, hooks, calls, top } = fixture('<button>Open</button>');
    hooks.viewport = { innerWidth: 1457, innerHeight: 817 };
    top.elementFromPoint = () => top.body;
    const drag = { fromX: 1100, fromY: 805, toX: 1456, toY: 816 };
    await expect(host.invoke('s', 'drag', drag)).resolves.toMatchObject({ dragged: true });
    expect(calls).toMatchObject([
      { type: 'mouseMoved', x: 1100, y: 805 },
      { type: 'mousePressed', x: 1100, y: 805 },
      { type: 'mouseMoved', x: 1456, y: 816 },
      { type: 'mouseReleased', x: 1456, y: 816 },
    ]);
    hooks.viewport = { innerWidth: 800, innerHeight: 600 };
    await expect(host.invoke('s', 'drag', drag)).rejects.toThrow(/800.*600/);
    expect(calls).toHaveLength(4);
  });

  it('retains the same node across DOM reorder, batch steps and text-only reads', async () => {
    const { page, host, snapshot, calls, hooks } = fixture(
      '<button aria-label="A"></button><button aria-label="B"></button>'
    );
    const [a, b] = await snapshot();
    await host.invoke('s', 'read_text', {});
    hooks.onInput = (_, event) => {
      if (event.type === 'mouseReleased') page.body.prepend(page.body.lastElementChild!);
    };
    await expect(
      host.invoke('s', 'act', {
        steps: [
          { action: 'click', ref: a },
          { action: 'click', ref: b },
        ],
      })
    ).resolves.toMatchObject({ completed: 2 });
    expect(calls.filter((c) => c.type === 'mousePressed').map((c) => c.x)).toEqual([45, 45]);
    expect(await snapshot()).toEqual([a, b]);
  });

  it('does not dispatch against a copied binding or another session’s snapshot', async () => {
    const { page, host, snapshot, calls } = fixture('<button aria-label="A"></button>');
    const [ref] = await snapshot();
    const button = page.querySelector('button')!;
    button.replaceWith(button.cloneNode(true));
    await expect(host.invoke('s', 'click', { ref })).rejects.toThrow(/ref|stale/i);
    await expect(host.invoke('other', 'click', { ref })).rejects.toThrow(/ref|stale/i);
    expect(calls).toEqual([]);
  });

  it('refuses blank read targets and invalidates cached cursors on a reload of the same URL', async () => {
    const { host, performance } = fixture('<p>Long content</p>');
    await expect(host.invoke('s', 'read_text', { ref: '' })).rejects.toThrow(/ref/i);
    const result = (await host.invoke('s', 'read_text', { maxChars: 1 })) as { nextCursor: string };
    expect(result.nextCursor).toBeTruthy();
    performance.timeOrigin++;
    await expect(host.invoke('s', 'read_text', { cursor: result.nextCursor })).rejects.toThrow(
      /cursor/i
    );
  });

  it('stops an ambiguous target or missing ref without guessing', async () => {
    const { host, calls } = fixture(
      '<button aria-label="Send"></button><button aria-label="Send"></button>'
    );
    for (const target of [{ target: 'Send' }, { target: 'Send', nth: 3 }, { ref: 'e1' }]) {
      const result = await host.invoke('s', 'act', { steps: [{ action: 'click', ...target }] });
      expect(parseBrowserActInterruption(result, 1)).toMatchObject({
        completed: 0,
        step: { ordinal: 1, delivery: 'not-dispatched' },
      });
    }
    expect(calls).toHaveLength(0);
  });

  it('invalidates refs on a same-URL document replacement or a tab loading/removal event', async () => {
    const { host, snapshot, performance, calls } = fixture('<button aria-label="A"></button>');
    for (const change of [
      () => performance.timeOrigin++,
      () => host.syncTabs([{ ...tab, loading: true }]),
      () => {
        host.syncTabs([]);
        host.setSessionTab('s', 5);
      },
    ]) {
      const [ref] = await snapshot();
      change();
      await expect(host.invoke('s', 'click', { ref })).rejects.toThrow(/ref|stale|document/i);
    }
    expect(calls).toEqual([]);
  });

  it('checks iframe offsets, borders and covering elements in the parent before mouseDown', async () => {
    const { host, snapshot, top, hooks, calls } = fixture(
      '<button aria-label="Frame"></button>',
      true
    );
    const [ref] = await snapshot();
    expect(ref).toBeTruthy();
    hooks.onInput = (_, data) => {
      if (data.type === 'mouseMoved') top.elementFromPoint = () => top.body;
    };
    await expect(host.invoke('s', 'click', { ref })).rejects.toThrow(/covered|遮挡/i);
    expect(calls).toMatchObject([{ type: 'mouseMoved', x: 47, y: 43 }]);
  });

  it('waits for the same visible frame text that a snapshot can see', async () => {
    const { host } = fixture('<p>Order confirmed</p>', true);
    await expect(
      host.invoke('s', 'wait', { kind: 'text', text: 'Order confirmed', timeoutMs: 200 })
    ).resolves.toMatchObject({
      matched: true,
      snapshot: expect.stringContaining('Order confirmed'),
    });
    await expect(
      host.invoke('s', 'wait', {
        kind: 'text',
        text: 'Order confirmed',
        state: 'absent',
        timeoutMs: 30,
      })
    ).rejects.toThrow(/timed out/);
  });

  it('does not click a new overlay under the same coordinates', async () => {
    const { host, top, hooks, calls } = fixture('<button>Open</button>');
    hooks.onInput = (_, event) => {
      if (event.type === 'mouseMoved') top.elementFromPoint = () => top.body;
    };
    await expect(host.invoke('s', 'click_xy', { x: 45, y: 10 })).rejects.toThrow(/target|covered/i);
    expect(calls.some((c) => c.type === 'mousePressed')).toBe(false);
  });

  it('verifies focused input in the owning frame and does not return a password', async () => {
    const { host, snapshot, page, top, hooks } = fixture(
      '<input type="password" placeholder="Secret">',
      true
    );
    const [ref] = await snapshot();
    const input = page.querySelector('input')!;
    hooks.onInput = (method, event) => {
      if (event.type === 'mouseReleased') {
        Object.defineProperty(page, 'activeElement', { value: input });
        Object.defineProperty(top, 'activeElement', { value: top.querySelector('iframe') });
      }
      if (method === 'Input.insertText') input.value = String(event.text);
    };
    const result = await host.invoke('s', 'fill', { ref, value: 'secret-content' });
    expect(input.value).toBe('secret-content');
    expect(JSON.stringify(result)).not.toContain('secret-content');
  });

  it.each([false, true])(
    'refuses unconfirmed input without ever submitting (focused=%s)',
    async (focused) => {
      const { host, snapshot, page, hooks, calls } = fixture('<input placeholder="Search">');
      const [ref] = await snapshot();
      hooks.onInput = (_, event) => {
        if (focused && event.type === 'mouseReleased')
          Object.defineProperty(page, 'activeElement', { value: page.querySelector('input') });
      };
      await expect(
        host.invoke('s', 'type', { ref, text: 'ignored', submit: true })
      ).rejects.toThrow(/focus|input|verify/i);
      expect(calls.filter((c) => c.method === 'Input.insertText')).toHaveLength(focused ? 1 : 0);
      expect(calls.some((c) => c.key === 'Enter')).toBe(false);
    }
  );

  it('does not replay or lose completion when the final observation fails', async () => {
    const { host, snapshot, hooks, calls } = fixture('<button aria-label="Send"></button>');
    const [ref] = await snapshot();
    hooks.onInput = (_, event) => {
      if (event.type === 'mouseReleased') hooks.failRead = true;
    };
    const receipt = await host.invoke('s', 'act', { steps: [{ action: 'click', ref }] });
    expect(parseBrowserActInterruption(receipt, 1)).toMatchObject({ completed: 1, step: null });
    expect(calls.filter((c) => c.type === 'mousePressed')).toHaveLength(1);
  });
});
