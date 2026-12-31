import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { shell } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { DesignCaptureService } from '../services/design/capture';
import { DesignEngineService } from '../services/design/engine';
import { DesignServiceError } from '../services/design/errors';
import * as roots from '../services/design/roots';
import { DesignScriptService } from '../services/design/scripts';
import { DesignStorage } from '../services/design/storage';
import { DesignWatchService } from '../services/design/watch';

const broker = vi.hoisted(() => ({
  register: vi.fn(),
  respond: vi.fn(() => true),
  releaseOwner: vi.fn(),
}));
vi.mock('../services/design/index', () => ({
  getDesignPaths: vi.fn(),
  getDesignToolBroker: () => broker,
}));
vi.mock('../windows/createAppWindow', () => ({
  getWindowWebContents: vi.fn(),
  sendToWindow: vi.fn(),
}));
vi.mock('../windows/MainWindow', () => ({ getMainWindow: vi.fn() }));
vi.mock('../services/agentHost', () => ({ setDesignCanvasCwds: vi.fn() }));

import { createDesignHandlers } from './design';

const temps: string[] = [];
it('取消月维导入只终止同窗口的请求', async () => {
  const { event, deps } = await fixture();
  const pending = Promise.withResolvers<{ ok: true; name: string; boards: [] }>();
  let running: AbortSignal | undefined;
  const moonvy = vi.fn((_request: unknown, signal: AbortSignal) => {
    running = signal;
    return pending.promise;
  });
  const { moonvy: request } = createDesignHandlers({ ...deps, moonvy });
  const id = '12345678-0123-4567-abcd-012345678901';
  const result = request(event, { op: 'scan', url: `https://moonvy.com/project/${id}/${id}` });
  await request({ ...event, sender: { ...event.sender, id: 9 } }, { op: 'cancel' });
  expect(running?.aborted).toBe(false);
  await request(event, { op: 'cancel' });
  expect(running?.aborted).toBe(true);
  pending.resolve({ ok: true, name: 'ignored', boards: [] });
  expect(await result).toMatchObject({ ok: false, code: 'ABORTED' });
});
it('设计窗口只能通过仍持有的引擎更新其已绑定月维来源', async () => {
  const { event, deps } = await fixture();
  const dir = path.join(temps.at(-1)!, 'Bound.vetd');
  await mkdir(dir);
  const id = '12345678-0123-4567-abcd-012345678901';
  const url = `https://moonvy.com/project/${id}/${id}`;
  const moonvy = vi.fn(async () => ({ ok: true as const, boards: [], name: 'demo' }));
  const { moonvy: request } = createDesignHandlers({
    ...deps,
    moonvy,
    dedicatedProject: () => 'p',
  });
  const input = { op: 'scan', url, engineId: 'owned' };
  const engine = vi
    .spyOn(deps.engine, 'ownedDirectory')
    .mockImplementation((owner, engineId) => (owner === 7 && engineId === 'owned' ? dir : null));
  expect(await request(event, input)).toMatchObject({ ok: false });
  await writeFile(path.join(dir, '.moonvy.json'), JSON.stringify({ version: 1, url }));
  for (const raw of [
    { op: 'scan', url },
    { ...input, engineId: 'other' },
    { ...input, url: url.replaceAll('12345678', '12345679') },
    { ...input, dir },
  ])
    expect(await request(event, raw)).toMatchObject({ ok: false });
  expect(moonvy).not.toHaveBeenCalled();
  expect(await request(event, input)).toMatchObject({ ok: true });
  expect(await request(event, { ...input, op: 'convert', ids: [id] })).toMatchObject({ ok: true });
  expect(await request(event, { op: 'cancel' })).toMatchObject({ ok: true, cancelled: true });
  engine.mockReturnValue(null);
  expect(await request(event, input)).toMatchObject({ ok: false });
  expect(moonvy).toHaveBeenCalledTimes(2);
});
it('通用月维导入只向主窗口开放，限定链接和所选画板，不接受资源地址或本地路径', async () => {
  const { event, deps } = await fixture();
  const moonvy = vi.fn(async () => ({ ok: true as const, boards: [], name: 'demo' }));
  const { moonvy: request } = createDesignHandlers({ ...deps, moonvy });
  const id = '12345678-0123-4567-abcd-012345678901';
  const url = `https://moonvy.com/project/${id}/${id}`;
  for (const raw of [
    { op: 'scan', url: url.replace('moonvy.com', 'moonvy.com.invalid') },
    { op: 'scan', url: url.replace('https:', 'http:') },
    { op: 'scan', url: url.replace('moonvy', 'user@moonvy') },
    { op: 'scan', url, path: '/tmp' },
    { op: 'convert', url, ids: [] },
    { op: 'convert', url, ids: [id, id] },
    { op: 'convert', url, ids: ['/path'] },
    { op: 'convert', url, ids: [id], src: 'https://example.org' },
  ])
    expect(await request(event, raw)).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' });
  const dedicated = createDesignHandlers({ ...deps, moonvy, dedicatedSession: () => 's' });
  expect(await dedicated.moonvy(event, { op: 'scan', url })).toMatchObject({
    ok: false,
    code: 'PERMISSION_DENIED',
  });
  expect(moonvy).not.toHaveBeenCalled();
  expect(await request(event, { op: 'scan', url: `${url}/?view=1#test` })).toMatchObject({
    ok: true,
    name: 'demo',
  });
  expect(moonvy).toHaveBeenCalledWith({ op: 'scan', url }, expect.any(AbortSignal));
});
it('PS 导入只向主窗口开放，严格校验操作参数，不放行任意路径或非法画板 ID', async () => {
  const { event, deps } = await fixture();
  const ps = {
    request: vi.fn(async () => ({
      ok: true as const,
      status: { running: false, port: null, token: null, allowLan: false, urls: [] },
    })),
    releaseOwner: vi.fn(),
  };
  const { ps: request } = createDesignHandlers({ ...deps, ps: ps as never });
  for (const raw of [
    { op: 'start', port: 8080 },
    { op: 'commit', packageId: 'p1', projectName: '../evil', boardIds: ['board-01'] },
    { op: 'commit', packageId: 'p1', projectName: 'ok', boardIds: [] },
    { op: 'commit', packageId: 'p1', projectName: 'ok', boardIds: ['board-01', 'board-01'] },
    { op: 'commit', packageId: 'p1', projectName: 'ok', boardIds: ['../bad'] },
    { op: 'commit', packageId: 'p1', projectName: 'ok', boardIds: ['board-01'], scale: 4 },
    { op: 'preview', packageId: 'p1', boardId: '../etc/passwd' },
  ]) {
    expect(await request(event, raw)).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' });
  }
  const dedicated = createDesignHandlers({ ...deps, ps: ps as never, dedicatedSession: () => 's' });
  expect(await dedicated.ps(event, { op: 'status' })).toMatchObject({
    ok: false,
    code: 'PERMISSION_DENIED',
  });
  expect(ps.request).not.toHaveBeenCalled();
  expect(await request(event, { op: 'status' })).toMatchObject({ ok: true });
  expect(ps.request).toHaveBeenCalledWith(7, { op: 'status' }, null);
});
it.each([
  ['c:\\工作区\\app', 'C:/工作区/app'],
  ['c:\\', 'C:/'],
  ['/private/work', '/private/work'],
])('resolveRoot exposes SDK paths without mutating native authority: %s', async (native, sdk) => {
  const { handlers, event } = await fixture();
  const ref = { kind: 'session' as const, sessionId: 's' };
  const root = { ref, path: native };
  vi.spyOn(roots, 'resolveDesignRoot').mockResolvedValue(root);
  expect(await handlers.resolveRoot(event, ref)).toEqual({ ok: true, root: { ref, path: sdk } });
  expect(root.path).toBe(native);
});
it.each([
  '\\\\server\\share',
  '\\\\?\\C:\\work',
  '\\\\.\\C:\\work',
  '//server/share',
  'C:work',
  'C:\\work\\..\\secret',
  'C:\\work\\.\\app',
  'C:\\work\0app',
])('resolveRoot rejects unsupported native roots: %s', async (path) => {
  const { handlers, event } = await fixture();
  const ref = { kind: 'session' as const, sessionId: 's' };
  vi.spyOn(roots, 'resolveDesignRoot').mockResolvedValue({ ref, path });
  expect(await handlers.resolveRoot(event, ref)).toMatchObject({ ok: false });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await Promise.all(temps.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
it('opens the current route using only the live engine registered to the sender', async () => {
  const { handlers, event, deps } = await fixture();
  const open = vi.spyOn(shell, 'openExternal');
  vi.spyOn(deps.engine, 'registered').mockImplementation((owner, engineId) =>
    owner === 7 && engineId === 'live' ? { port: 5123 } : null
  );
  const route = { op: 'openEngineRoute', engineId: 'live', path: '/settings-ssh?tab=a#top' };
  expect(await handlers.shell(event, route)).toEqual({ ok: true });
  expect(open).toHaveBeenCalledWith('http://127.0.0.1:5123/settings-ssh?tab=a#top');
  for (const request of [
    { ...route, engineId: 'closed' },
    { ...route, path: '//example.com' },
    { ...route, path: '/\t/127.0.0.1:1/other-service' },
    { ...route, path: '/\\example.com' },
    { ...route, path: 'http://127.0.0.1:5124/' },
    { ...route, port: 5124 },
    { op: 'openExternal', url: 'http://127.0.0.1:5123/settings-ssh' },
  ])
    expect(await handlers.shell(event, request)).toMatchObject({ ok: false });
  const other = { ...event, sender: { ...event.sender, id: 8 } };
  expect(await handlers.shell(other, route)).toMatchObject({ ok: false });
  expect(open).toHaveBeenCalledTimes(1);
  expect(await handlers.shell(event, { op: 'openExternal', url: 'https://example.com/' })).toEqual({
    ok: true,
  });
  expect(open).toHaveBeenLastCalledWith('https://example.com/');
});
async function fixture(trusted = true, dedicated: Record<number, string> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'design-ipc-'));
  temps.push(dir);
  const send = vi.fn();
  const engine = new DesignEngineService(send);
  const capture = new DesignCaptureService(() => null);
  const scripts = new DesignScriptService();
  const watch = new DesignWatchService(send);
  const storage = new DesignStorage(dir);
  const deps = {
    trusted: () => trusted,
    owner: () => null,
    engine,
    capture,
    scripts,
    watch,
    storage,
    projectRoot: vi.fn((sessionId: string): string | null | Promise<string | null> =>
      sessionId === 'ssh' ? null : `/projects/${sessionId}`
    ),
    canvasCwds: vi.fn(),
    dedicatedSession: (senderId: number): string | null => dedicated[senderId] ?? null,
  };
  const handlers = createDesignHandlers(deps);
  const once = vi.fn();
  const frame = { url: 'file:///trusted/index.html' };
  const event = {
    sender: { id: 7, isDestroyed: () => false, mainFrame: frame, once },
    senderFrame: frame,
  };
  return { handlers, event, deps, once };
}
it('每个 handler 首先拒绝不可信 sender，包括工具回复和 runtime 注册', async () => {
  const { handlers, event, once } = await fixture(false);
  for (const handler of Object.values(handlers))
    expect(await handler(event, {})).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(once).not.toHaveBeenCalled();
  expect(broker.respond).not.toHaveBeenCalled();
  expect(broker.register).not.toHaveBeenCalled();
});
it('可信 sender 的坏参数返回结构化错误而不是抛出', async () => {
  const { handlers, event } = await fixture();
  for (const [key, handler] of Object.entries(handlers)) {
    if (key !== 'toolResponse')
      expect(await handler(event, null)).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' });
  }
});
it('内部服务抛错被包装，窗口销毁级联释放 broker/engine/watch/capture/scripts', async () => {
  const { handlers, event, deps, once } = await fixture();
  vi.spyOn(deps.engine, 'request').mockRejectedValue(
    new DesignServiceError('ENGINE_UNAVAILABLE', 'missing template')
  );
  expect(await handlers.engine(event, { op: 'diagnostics' })).toEqual({
    ok: false,
    code: 'ENGINE_UNAVAILABLE',
    error: 'missing template',
  });
  const releases = [deps.engine, deps.capture, deps.scripts, deps.watch].map((service) =>
    vi.spyOn(service, 'releaseOwner')
  );
  expect(await handlers.registerRuntime(event, { viewingSessionId: 's' })).toEqual({ ok: true });
  expect(broker.register).toHaveBeenCalledWith(7, { viewingSessionId: 's' }, false);
  expect(once).toHaveBeenCalledOnce();
  once.mock.calls[0]?.[1]();
  for (const release of releases) expect(release).toHaveBeenCalledWith(7);
  expect(broker.releaseOwner).toHaveBeenCalledWith(7);
});
it('画布按 sender 替换、跨窗口按 cwd 去重，关闭与销毁清理；SSH/坏入参不开放 gate', async () => {
  const { handlers, event, deps, once } = await fixture();
  const second = { ...event, sender: { ...event.sender, id: 8, once: vi.fn() } };
  expect(await handlers.canvasPresence(event, { sessionId: 'a', open: true })).toEqual({
    ok: true,
  });
  expect(deps.projectRoot).toHaveBeenCalledWith('a');
  expect(deps.canvasCwds).toHaveBeenLastCalledWith(['/projects/a']);
  await handlers.canvasPresence(second, { sessionId: 'a', open: true });
  expect(deps.canvasCwds).toHaveBeenCalledTimes(1);
  await handlers.canvasPresence(event, { sessionId: 'b', open: true });
  expect(deps.canvasCwds).toHaveBeenLastCalledWith(['/projects/a', '/projects/b']);
  await handlers.canvasPresence(event, { sessionId: 'ssh', open: true });
  expect(deps.canvasCwds).toHaveBeenLastCalledWith(['/projects/a']);
  for (const raw of [
    { sessionId: 'a', open: 'yes' },
    { sessionId: 'a', open: true, cwd: '/evil' },
    { open: true },
    { sessionId: '', open: true },
  ])
    expect(await handlers.canvasPresence(event, raw)).toMatchObject({ ok: false });
  second.sender.once.mock.calls[0]?.[1]();
  expect(deps.canvasCwds).toHaveBeenLastCalledWith([]);
  await handlers.canvasPresence(event, { sessionId: 'a', open: true });
  await handlers.canvasPresence(event, { sessionId: null, open: false });
  expect(deps.canvasCwds).toHaveBeenLastCalledWith([]);
  once.mock.calls[0]?.[1]();
});
it('异步 cwd 解析不能覆盖新上报或复活已销毁窗口', async () => {
  const { handlers, event, deps, once } = await fixture();
  const pending = Promise.withResolvers<string | null>();
  // The production authority is lazily imported and may yield after a newer report.
  vi.mocked(deps.projectRoot).mockImplementationOnce(() => pending.promise);
  const old = handlers.canvasPresence(event, { sessionId: 'a', open: true });
  await handlers.canvasPresence(event, { sessionId: 'b', open: true });
  pending.resolve('/projects/a');
  await old;
  expect(deps.canvasCwds).toHaveBeenLastCalledWith(['/projects/b']);
  once.mock.calls[0]?.[1]();
  expect(deps.canvasCwds).toHaveBeenLastCalledWith([]);
});
it('独立设计窗口按 Main 绑定的会话登记运行时，忽略 Renderer 上报的会话', async () => {
  const { handlers, event } = await fixture(true, { 7: 'bound' });
  expect(await handlers.registerRuntime(event, { viewingSessionId: 'other' })).toEqual({
    ok: true,
  });
  expect(broker.register).toHaveBeenCalledWith(7, { viewingSessionId: 'bound' }, true);
  expect(await handlers.registerRuntime(event, { viewingSessionId: null })).toEqual({ ok: true });
  expect(broker.register).toHaveBeenLastCalledWith(7, { viewingSessionId: 'bound' }, true);
});
it('项目独立窗口不允许冒领会话、跨项目访问或注册成共享运行时', async () => {
  const { event, deps } = await fixture();
  const handlers = createDesignHandlers({ ...deps, dedicatedProject: () => 'p' });
  const resolve = vi
    .spyOn(roots, 'resolveDesignRoot')
    .mockImplementation(async (ref) => ({ ref, path: '/p' }));
  await handlers.registerRuntime(event, { viewingSessionId: 'unrelated' });
  expect(broker.register).toHaveBeenLastCalledWith(7, { viewingSessionId: null }, true);
  expect(await handlers.resolveRoot(event, { kind: 'project', projectId: 'p' })).toMatchObject({
    ok: true,
  });
  expect(await handlers.resolveRoot(event, { kind: 'project', projectId: 'other' })).toMatchObject({
    ok: false,
    code: 'PERMISSION_DENIED',
  });
  expect(
    await handlers.resolveRoot(event, { kind: 'session', sessionId: 'unrelated' })
  ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(
    await handlers.canvasPresence(event, { sessionId: 'unrelated', open: true })
  ).toMatchObject({ ok: false });
  expect(
    await handlers.moonvy(event, { op: 'scan', url: 'https://moonvy.com/project/abc' })
  ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(resolve).toHaveBeenCalledOnce();
});
it('主窗口登记仍是普通运行时', async () => {
  const { handlers, event } = await fixture();
  await handlers.registerRuntime(event, { viewingSessionId: 's' });
  expect(broker.register).toHaveBeenCalledWith(7, { viewingSessionId: 's' }, false);
});
it('独立设计窗口只能上报自己绑定会话的画布', async () => {
  const { handlers, event, deps } = await fixture(true, { 7: 'bound' });
  expect(await handlers.canvasPresence(event, { sessionId: 'other', open: true })).toMatchObject({
    ok: false,
    code: 'INVALID_ARGUMENT',
  });
  expect(deps.canvasCwds).not.toHaveBeenCalled();
  expect(await handlers.canvasPresence(event, { sessionId: 'bound', open: true })).toEqual({
    ok: true,
  });
  expect(deps.canvasCwds).toHaveBeenLastCalledWith(['/projects/bound']);
  expect(await handlers.canvasPresence(event, { sessionId: null, open: false })).toEqual({
    ok: true,
  });
  expect(deps.canvasCwds).toHaveBeenLastCalledWith([]);
});
it('独立设计窗口只能访问自己绑定会话的根，画廊项目服务不开放', async () => {
  const { handlers, event } = await fixture(true, { 7: 'bound' });
  const resolve = vi
    .spyOn(roots, 'resolveDesignRoot')
    .mockImplementation(async (ref) => ({ ref, path: '/projects/x' }));
  const other = [
    { kind: 'session', sessionId: 'other' },
    { kind: 'project', projectId: 'p' },
  ];
  for (const root of other) {
    expect(await handlers.resolveRoot(event, root)).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await handlers.fs(event, { op: 'readFile', root, rel: 'a.txt' })).toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(await handlers.watch(event, { root, rel: 'a.vetd' })).toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(await handlers.engine(event, { op: 'start', root, designRel: 'a.vetd' })).toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(
      await handlers.shell(event, { op: 'showItemInFolder', root, rel: 'a.vetd' })
    ).toMatchObject({ code: 'PERMISSION_DENIED' });
  }
  expect(resolve).not.toHaveBeenCalled();
  expect(await handlers.projects(event, { op: 'list' })).toMatchObject({
    code: 'PERMISSION_DENIED',
  });
  const own = { kind: 'session', sessionId: 'bound' };
  expect(await handlers.resolveRoot(event, own)).toMatchObject({ ok: true });
  expect(resolve).toHaveBeenCalledWith(own);
});

it('同步沿用窗口身份和会话权限，转发决议并在关闭时取消', async () => {
  const { event, deps, once } = await fixture(true, { 7: 's' });
  const gitSync = {
    request: vi.fn(async () => ({ ok: true as const, updated: [] })),
    releaseOwner: vi.fn(),
  };
  const { gitSync: request } = createDesignHandlers({ ...deps, gitSync });
  const raw = {
    op: 'applyPull',
    root: { kind: 'session', sessionId: 's' },
    designRel: 'designs/商城.vetd',
    previewId: 'a'.repeat(64),
    resolutions: { 'frames/home.tsx': 'remote' },
  };
  for (const invalid of [
    { ...raw, path: '/tmp' },
    { ...raw, resolutions: { '../home.tsx': 'local' } },
    { ...raw, root: { kind: 'session', sessionId: 'other' } },
    { op: 'pullProject', root: raw.root },
  ])
    expect(await request(event, invalid)).toMatchObject({ ok: false });
  expect(gitSync.request).not.toHaveBeenCalled();
  expect(await request(event, raw)).toEqual({ ok: true, updated: [] });
  expect(gitSync.request).toHaveBeenCalledWith(7, raw);
  once.mock.calls[0][1]();
  expect(gitSync.releaseOwner).toHaveBeenCalledWith(7);
});

it('只有主窗口能按链接导入项目和取消，窗口释放时回收自己的克隆', async () => {
  const { deps, event, once } = await fixture();
  const projects = { request: vi.fn(async () => ({ ok: true as const })), releaseOwner: vi.fn() };
  const { projects: request } = createDesignHandlers({ ...deps, projects });
  const dedicated = createDesignHandlers({ ...deps, projects, dedicatedSession: () => 's' });
  const input = { op: 'importGit', url: 'git@design.test:team/studio.git' };
  expect(await request(event, { ...input, cwd: '/tmp' })).toMatchObject({
    ok: false,
    code: 'INVALID_ARGUMENT',
  });
  for (const raw of [input, { op: 'cancelGitImport' }]) {
    expect(await dedicated.projects(event, raw)).toMatchObject({
      ok: false,
      code: 'PERMISSION_DENIED',
    });
  }
  expect(projects.request).not.toHaveBeenCalled();
  expect(await request(event, input)).toEqual({ ok: true });
  expect(projects.request).toHaveBeenCalledWith(input, 7);
  await request(event, { op: 'cancelGitImport' });
  expect(projects.request).toHaveBeenCalledWith({ op: 'cancelGitImport' }, 7);
  once.mock.calls[0][1]();
  expect(projects.releaseOwner).toHaveBeenCalledWith(7);
});
