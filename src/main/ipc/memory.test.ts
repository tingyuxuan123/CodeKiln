import { IPC_CHANNELS } from '@shared/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: { sender: { id: number } }, input?: unknown) => Promise<unknown>
  >(),
  authorized: true,
  broadcast: vi.fn(),
  host: {
    project: vi.fn(() => ({ projectKey: 'a'.repeat(64) })),
    memory: {
      createManual: vi.fn(async () => ({ ref: 'global:u0001', state: 'created' })),
      list: vi.fn(async () => []),
      preciseRead: vi.fn(async () => ({ ref: 'global:u0001' })),
      readWikiVersion: vi.fn(async () => undefined),
      readWikiMeta: vi.fn(async () => undefined),
      readWikiPage: vi.fn(async () => ({ ref: 'global:wiki/index', slug: 'index' })),
      revoke: vi.fn(async () => ({ ref: 'global:u0001', state: 'invalidated' })),
      decide: vi.fn(async () => ({
        accepted: true,
        proposal_ref: `project:${'a'.repeat(64)}:q0001`,
        lesson_ref: `project:${'a'.repeat(64)}:e0001`,
      })),
    },
  },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: { sender: { id: number } }, input?: unknown) => Promise<unknown>
    ) => mocks.handlers.set(channel, handler),
  },
}));
vi.mock('../windows/MainWindow', () => ({ isMainWebContents: () => mocks.authorized }));
vi.mock('../windows/SettingsWindow', () => ({ isSettingsWebContents: () => false }));
vi.mock('../windows/createAppWindow', () => ({ sendToAllWindows: mocks.broadcast }));
vi.mock('../services/agentHost', () => ({
  getMemoryHost: async () => mocks.host,
  setMemoryChangedListener: vi.fn(),
}));

import { registerMemoryHandlers } from './memory';

beforeEach(() => {
  mocks.handlers.clear();
  mocks.authorized = true;
  mocks.broadcast.mockClear();
  mocks.host.memory.createManual.mockClear();
  registerMemoryHandlers();
});

describe('memory IPC', () => {
  const event = { sender: { id: 1 } };
  const rule = { scope: 'global', kind: 'user_rule', title: 'Title', body: 'Body' };

  it('blocks unauthorized or malformed creation without side effects', async () => {
    const create = mocks.handlers.get(IPC_CHANNELS.MEMORY_CREATE)!;
    mocks.authorized = false;
    expect(await create(event, rule)).toEqual({ ok: false, error: 'forbidden' });
    mocks.authorized = true;
    for (const input of [
      null,
      [],
      {},
      { ...rule, kind: 'proposal' },
      { ...rule, scope: 'project' },
      { ...rule, projectId: 'p' },
      { ...rule, projectKey: 'x' },
      { ...rule, path: '/tmp' },
      { ...rule, kind: 'note' },
      { ...rule, title: 1 },
      { ...rule, body: false },
      { ...rule, audience: 'admin' },
      { ...rule, applies: [] },
      { ...rule, scope: 'project', projectId: 'p', kind: 'note', audience: 'main' },
    ]) {
      expect(await create(event, input)).toMatchObject({ ok: false });
    }
    expect(mocks.host.memory.createManual).not.toHaveBeenCalled();
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it('resolves project IDs in Main and broadcasts only successful manual writes', async () => {
    const create = mocks.handlers.get(IPC_CHANNELS.MEMORY_CREATE)!;
    const projectKey = 'a'.repeat(64);
    const note = { scope: 'project', kind: 'note', title: 'Title', body: 'Body' };
    const ref = `project:${projectKey}:n0001`;
    mocks.host.memory.createManual.mockResolvedValueOnce({ ref, state: 'created' });
    expect(await create(event, { ...note, projectId: 'p1' })).toEqual({
      ok: true,
      ref,
      state: 'created',
    });
    expect(mocks.host.project).toHaveBeenCalledWith('p1');
    expect(mocks.host.memory.createManual).toHaveBeenCalledWith({ ...note, projectKey });
    expect(mocks.broadcast).toHaveBeenCalledWith(IPC_CHANNELS.MEMORY_CHANGED, { projectKey });
    const globalRule = { ...rule, audience: 'worker', applies: 'CI' };
    expect(await create(event, globalRule)).toMatchObject({ ok: true, ref: 'global:u0001' });
    expect(mocks.host.memory.createManual).toHaveBeenCalledWith(globalRule);
    expect(mocks.broadcast).toHaveBeenCalledWith(IPC_CHANNELS.MEMORY_CHANGED, {
      projectKey: 'global',
    });
    mocks.host.memory.createManual.mockRejectedValueOnce(new Error('denied'));
    expect(await create(event, rule)).toEqual({ ok: false, error: 'denied' });
    expect(mocks.broadcast).toHaveBeenCalledTimes(2);
  });

  it('blocks unauthorized revoke and decide requests', async () => {
    mocks.authorized = false;
    expect(
      await mocks.handlers.get(IPC_CHANNELS.MEMORY_REVOKE)!(
        { sender: { id: 9 } },
        { scope: 'global', id: 'u0001' }
      )
    ).toEqual({ ok: false, error: 'forbidden' });
    expect(
      await mocks.handlers.get(IPC_CHANNELS.MEMORY_DECIDE)!(
        { sender: { id: 9 } },
        { scope: 'project', projectId: 'p1', id: 'q0001', accept: true }
      )
    ).toEqual({ ok: false, error: 'forbidden' });
  });

  it('validates arguments, calls revoke/decide, and broadcasts MEMORY_CHANGED', async () => {
    const revoke = mocks.handlers.get(IPC_CHANNELS.MEMORY_REVOKE)!;
    expect(await revoke({ sender: { id: 1 } }, { scope: 'bad', id: 'u0001' })).toEqual({
      ok: false,
      error: 'invalid arguments',
    });
    expect(await revoke({ sender: { id: 1 } }, { scope: 'global', id: 'u0001' })).toEqual({
      ok: true,
      ref: 'global:u0001',
      state: 'invalidated',
    });
    expect(mocks.broadcast).toHaveBeenCalledWith(IPC_CHANNELS.MEMORY_CHANGED, {
      projectKey: 'global',
    });

    const decide = mocks.handlers.get(IPC_CHANNELS.MEMORY_DECIDE)!;
    expect(
      await decide(
        { sender: { id: 1 } },
        { scope: 'project', projectId: 'p1', id: 'q0001', accept: true }
      )
    ).toEqual({
      ok: true,
      ref: `project:${'a'.repeat(64)}:q0001`,
      state: 'accepted',
      lessonRef: `project:${'a'.repeat(64)}:e0001`,
    });
  });
});
