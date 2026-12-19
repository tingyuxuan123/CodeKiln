import { IPC_CHANNELS } from '@shared/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: { sender: { id: number } }, input?: unknown) => Promise<unknown>
  >(),
  authorized: true,
  runner: {
    status: vi.fn(async (projectId: string) => ({ projectId, config: { strategy: 'off' } })),
    branches: vi.fn(async () => ({ candidates: ['refs/heads/main'], reliable: true })),
    configure: vi.fn(async (_projectId: string, config: unknown) => config),
    runNow: vi.fn(async () => ({ state: 'started', runId: 'run-1' })),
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
vi.mock('../windows/createAppWindow', () => ({ sendToAllWindows: vi.fn() }));
vi.mock('../services/agentHost', () => ({
  getDreamRunner: async () => mocks.runner,
  setDreamChangedListener: vi.fn(),
}));

import { registerDreamingHandlers } from './dreaming';

beforeEach(() => {
  mocks.handlers.clear();
  mocks.authorized = true;
  registerDreamingHandlers();
});

describe('dreaming IPC', () => {
  it('enforces local window authorization and strict config validation', async () => {
    mocks.authorized = false;
    expect(
      await mocks.handlers.get(IPC_CHANNELS.DREAM_RUN)!({ sender: { id: 2 } }, { projectId: 'p1' })
    ).toEqual({ ok: false, error: 'forbidden' });

    mocks.authorized = true;
    const configure = mocks.handlers.get(IPC_CHANNELS.DREAM_CONFIGURE)!;
    const bad = await configure(
      { sender: { id: 1 } },
      { projectId: 'p1', strategy: 'notes_and_branch', branch: 'HEAD' }
    );
    expect(bad).toMatchObject({ ok: false });

    const ok = await configure(
      { sender: { id: 1 } },
      { projectId: 'p1', strategy: 'notes_and_branch', branch: 'refs/heads/main' }
    );
    expect(ok).toEqual({
      ok: true,
      config: { strategy: 'notes_and_branch', branch: 'refs/heads/main' },
    });

    const run = await mocks.handlers.get(IPC_CHANNELS.DREAM_RUN)!(
      { sender: { id: 1 } },
      { projectId: 'p1' }
    );
    expect(run).toEqual({ ok: true, state: 'started', runId: 'run-1' });
  });
});
