import type {
  DesignResult,
  DesignRootInfo,
  DesignRootRef,
  DesignToolCancelEvent,
  DesignToolRequestEvent,
} from '@shared/types/design';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/stores/sessions', () => ({
  useSessionsStore: { getState: () => ({ conversations: {} }) },
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: { getState: () => ({ projects: [], language: 'en' }) },
}));

import { isDesignViewingCwd } from './host/canvas-target';
import { designTools } from './host/registry';
import { setDesignViewingSession, startDesignRuntime } from './runtime';
import { setCanvasController } from './vetta/src/canvas/design-runtime';

let invoke: ((event: DesignToolRequestEvent) => void) | undefined;
let resolveRootImpl: (ref: DesignRootRef) => Promise<DesignResult<{ root: DesignRootInfo }>> =
  async (ref) => ({ ok: true, root: { ref, path: '/work' } });
const respondTool = vi.fn(async (_response: unknown) => ({ ok: true }));

beforeEach(() => {
  respondTool.mockClear();
  vi.stubGlobal('electronAPI', {
    design: {
      storage: async () => ({ ok: true, data: null }),
      network: async () => ({ ok: false, error: 'offline', code: 'FAILED' }),
      resolveRoot: (ref: DesignRootRef) => resolveRootImpl(ref),
      onToolRequest: (listener: typeof invoke) => {
        invoke = listener;
        return () => {};
      },
      onToolCancel: (_listener: (event: DesignToolCancelEvent) => void) => () => {},
      onHook: () => () => {},
      registerRuntime: async () => ({ ok: true }),
      respondTool: (response: unknown) => respondTool(response),
    },
  });
});

afterEach(() => {
  setCanvasController(null);
});

it('binds a sessionless editor to the authoritative project, not the previous Code chat', async () => {
  resolveRootImpl = async (ref) => ({ ok: true, root: { ref, path: '/work' } });
  await setDesignViewingSession(null, {}, false, { projectId: 'p', cwd: '/work' });
  expect(isDesignViewingCwd('/work')).toBe(true);
  await setDesignViewingSession(null, {}, false, { projectId: 'p', cwd: '/moved' });
  expect(isDesignViewingCwd('/work')).toBe(false);
});

it.each(['B', null])(
  'rejects same-cwd A canvas tools before dispatch while the studio is bound to %s',
  async (bound) => {
    resolveRootImpl = async (ref) => ({ ok: true, root: { ref, path: '/work' } });
    await setDesignViewingSession(bound, {}, false, { projectId: 'p', cwd: '/work' });
    setCanvasController({
      cwd: '/work',
      session: { vetdPath: '/work/demo.vetd', dirPath: '/work/demo.vetd' },
    } as never);
    for (const tool of ['vetd_create', 'vetd_screenshot', 'vetd_notes', 'vetd_status'] as const) {
      const original = designTools.get(tool)!;
      const handler = vi.fn(() => ({ ok: true, vetdPath: '/work/demo.vetd' }));
      designTools.set(tool, { ...original, handler });
      respondTool.mockClear();
      try {
        invoke?.({
          requestId: `${tool}-${bound}`,
          tool,
          params: {},
          session: { sessionId: 'A', cwd: '/work' },
        });
        await vi.waitFor(() => expect(respondTool).toHaveBeenCalledTimes(1));
        expect(handler).not.toHaveBeenCalled();
        const response = respondTool.mock.calls[0]?.[0] as {
          result: { content: [{ text: string }] };
        };
        expect(JSON.parse(response.result.content[0].text)).toMatchObject({
          ok: false,
          retryable: true,
        });
      } finally {
        designTools.set(tool, original);
      }
    }
  }
);

it.each([true, false])(
  'allows the bound studio chat, retaining traditional same-cwd Code targeting (studio=%s)',
  async (studio) => {
    resolveRootImpl = async (ref) => ({ ok: true, root: { ref, path: '/work' } });
    await setDesignViewingSession(
      studio ? 'A' : 'B',
      {},
      false,
      studio ? { projectId: 'p', cwd: '/work' } : undefined
    );
    const original = designTools.get('vetd_create')!;
    const handler = vi.fn(() => ({ ok: true, vetdPath: '/work/demo.vetd' }));
    designTools.set('vetd_create', { ...original, handler });
    setCanvasController({
      cwd: '/work',
      session: { vetdPath: '/work/demo.vetd', dirPath: '/work/demo.vetd' },
    } as never);
    try {
      invoke?.({
        requestId: `code-${studio}`,
        tool: 'vetd_create',
        params: {},
        session: { sessionId: 'A', cwd: '/work' },
      });
      await vi.waitFor(() => expect(respondTool).toHaveBeenCalledTimes(1));
      expect(handler).toHaveBeenCalledOnce();
    } finally {
      designTools.set('vetd_create', original);
    }
  }
);

it('does not let A bypass its original studio binding by exiting to Code during root resolution', async () => {
  resolveRootImpl = async (ref) => ({ ok: true, root: { ref, path: '/work' } });
  await setDesignViewingSession('A', {}, false, { projectId: 'p', cwd: '/work' });
  const original = designTools.get('vetd_create')!;
  const handler = vi.fn(() => ({ ok: false }));
  designTools.set('vetd_create', { ...original, handler });
  const root = Promise.withResolvers<DesignResult<{ root: DesignRootInfo }>>();
  resolveRootImpl = async (ref) =>
    ref.kind === 'session' && ref.sessionId === 'A'
      ? root.promise
      : { ok: true, root: { ref, path: '/work' } };
  try {
    invoke?.({
      requestId: 'stale',
      tool: 'vetd_create',
      params: {},
      session: { sessionId: 'A', cwd: '/work' },
    });
    await setDesignViewingSession('B', {}, false);
    root.resolve({ ok: true, root: { ref: { kind: 'session', sessionId: 'A' }, path: '/work' } });
    await vi.waitFor(() => expect(respondTool).toHaveBeenCalledOnce());
    expect(handler).not.toHaveBeenCalled();
  } finally {
    designTools.set('vetd_create', original);
  }
});

it('ignores stale resolveDesignRoot replies for the same session id', async () => {
  const first = Promise.withResolvers<DesignResult<{ root: DesignRootInfo }>>();
  const second = Promise.withResolvers<DesignResult<{ root: DesignRootInfo }>>();
  let calls = 0;
  resolveRootImpl = async () => (++calls === 1 ? first.promise : second.promise);
  await startDesignRuntime({});

  const older = setDesignViewingSession('s1', {}, false);
  await vi.waitFor(() => expect(calls).toBe(1));
  const newer = setDesignViewingSession('s1', {}, false);
  await vi.waitFor(() => expect(calls).toBe(2));
  second.resolve({ ok: true, root: { ref: { kind: 'session', sessionId: 's1' }, path: '/wt' } });
  await newer;
  expect(isDesignViewingCwd('/wt')).toBe(true);

  first.resolve({ ok: true, root: { ref: { kind: 'session', sessionId: 's1' }, path: '/repo' } });
  await older;
  expect(isDesignViewingCwd('/wt')).toBe(true);
  expect(isDesignViewingCwd('/repo')).toBe(false);
});

it('waits for in-flight viewing bind and reconciles stale viewingCwd for the viewed session without allowing background sessions', async () => {
  const bindingRoot = Promise.withResolvers<DesignResult<{ root: DesignRootInfo }>>();
  let mode: 'pending' | 'fail' | 'ready' = 'pending';
  resolveRootImpl = async (ref) => {
    if (ref.kind !== 'session') return { ok: false, code: 'ROOT_UNAVAILABLE', error: 'bad' };
    if (ref.sessionId === 'bg') return { ok: true, root: { ref, path: '/other' } };
    if (mode === 'pending') return bindingRoot.promise;
    if (mode === 'fail') return { ok: false, code: 'ROOT_UNAVAILABLE', error: 'not ready yet' };
    return { ok: true, root: { ref, path: '/work' } };
  };
  await startDesignRuntime({});

  const createHandler = vi.fn(() => ({ ok: true, vetdPath: '/work/designs/app.vetd' }));
  designTools.set('vetd_create', {
    id: 'vetd_create',
    description: '',
    parameters: {},
    handler: createHandler,
  });

  // 1) Tool arrives while setDesignViewingSession('s1') is still resolving root.
  const binding = setDesignViewingSession('s1', {}, false);
  createHandler.mockImplementationOnce(() => {
    setCanvasController({
      cwd: '/work',
      session: { vetdPath: '/work/designs/app.vetd', dirPath: '/work/designs/app.vetd' },
    } as never);
    return { ok: true, vetdPath: '/work/designs/app.vetd' };
  });
  invoke?.({
    requestId: 'req-inflight',
    tool: 'vetd_create',
    params: {},
    session: { sessionId: 's1', cwd: '/work' },
  });
  mode = 'ready';
  bindingRoot.resolve({
    ok: true,
    root: { ref: { kind: 'session', sessionId: 's1' }, path: '/work' },
  });
  await binding;
  await vi.waitFor(() => expect(respondTool).toHaveBeenCalledTimes(1));
  const firstReply = respondTool.mock.calls[0]?.[0] as {
    ok: boolean;
    result?: { content: Array<{ text: string }> };
  };
  expect(firstReply.ok).toBe(true);
  expect(JSON.parse(firstReply.result!.content[0].text)).toMatchObject({
    ok: true,
    vetdPath: '/work/designs/app.vetd',
  });

  // 2) Initial bind failed transiently (viewingCwd became null), then workspace became ready.
  mode = 'fail';
  await setDesignViewingSession('s1', {}, false);
  expect(isDesignViewingCwd('/work')).toBe(false);
  mode = 'ready';
  createHandler.mockImplementationOnce(() => {
    setCanvasController({
      cwd: '/work',
      session: { vetdPath: '/work/designs/app2.vetd', dirPath: '/work/designs/app2.vetd' },
    } as never);
    return { ok: true, vetdPath: '/work/designs/app2.vetd' };
  });
  invoke?.({
    requestId: 'req-recovered',
    tool: 'vetd_create',
    params: {},
    session: { sessionId: 's1', cwd: '/work' },
  });
  await vi.waitFor(() => expect(respondTool).toHaveBeenCalledTimes(2));
  const secondReply = respondTool.mock.calls[1]?.[0] as {
    ok: boolean;
    result?: { content: Array<{ text: string }> };
  };
  expect(secondReply.ok).toBe(true);
  expect(JSON.parse(secondReply.result!.content[0].text)).toMatchObject({
    ok: true,
    vetdPath: '/work/designs/app2.vetd',
  });
  expect(isDesignViewingCwd('/work')).toBe(true);

  // 3) Background session 'bg' is still rejected and must not steal viewingCwd.
  invoke?.({
    requestId: 'req-bg',
    tool: 'vetd_create',
    params: {},
    session: { sessionId: 'bg', cwd: '/other' },
  });
  await vi.waitFor(() => expect(respondTool).toHaveBeenCalledTimes(3));
  const thirdReply = respondTool.mock.calls[2]?.[0] as {
    ok: boolean;
    result?: { content: Array<{ text: string }> };
  };
  expect(thirdReply.ok).toBe(true);
  expect(JSON.parse(thirdReply.result!.content[0].text)).toMatchObject({
    ok: false,
    retryable: true,
    error: expect.stringContaining('another project'),
  });
  expect(isDesignViewingCwd('/work')).toBe(true);
});
