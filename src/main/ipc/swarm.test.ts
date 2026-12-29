import { IPC_CHANNELS } from '@shared/types/ipc';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>(),
  sendToAllWindows: vi.fn(),
  isMain: vi.fn((id: number) => id === 1),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(
      (channel: string, fn: (event: { sender: { id: number } }, ...args: unknown[]) => unknown) => {
        mocks.handlers.set(channel, fn);
      }
    ),
  },
}));

vi.mock('../windows/createAppWindow', () => ({
  sendToAllWindows: mocks.sendToAllWindows,
}));

vi.mock('../windows/MainWindow', () => ({
  isMainWebContents: mocks.isMain,
}));

import type { SwarmService } from '../services/swarmService';
import { bindSwarmService, broadcastSwarmEvent, registerSwarmHandlers } from './swarm';

function createMockService() {
  return {
    getView: vi.fn().mockResolvedValue({ ok: true, view: null }),
    readPosts: vi.fn().mockResolvedValue({ ok: true, posts: [], hasMore: false }),
    readEarlier: vi.fn().mockResolvedValue({ ok: true, view: null, posts: [] }),
    pause: vi.fn().mockResolvedValue({ ok: true }),
    resume: vi.fn().mockResolvedValue({ ok: true }),
    endByUser: vi.fn().mockResolvedValue({ ok: true }),
    directMessage: vi.fn().mockResolvedValue({ ok: true }),
    undoLanding: vi.fn().mockResolvedValue({ ok: true }),
    restoreDiscard: vi.fn().mockResolvedValue({ ok: true }),
    readLandingFileDiff: vi.fn().mockResolvedValue({
      ok: true,
      diff: { before: 'a', after: 'b', binary: false },
    }),
  } as unknown as SwarmService;
}

describe('swarm IPC handlers', () => {
  let service: SwarmService;

  beforeEach(() => {
    mocks.handlers.clear();
    mocks.sendToAllWindows.mockReset();
    mocks.isMain.mockImplementation((id: number) => id === 1);
    service = createMockService();
    bindSwarmService(service);
    registerSwarmHandlers();
  });

  const mainEvent = { sender: { id: 1 } };
  const foreignEvent = { sender: { id: 99 } };

  it('rejects non-MainWindow callers across all handlers', async () => {
    for (const channel of [
      IPC_CHANNELS.SWARM_GET_VIEW,
      IPC_CHANNELS.SWARM_READ_POSTS,
      IPC_CHANNELS.SWARM_READ_EARLIER,
      IPC_CHANNELS.SWARM_PAUSE,
      IPC_CHANNELS.SWARM_RESUME,
      IPC_CHANNELS.SWARM_END,
      IPC_CHANNELS.SWARM_DIRECT_MESSAGE,
      IPC_CHANNELS.SWARM_LAND_UNDO,
      IPC_CHANNELS.SWARM_DISCARD_RESTORE,
      IPC_CHANNELS.SWARM_LANDING_DIFF,
    ]) {
      const handler = mocks.handlers.get(channel);
      expect(handler).toBeTypeOf('function');
      const result = (await handler!(foreignEvent, { conversationId: 'conv-1' })) as {
        ok: boolean;
      };
      expect(result.ok).toBe(false);
    }
    expect(service.getView).not.toHaveBeenCalled();
  });

  it('validates conversationId and rejects traversal or child ids', async () => {
    const getView = mocks.handlers.get(IPC_CHANNELS.SWARM_GET_VIEW)!;
    for (const bad of ['', '../etc', 'conv-1::cw-1', 'a/b', 123, null]) {
      const result = (await getView(mainEvent, bad)) as { ok: boolean };
      expect(result.ok).toBe(false);
    }
    expect(service.getView).not.toHaveBeenCalled();

    const ok = (await getView(mainEvent, 'conv-1')) as { ok: boolean };
    expect(ok.ok).toBe(true);
    expect(service.getView).toHaveBeenCalledWith('conv-1');
  });

  it('requires a specific swarm for direct messages', async () => {
    const handle = mocks.handlers.get(IPC_CHANNELS.SWARM_DIRECT_MESSAGE)!;
    const input = { conversationId: 'conv', worker: 'alice', text: 'hello' };
    for (const swarmId of [undefined, '', 123])
      expect(await handle(mainEvent, { ...input, swarmId })).toMatchObject({ ok: false });
    expect(service.directMessage).not.toHaveBeenCalled();
    await handle(mainEvent, { ...input, swarmId: 'active' });
    expect(service.directMessage).toHaveBeenCalledWith('conv', 'alice', 'hello', 'active');
  });

  it('validates SWARM_LANDING_DIFF and rejects path traversal relPath', async () => {
    const diffHandler = mocks.handlers.get(IPC_CHANNELS.SWARM_LANDING_DIFF)!;
    for (const badPath of ['', '/etc/passwd', '../secret.txt', 'a/../../b', 'a\0b']) {
      const result = (await diffHandler(mainEvent, {
        conversationId: 'conv-1',
        landingId: 'land-1',
        relPath: badPath,
      })) as { ok: boolean };
      expect(result.ok).toBe(false);
    }
    expect(service.readLandingFileDiff).not.toHaveBeenCalled();

    const good = (await diffHandler(mainEvent, {
      conversationId: 'conv-1',
      landingId: 'land-1',
      relPath: 'src/index.ts',
    })) as { ok: boolean };
    expect(good.ok).toBe(true);
    expect(service.readLandingFileDiff).toHaveBeenCalledWith('conv-1', 'land-1', 'src/index.ts');
  });

  it('narrows optional parameters for resume, end, undo, and readPosts', async () => {
    await mocks.handlers.get(IPC_CHANNELS.SWARM_RESUME)!(mainEvent, {
      conversationId: 'conv-1',
      mode: 'redirect',
    });
    expect(service.resume).toHaveBeenCalledWith('conv-1', 'redirect');

    await mocks.handlers.get(IPC_CHANNELS.SWARM_END)!(mainEvent, {
      conversationId: 'conv-1',
      decision: { action: 'resolve-one', worker: 'alice', choice: 'land' },
    });
    expect(service.endByUser).toHaveBeenCalledWith('conv-1', {
      action: 'resolve-one',
      worker: 'alice',
      choice: 'land',
    });

    await mocks.handlers.get(IPC_CHANNELS.SWARM_LAND_UNDO)!(mainEvent, {
      conversationId: 'conv-1',
      landingId: 'land-1',
      force: true,
    });
    expect(service.undoLanding).toHaveBeenCalledWith('conv-1', 'land-1', true);

    await mocks.handlers.get(IPC_CHANNELS.SWARM_READ_POSTS)!(mainEvent, {
      conversationId: 'conv-1',
      beforeSeq: 25,
      limit: 20,
    });
    expect(service.readPosts).toHaveBeenCalledWith('conv-1', { beforeSeq: 25, limit: 20 });
  });

  it('accepts only conflict indices bound to a single landing decision, not disk paths', async () => {
    const handle = mocks.handlers.get(IPC_CHANNELS.SWARM_END)!;
    const decision = { action: 'resolve-one', worker: 'coder', choice: 'land' };
    const keep = { swarmId: 'swarm-1', seq: 7, indices: [0, 2] };
    for (const bad of [
      null,
      { ...keep, indices: ['/file'] },
      { ...keep, seq: 0 },
      { ...keep, indices: [0, -1] },
      { ...keep, indices: [1, 1] },
    ]) {
      expect(
        await handle(mainEvent, { conversationId: 'conv', decision: { ...decision, keep: bad } })
      ).toMatchObject({ ok: false });
    }
    expect(service.endByUser).not.toHaveBeenCalled();
    await handle(mainEvent, { conversationId: 'conv', decision: { ...decision, keep } });
    expect(service.endByUser).toHaveBeenCalledWith('conv', { ...decision, keep });
  });

  it('broadcasts SwarmRendererEvent through sendToAllWindows', () => {
    broadcastSwarmEvent({
      type: 'swarm-view',
      conversationId: 'conv-1',
      seq: 1,
      view: null,
    });
    expect(mocks.sendToAllWindows).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_EVENT, {
      type: 'swarm-view',
      conversationId: 'conv-1',
      seq: 1,
      view: null,
    });
  });
});
