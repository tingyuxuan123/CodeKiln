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
  registerMemoryHandlers();
});

describe('memory IPC', () => {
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
