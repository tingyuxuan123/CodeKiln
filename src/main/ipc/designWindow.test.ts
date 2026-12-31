import { IPC_CHANNELS } from '@shared/types/ipc';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('../windows/createAppWindow', () => ({
  getWindowWebContents: vi.fn(),
  sendToWindow: vi.fn(),
}));
vi.mock('../windows/MainWindow', () => ({ getMainWindow: vi.fn(), isMainWebContents: vi.fn() }));
vi.mock('../windows/DesignWindow', () => ({}));
vi.mock('./agent', () => ({}));

import { createDesignWindowHandlers } from './designWindow';

const MAIN = 1;
const DESIGN = 9;

function setup() {
  const toSession: Array<{ sessionId: string; channel: string; payload: unknown }> = [];
  const toMain: Array<{ channel: string; payload: Record<string, unknown> }> = [];
  let mainAlive = true;
  let bound: string | null = null;
  const deps = {
    isMain: (id: number) => id === MAIN,
    mainId: () => (mainAlive ? MAIN : null),
    boundSession: (id: number) => (id === DESIGN ? 'root' : id === 10 ? bound : null),
    boundProject: (id: number) => (id === 10 ? 'p' : null),
    projectTarget: vi.fn(
      async (id: string, session?: string) => id === 'p' && (!session || session === 'local')
    ),
    openProject: vi.fn(),
    showChat: vi.fn(),
    bindProject: vi.fn((_id: number, session: string) => {
      bound = session;
      return true;
    }),
    target: vi.fn((id: string) => (id === 'root' || id === 'child' ? 'root' : null)),
    open: vi.fn(),
    root: vi.fn((): string | null => '/main'),
    openedRoot: vi.fn((): string | null => '/main'),
    sessions: () => (bound ? ['root', bound] : ['root']),
    drafts: () => ['draft-A'],
    projectForSession: (id: string) => (id === 'root' ? null : 'p'),
    ready: vi.fn(() => true),
    toolBusy: vi.fn(() => false),
    inProject: (projectId: string, id: string) =>
      projectId === 'p' && ['local', 'next', 'third'].includes(id),
    sendToSession: (sessionId: string, channel: string, payload: unknown) =>
      toSession.push({ sessionId, channel, payload }),
    sendToMain: (channel: string, payload: unknown) => {
      if (!mainAlive) return false;
      toMain.push({ channel, payload: payload as Record<string, unknown> });
      return true;
    },
    timeoutMs: 50,
  };
  const handlers = createDesignWindowHandlers(deps);
  return {
    handlers,
    deps,
    toSession,
    toMain,
    setBound: (id: string | null) => {
      bound = id;
    },
    killMain: () => (mainAlive = false),
  };
}

const tool = {
  type: 'tool-call-args',
  toolCallId: 't1',
  toolName: 'edit',
  args: { path: '/p/a.vetd/frames/home.tsx' },
} as const;

afterEach(() => vi.useRealTimers());

describe('design window IPC', () => {
  it('allows image-only delivery to the exact live owner; rejects malformed content, file paths, MIME spoofing or excessive data before relay', async () => {
    const { handlers, toMain, setBound } = setup();
    const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };
    const input = { text: '', images: [image], expectedSessionId: 'local' };
    expect(await handlers.prompt(10, input)).toMatchObject({ status: 'failed' });
    setBound('local');
    for (const images of [
      [],
      null,
      'a',
      [null],
      [{ ...image, path: '/private' }],
      [{ ...image, id: 'abc' }],
      [{ ...image, mimeType: 'image/svg+xml' }],
      [{ ...image, mimeType: 'image/jpeg' }],
      [{ ...image, data: 'data:image/png;base64,xxx' }],
      [{ ...image, data: 'iVBORw0KGgo==' }],
      [{ ...image, data: 'a'.repeat(7 * 1024 * 1024 + 4) }],
      Array(5).fill(image),
    ]) {
      expect(await handlers.prompt(10, { ...input, images })).toMatchObject({ status: 'failed' });
    }
    expect(await handlers.prompt(10, { ...input, expectedSessionId: 'other' })).toMatchObject({
      status: 'failed',
    });
    expect(await handlers.prompt(DESIGN, { text: '', images: [image] })).toMatchObject({
      status: 'failed',
    });
    expect(toMain).toHaveLength(0);
    const result = handlers.prompt(10, input);
    expect(toMain[0]?.payload).toMatchObject({ sessionId: 'local', text: '', images: [image] });
    const requestId = toMain[0].payload.requestId;
    expect(await handlers.bind(MAIN, { requestId, sessionId: 'local' })).toEqual({ ok: true });
    handlers.promptResponse(MAIN, { requestId, status: 'sent' });
    expect(await result).toEqual({ status: 'sent' });
  });

  it('narrows configure variants, serializes against other commands, rechecks the live owner and busy status before application', async () => {
    const { handlers, toMain, setBound } = setup();
    setBound('local');
    const config = {
      expectedSessionId: 'local',
      configure: { kind: 'model', providerId: 'pid', modelId: 'org/model' },
    };
    for (const configure of [
      false,
      {},
      { ...config.configure, path: 'foo' },
      { ...config.configure, providerId: ' ' },
      { ...config.configure, modelId: 'a'.repeat(257) },
      { kind: 'thinking', level: 'off' },
      { kind: 'reasoning', enabled: 'false' },
    ])
      expect(await handlers.prompt(10, { ...config, configure })).toMatchObject({
        status: 'failed',
      });
    for (const raw of [
      { ...config, expectedSessionId: 'stale' },
      { ...config, text: 'message' },
      { configure: config.configure },
      { ...config, images: [] },
    ])
      expect(await handlers.prompt(10, raw)).toMatchObject({ status: 'failed' });
    expect(toMain).toHaveLength(0);
    const pending = handlers.prompt(10, config);
    expect(toMain[0]?.payload).toMatchObject({
      sessionId: 'local',
      configure: config.configure,
      text: '',
    });
    const requestId = toMain[0].payload.requestId;
    expect(
      await handlers.prompt(10, { expectedSessionId: 'local', text: 'not yet' })
    ).toMatchObject({ status: 'failed' });
    handlers.state(MAIN, { sessionId: 'local', streaming: true, events: [] });
    expect(await handlers.bind(MAIN, { requestId, sessionId: 'local' })).toMatchObject({
      ok: false,
    });
    handlers.promptResponse(MAIN, { requestId, status: 'failed' });
    await pending;
    expect(await handlers.prompt(10, config)).toMatchObject({ status: 'failed' });
    for (const configure of [
      { kind: 'thinking', level: 'medium' },
      { kind: 'reasoning', enabled: false },
    ]) {
      const task = handlers.prompt(DESIGN, { expectedSessionId: 'root', configure });
      const id = toMain.at(-1)!.payload.requestId;
      expect(toMain.at(-1)!.payload).toMatchObject({ sessionId: 'root', configure });
      expect(await handlers.bind(MAIN, { requestId: id, sessionId: 'root' })).toEqual({ ok: true });
      handlers.promptResponse(MAIN, { requestId: id, status: 'sent' });
      expect(await task).toEqual({ status: 'sent' });
    }
  });

  it('accepts only bounded timeline metadata and chat controls, and does not surface reasoning or attachment contents', () => {
    const { handlers } = setup();
    const tool = { role: 'tool', text: 'read', state: 'error', key: '2:3', timestamp: 123 };
    const chat = {
      title: 'A',
      providerId: 'provider',
      model: 'my-model',
      reasoningEnabled: false,
      thinkingLevel: 'high',
      needsAttention: false,
      messages: [tool, { role: 'assistant', model: 'actual', text: 'a', key: '2:4' }],
    };
    const push = (value: unknown) =>
      handlers.state(MAIN, { sessionId: 'root', events: [], streaming: false, chat: value });
    expect(push(chat)).toEqual({ ok: true });
    expect(handlers.info(DESIGN)).toMatchObject({ chat });
    for (const invalid of [
      { ...chat, providerId: '' },
      { ...chat, thinkingLevel: 'invalid' },
      { ...chat, reasoningEnabled: 1 },
      ...[
        { timestamp: Infinity },
        { state: 'raw' },
        { model: 'bad' },
        { key: '2:3/secret' },
        { args: {} },
        { data: 'base64' },
      ].map((extra) => ({ ...chat, messages: [{ ...tool, ...extra }] })),
    ])
      expect(push(invalid)).toMatchObject({ ok: false });
  });
  it('reserves only the outgoing verified owner on a successful switch, never accepts draft contents or a draft id', async () => {
    const { handlers, deps, toMain, setBound } = setup();
    expect(handlers.list(MAIN, 'drafts')).toEqual(['draft-A']);
    expect(handlers.list(DESIGN, 'drafts')).toEqual([]);
    expect(handlers.list(MAIN, 'not valid')).toEqual([]);
    setBound('local');
    deps.projectTarget.mockResolvedValue(true);
    const select = { connect: true, expectedSessionId: 'local', selectSessionId: 'next' };
    for (const bad of [
      { ...select, keepDraft: 'draft contents' },
      { ...select, keepDraft: 'other' },
      { connect: true, expectedSessionId: 'local', keepDraft: true },
      { text: 'send', expectedSessionId: 'local', keepDraft: true },
    ])
      expect(await handlers.prompt(10, bad)).toMatchObject({ status: 'failed' });
    expect(toMain).toHaveLength(0);
    const pending = handlers.prompt(10, { ...select, keepDraft: true });
    const requestId = toMain[0].payload.requestId;
    expect(await handlers.bind(MAIN, { requestId, sessionId: 'next' })).toEqual({ ok: true });
    expect(deps.bindProject).toHaveBeenCalledExactlyOnceWith(10, 'next', 'local', true);
    handlers.promptResponse(MAIN, { requestId, status: 'sent' });
    await expect(pending).resolves.toEqual({ status: 'sent' });
  });
  it('changes a project chat only on the requested target, from the expected owner, once and while idle', async () => {
    const { handlers, toMain, deps, setBound } = setup();
    setBound('local');
    deps.projectTarget.mockImplementation(async (p, id) => p === 'p' && id !== 'foreign');
    const select = { connect: true, expectedSessionId: 'local', selectSessionId: 'next' };
    for (const invalid of [
      { ...select, expectedSessionId: 'other' },
      { ...select, selectSessionId: 'local' },
      { ...select, selectSessionId: 'foreign' },
      { ...select, selectSessionId: '' },
      { ...select, newChat: true },
      { ...select, projectId: 'p' },
      { connect: true, selectSessionId: 'next' },
      { text: 'late', expectedSessionId: 'next' },
      { text: 'late' },
      { stop: true, expectedSessionId: 'other' },
    ])
      expect(await handlers.prompt(10, invalid)).toMatchObject({ status: 'failed' });
    expect(await handlers.prompt(DESIGN, { ...select, expectedSessionId: 'root' })).toMatchObject({
      status: 'failed',
    });
    expect(toMain).toHaveLength(0);
    const pending = handlers.prompt(10, select);
    expect(toMain[0].payload).toMatchObject({
      projectId: 'p',
      sessionId: 'local',
      selectSessionId: 'next',
      connect: true,
    });
    const requestId = toMain[0].payload.requestId;
    expect(await handlers.prompt(10, { text: 'late', expectedSessionId: 'local' })).toMatchObject({
      status: 'failed',
    });
    expect(
      await handlers.prompt(10, { connect: true, newChat: true, expectedSessionId: 'local' })
    ).toMatchObject({ status: 'failed' });
    expect(await handlers.bind(MAIN, { requestId, sessionId: 'third' })).toMatchObject({
      ok: false,
    });
    expect(await handlers.bind(MAIN, { requestId, sessionId: 'next' })).toEqual({ ok: true });
    expect(deps.bindProject).toHaveBeenCalledExactlyOnceWith(10, 'next', 'local', false);
    handlers.promptResponse(MAIN, { requestId, status: 'sent' });
    expect(await pending).toEqual({ status: 'sent' });
    expect(handlers.info(10)).toMatchObject({ sessionId: 'next' });
    deps.ready.mockReturnValueOnce(false);
    expect(
      await handlers.prompt(10, { text: 'not ready', expectedSessionId: 'next' })
    ).toMatchObject({ status: 'failed' });
    deps.toolBusy.mockReturnValueOnce(true);
    expect(
      await handlers.prompt(10, { connect: true, newChat: true, expectedSessionId: 'next' })
    ).toMatchObject({ status: 'failed' });
    expect(await handlers.prompt(10, { text: 'stale', expectedSessionId: 'local' })).toMatchObject({
      status: 'failed',
    });
    const fresh = handlers.prompt(10, { connect: true, newChat: true, expectedSessionId: 'next' });
    const req = toMain.at(-1)!.payload.requestId;
    expect(await handlers.bind(MAIN, { requestId: req, sessionId: 'third' })).toEqual({ ok: true });
    handlers.promptResponse(MAIN, { requestId: req, status: 'sent' });
    await expect(fresh).resolves.toEqual({ status: 'sent' });
    expect(deps.bindProject).toHaveBeenLastCalledWith(10, 'third', 'next', false);
  });

  it('rechecks pending ownership, running state, and deadline after asynchronous project authorization', async () => {
    const { handlers, toMain, deps, setBound } = setup();
    setBound('local');
    const select = { connect: true, expectedSessionId: 'local', selectSessionId: 'next' };
    for (const race of ['switched', 'running', 'expired']) {
      const gate = Promise.withResolvers<boolean>();
      deps.projectTarget.mockImplementation(async () => gate.promise);
      const task = handlers.prompt(10, select);
      const requestId = toMain.at(-1)!.payload.requestId;
      const bind = handlers.bind(MAIN, { requestId, sessionId: 'next' });
      if (race === 'switched') setBound('third');
      if (race === 'running')
        handlers.state(MAIN, { sessionId: 'local', events: [], streaming: true });
      if (race === 'expired') await task;
      gate.resolve(true);
      expect(await bind).toMatchObject({ ok: false });
      handlers.promptResponse(MAIN, { requestId, status: 'failed' });
      await task;
      setBound('local');
      handlers.state(MAIN, { sessionId: 'local', events: [], streaming: false });
    }
    expect(deps.bindProject).not.toHaveBeenCalled();
  });

  it('only forwards bounded same-project summaries, and accepts a stop for the exact live turn only', async () => {
    const { handlers, deps, toSession, setBound, toMain } = setup();
    setBound('local');
    const chat = {
      title: 'Owner',
      messages: [],
      needsAttention: false,
      runStartedAt: 100,
      sessions: [
        { id: 'local', title: 'Owner' },
        { id: 'next', title: 'Other' },
        { id: 'foreign', title: 'private' },
      ],
    };
    const state = { sessionId: 'local', streaming: true, events: [], chat };
    expect(handlers.state(MAIN, state)).toEqual({ ok: true });
    expect(handlers.info(10)).toMatchObject({ chat: { sessions: chat.sessions.slice(0, 2) } });
    expect(JSON.stringify(toSession)).not.toContain('private');
    expect(handlers.state(MAIN, { ...state, sessionId: 'root' })).toEqual({ ok: true });
    expect(handlers.info(DESIGN)).not.toHaveProperty('chat.sessions');
    for (const sessions of [
      [{ id: 's', title: 'x', cwd: 'bad' }],
      [{ id: 's', title: 'x'.repeat(257) }],
      Array(101).fill(chat.sessions[0]),
    ])
      expect(handlers.state(MAIN, { ...state, chat: { ...chat, sessions } })).toMatchObject({
        ok: false,
      });
    for (const input of [
      { connect: true, newChat: true, expectedSessionId: 'local' },
      { stop: true, expectedSessionId: 'local', runStartedAt: 99 },
      { stop: true, expectedSessionId: 'local', text: 'x' },
    ])
      expect(await handlers.prompt(10, input)).toMatchObject({ status: 'failed' });
    expect(toMain).toHaveLength(0);
    const pending = handlers.prompt(10, {
      stop: true,
      expectedSessionId: 'local',
      runStartedAt: 100,
    });
    const request = toMain[0].payload;
    expect(request).toMatchObject({ stop: true, runStartedAt: 100, sessionId: 'local', text: '' });
    expect(await handlers.bind(MAIN, { requestId: request.requestId, sessionId: 'local' })).toEqual(
      { ok: true }
    );
    expect(deps.bindProject).not.toHaveBeenCalled();
    handlers.promptResponse(MAIN, { requestId: request.requestId, status: 'sent' });
    await expect(pending).resolves.toEqual({ status: 'sent' });
  });
  it('passes a gallery identity, never a disk path, and keeps drafts separate from explicit sends', async () => {
    const { handlers, deps } = setup();
    const doc = { kind: 'document', folder: 'designs', name: '我的稿.vetd' };
    for (const launch of [
      doc,
      { ...doc, folder: 'root' },
      { kind: 'draft', text: '留白 ' },
      { kind: 'prompt', text: '开始' },
    ]) {
      expect(await handlers.open(MAIN, { projectId: 'p', launch })).toEqual({ ok: true });
      expect(deps.openProject).toHaveBeenLastCalledWith('p', launch);
    }
    for (const launch of [
      null,
      {},
      { ...doc, folder: '..' },
      { ...doc, path: '/x' },
      ...[
        'a/b.vetd',
        '../x.vetd',
        '/x.vetd',
        'a\\x.vetd',
        'b:\\x.vetd',
        'a\0.vetd',
        'other.ts',
        '',
      ].map((name) => ({ ...doc, name })),
      { kind: 'draft', text: '' },
      { kind: 'prompt', text: '   ' },
      { kind: 'prompt', text: 'a', sessionId: 'local' },
      { kind: 'prompt', text: 'a'.repeat(262145) },
    ])
      expect(await handlers.open(MAIN, { projectId: 'p', launch })).toMatchObject({ ok: false });
    expect(deps.openProject).toHaveBeenCalledTimes(4);
  });

  it('connects to a project chat without sending a message; only the bound window can reveal it', async () => {
    const { handlers, deps, toMain } = setup();
    expect(await handlers.showChat(MAIN)).toMatchObject({ ok: false });
    expect(await handlers.showChat(10)).toMatchObject({ ok: false });
    expect(deps.showChat).not.toHaveBeenCalled();
    for (const raw of [
      { connect: true, text: 'oops' },
      { connect: true, sessionId: 'local' },
      { connect: false },
      { text: '', newChat: true },
    ])
      expect(await handlers.prompt(10, raw)).toMatchObject({ status: 'failed' });
    const pending = handlers.prompt(10, { connect: true, newChat: true });
    expect(toMain).toHaveLength(1);
    expect(toMain[0].payload).toMatchObject({
      sessionId: null,
      projectId: 'p',
      text: '',
      connect: true,
      newChat: true,
    });
    const requestId = toMain[0].payload.requestId;
    expect(await handlers.bind(MAIN, { requestId, sessionId: 'local' })).toEqual({ ok: true });
    handlers.promptResponse(MAIN, { requestId, status: 'sent' });
    await expect(pending).resolves.toEqual({ status: 'sent' });
    expect(await handlers.showChat(10)).toEqual({ ok: true });
    expect(deps.showChat).toHaveBeenCalledExactlyOnceWith('local');
    expect(await handlers.prompt(10, { connect: true, newChat: true })).toMatchObject({
      status: 'failed',
    });
    deps.projectTarget.mockResolvedValueOnce(false);
    expect(await handlers.showChat(10)).toMatchObject({ ok: false });
    expect(deps.showChat).toHaveBeenCalledOnce();
  });

  it('relays only bounded chat text to its own session, including on window reload', () => {
    const { handlers, toSession } = setup();
    const chat = {
      title: '留白',
      needsAttention: true,
      model: 'sample',
      messages: [
        { role: 'user', text: '问' },
        { role: 'assistant', text: '答' },
        { role: 'tool', text: 'read' },
      ],
    };
    const base = { sessionId: 'root', streaming: false, events: [] };
    expect(handlers.state(MAIN, { ...base, chat })).toEqual({ ok: true });
    expect(toSession[0].payload).toEqual({ ...base, chat });
    expect(handlers.info(DESIGN)).toMatchObject({ chat });
    expect(handlers.info(10)).not.toHaveProperty('chat');
    for (const bad of [
      { ...chat, data: 'secret' },
      { ...chat, title: 'a'.repeat(257) },
      { ...chat, needsAttention: 'yes' },
      { ...chat, messages: [{ role: 'thinking', text: 'x' }] },
      { ...chat, messages: [{ role: 'tool', text: 'read', arguments: {} }] },
      { ...chat, messages: Array(41).fill(chat.messages[0]) },
      { ...chat, messages: Array(5).fill({ role: 'user', text: 'x'.repeat(8000) }) },
    ])
      expect(handlers.state(MAIN, { ...base, chat: bad })).toMatchObject({ ok: false });
    expect(toSession).toHaveLength(1);
    handlers.windowsChanged([]);
    expect(handlers.info(DESIGN)).not.toHaveProperty('chat');
  });

  it('opens a local project without creating a chat; never accepts renderer paths or caller-selected session', async () => {
    const { handlers, deps, toMain } = setup();
    for (const raw of [
      { projectId: 'ssh' },
      { projectId: '' },
      { projectId: 'p', cwd: '/other' },
      { projectId: 'p', sessionId: 'bad' },
    ]) {
      expect(await handlers.open(MAIN, raw)).toMatchObject({ ok: false });
    }
    expect(await handlers.open(DESIGN, { projectId: 'p' })).toMatchObject({ ok: false });
    expect(await handlers.open(MAIN, { projectId: 'p' })).toEqual({ ok: true });
    expect(deps.openProject).toHaveBeenCalledExactlyOnceWith('p');
    expect(handlers.info(10)).toEqual({
      ok: true,
      projectId: 'p',
      sessionId: null,
      streaming: false,
    });
    expect(toMain).toHaveLength(0);
    await expect(handlers.prompt(10, { sessionId: 'bad', text: 'x' })).resolves.toMatchObject({
      status: 'failed',
    });
  });

  it('binds once, only on the main window reply to a project prompt and after canonical root verification', async () => {
    const { handlers, deps, toMain } = setup();
    const pending = handlers.prompt(10, { text: 'notes' });
    expect(toMain[0]?.payload).toMatchObject({ projectId: 'p', sessionId: null, text: 'notes' });
    const requestId = toMain[0].payload.requestId;
    const reply = { requestId, sessionId: 'local' };
    for (const raw of [
      { requestId, sessionId: 'wrong' },
      { ...reply, cwd: '/p' },
      { ...reply, requestId: 'other' },
    ])
      expect(await handlers.bind(MAIN, raw)).toMatchObject({ ok: false });
    expect(await handlers.bind(DESIGN, reply)).toMatchObject({ ok: false });
    expect(deps.bindProject).not.toHaveBeenCalled();
    expect(await handlers.bind(MAIN, reply)).toEqual({ ok: true });
    expect(handlers.info(10)).toMatchObject({ sessionId: 'local', projectId: 'p' });
    expect(deps.bindProject).toHaveBeenCalledExactlyOnceWith(10, 'local');
    expect(handlers.promptResponse(MAIN, { requestId, status: 'sent' })).toBe(true);
    await expect(pending).resolves.toEqual({ status: 'sent' });
    expect(await handlers.bind(MAIN, reply)).toMatchObject({ ok: false });
  });
  it('info replays only unfinished activity after the renderer has subscribed', () => {
    const { handlers, toSession } = setup();
    handlers.state(MAIN, {
      sessionId: 'root',
      streaming: true,
      events: [tool, { ...tool, toolCallId: 't2' }],
    });
    handlers.state(MAIN, {
      sessionId: 'root',
      streaming: true,
      events: [{ type: 'tool-call-end', toolCallId: 't2', toolName: 'edit', isError: false }],
    });
    toSession.length = 0; // initial pushes were sent before the window listener existed
    handlers.info(DESIGN);
    expect(toSession).toEqual([
      {
        sessionId: 'root',
        channel: IPC_CHANNELS.DESIGN_WINDOW_STATE,
        payload: { sessionId: 'root', streaming: true, events: [tool] },
      },
    ]);
    handlers.windowsChanged([]);
    toSession.length = 0;
    handlers.info(DESIGN);
    expect(toSession).toEqual([]);
  });

  it('only the main window opens windows, for sessions Main resolves to a local root', async () => {
    const { handlers, deps } = setup();
    expect(await handlers.open(DESIGN, 'root')).toMatchObject({ ok: false });
    expect(await handlers.open(MAIN, 'child')).toEqual({ ok: true });
    expect(deps.open).toHaveBeenCalledWith('root', '/main');
    for (const raw of ['ssh', '', 42, null, { sessionId: 'root' }, 'x'.repeat(300)])
      expect(await handlers.open(MAIN, raw)).toMatchObject({ ok: false });
    expect(deps.open).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale Code canvas after workspace migration, before any dispatch to the host', async () => {
    const { handlers, deps, toMain } = setup();
    deps.root.mockReturnValue('/worktree');
    await expect(handlers.prompt(DESIGN, { text: 'do not send' })).resolves.toMatchObject({
      status: 'failed',
    });
    expect(toMain).toEqual([]);
    deps.root.mockReturnValue(null);
    await expect(handlers.open(MAIN, 'root')).resolves.toMatchObject({ ok: false });
    expect(deps.open).not.toHaveBeenCalled();
    await expect(handlers.prompt(DESIGN, { text: 'missing' })).resolves.toMatchObject({
      status: 'failed',
    });
    expect(toMain).toEqual([]);
  });

  it('lists popped sessions only to the main window', () => {
    const { handlers } = setup();
    expect(handlers.list(MAIN)).toEqual(['root']);
    expect(handlers.list(DESIGN)).toEqual([]);
  });

  it('forwards validated state from the main window and replays streaming via info', () => {
    const { handlers, toSession } = setup();
    expect(handlers.info(DESIGN)).toEqual({ ok: true, sessionId: 'root', streaming: false });
    expect(handlers.state(MAIN, { sessionId: 'root', streaming: true, events: [tool] })).toEqual({
      ok: true,
    });
    expect(toSession).toEqual([
      {
        sessionId: 'root',
        channel: IPC_CHANNELS.DESIGN_WINDOW_STATE,
        payload: { sessionId: 'root', streaming: true, events: [tool] },
      },
    ]);
    expect(handlers.info(DESIGN)).toEqual({ ok: true, sessionId: 'root', streaming: true });
    expect(handlers.info(MAIN)).toMatchObject({ ok: false });
  });

  it('rejects state from other senders, for unpopped sessions, or with bad events', () => {
    const { handlers, toSession } = setup();
    const bad = [
      [DESIGN, { sessionId: 'root', streaming: true, events: [] }],
      [MAIN, { sessionId: 'other', streaming: true, events: [] }],
      [MAIN, { sessionId: 'root', streaming: 'yes', events: [] }],
      [MAIN, { sessionId: 'root', streaming: true, events: [{ ...tool, toolName: 'bash' }] }],
      [MAIN, { sessionId: 'root', streaming: true, events: [{ ...tool, args: { path: 1 } }] }],
      [MAIN, { sessionId: 'root', streaming: true, events: Array(501).fill(tool) }],
      [MAIN, { sessionId: 'root', streaming: true, events: [], extra: 1 }],
    ] as const;
    for (const [sender, raw] of bad)
      expect(handlers.state(sender, raw)).toMatchObject({ ok: false });
    expect(toSession).toEqual([]);
  });

  it('drops the streaming cache when a window closes', () => {
    const { handlers } = setup();
    handlers.state(MAIN, { sessionId: 'root', streaming: true, events: [] });
    handlers.windowsChanged([]);
    handlers.windowsChanged(['root']);
    expect(handlers.info(DESIGN)).toMatchObject({ streaming: false });
  });

  it('relays prompts to the main window with the bound session, answered only by main', async () => {
    const { handlers, toMain } = setup();
    const pending = handlers.prompt(DESIGN, { text: 'fix notes', skipIfStreaming: true });
    const request = toMain[0];
    expect(request.channel).toBe(IPC_CHANNELS.DESIGN_WINDOW_PROMPT_REQUEST);
    expect(request.payload).toMatchObject({
      sessionId: 'root',
      text: 'fix notes',
      skipIfStreaming: true,
    });
    const requestId = request.payload.requestId;
    expect(handlers.promptResponse(DESIGN, { requestId, status: 'sent' })).toBe(false);
    expect(handlers.promptResponse(MAIN, { requestId, status: 'bogus' })).toBe(false);
    expect(handlers.promptResponse(MAIN, { requestId, status: 'queued' })).toBe(true);
    await expect(pending).resolves.toEqual({ status: 'queued' });
    expect(handlers.promptResponse(MAIN, { requestId, status: 'sent' })).toBe(false);
  });

  it('fails prompts from non-design senders, bad input, missing main window or timeout', async () => {
    const { handlers, toMain, killMain } = setup();
    await expect(handlers.prompt(MAIN, { text: 'x' })).resolves.toMatchObject({
      status: 'failed',
    });
    for (const raw of [null, { text: '' }, { text: 1 }, { text: 'x', sessionId: 'other' }])
      await expect(handlers.prompt(DESIGN, raw)).resolves.toMatchObject({ status: 'failed' });
    expect(toMain).toEqual([]);
    await expect(handlers.prompt(DESIGN, { text: 'x' })).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/respond|timed out/i),
    });
    killMain();
    await expect(handlers.prompt(DESIGN, { text: 'x' })).resolves.toMatchObject({
      status: 'failed',
    });
  });

  it('passes main-window failures through with a bounded message', async () => {
    const { handlers, toMain } = setup();
    const pending = handlers.prompt(DESIGN, { text: 'x' });
    const requestId = toMain[0].payload.requestId;
    handlers.promptResponse(MAIN, { requestId, status: 'failed', error: 'e'.repeat(5000) });
    const result = await pending;
    expect(result.status).toBe('failed');
    expect(result.error?.length).toBeLessThanOrEqual(1000);
  });
});
