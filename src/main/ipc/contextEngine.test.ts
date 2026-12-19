import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPC_CHANNELS } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: { sender: { id: number } }, input?: unknown) => Promise<unknown>
  >(),
  authorized: true,
  registry: null as null | { conversation: (id: string) => unknown },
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
vi.mock('./agent', () => ({ getSourceAuthorityRegistry: () => mocks.registry }));

import { registerContextEngineHandlers } from './contextEngine';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  mocks.handlers.clear();
  mocks.authorized = true;
  mocks.registry = null;
  registerContextEngineHandlers();
});

describe('contextEngine IPC', () => {
  it('rejects unauthorized senders and invalid conversationId', async () => {
    const handler = mocks.handlers.get(IPC_CHANNELS.CONTEXT_PROJECTION)!;
    mocks.authorized = false;
    expect(await handler({ sender: { id: 1 } }, { conversationId: 'c1' })).toEqual({
      ok: false,
      error: 'forbidden',
    });
    mocks.authorized = true;
    expect(await handler({ sender: { id: 1 } }, { conversationId: '' })).toEqual({
      ok: false,
      error: 'invalid conversationId',
    });
    expect(await handler({ sender: { id: 1 } }, 'bad')).toEqual({
      ok: false,
      error: 'invalid conversationId',
    });
  });

  it('folds authoritative JSONL into projection view without accepting disk paths', async () => {
    const root = mkdtempSync(join(tmpdir(), 'enso-ctx-ipc-'));
    tempDirs.push(root);
    mkdirSync(root, { recursive: true });
    const sessionFile = join(root, 's.jsonl');
    const lines = [
      {
        type: 'session',
        id: randomUUID(),
        version: 3,
        timestamp: new Date().toISOString(),
        cwd: root,
      },
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: 'Hello context', timestamp: 10 },
      },
      {
        type: 'custom',
        id: 'w1',
        parentId: 'u1',
        timestamp: new Date().toISOString(),
        customType: 'enso.working-state',
        data: { version: 1, revision: 1, goal: 'Ship Phase 6', notes: 'Notes', todos: [] },
      },
    ];
    writeFileSync(sessionFile, lines.map((line) => JSON.stringify(line)).join('\n'));
    mocks.registry = {
      conversation: (id: string) =>
        id === 'c-1' ? { conversationId: 'c-1', sessionFile } : undefined,
    };

    const handler = mocks.handlers.get(IPC_CHANNELS.CONTEXT_PROJECTION)!;
    const res = (await handler({ sender: { id: 1 } }, { conversationId: 'c-1' })) as {
      ok: boolean;
      projection: {
        rawCount: number;
        rawTokens: number;
        projectedTokens: number;
        pieces: Array<{ startRef: string; endRef: string; messageCount: number }>;
        blockStats: unknown[];
        workingState: { goal: string };
        messages: Array<{ ref: string; preview: string; rawTokens: number }>;
      };
    };
    expect(res.ok).toBe(true);
    expect(res.projection.rawCount).toBe(1);
    expect(res.projection.rawTokens).toBeGreaterThan(0);
    expect(res.projection.projectedTokens).toBe(res.projection.rawTokens);
    expect(res.projection.pieces).toHaveLength(1);
    expect(res.projection.pieces[0]).toMatchObject({
      startRef: 'm00001',
      endRef: 'm00001',
      messageCount: 1,
    });
    expect(res.projection.blockStats).toEqual([]);
    expect(res.projection.workingState.goal).toBe('Ship Phase 6');
    expect(res.projection.messages[0]).toMatchObject({ ref: 'm00001', preview: 'Hello context' });
    expect(res.projection.messages[0].rawTokens).toBeGreaterThan(0);
  });

  it('returns an empty projection instead of an error for an unstarted conversation without a session file', async () => {
    mocks.registry = {
      conversation: (id: string) =>
        id === 'c-new' ? { conversationId: 'c-new', sessionFile: undefined } : undefined,
    };
    const handler = mocks.handlers.get(IPC_CHANNELS.CONTEXT_PROJECTION)!;
    const res = (await handler({ sender: { id: 1 } }, { conversationId: 'c-new' })) as {
      ok: boolean;
      projection: { rawCount: number; pieces: unknown[]; blocks: unknown[] };
    };
    expect(res.ok).toBe(true);
    expect(res.projection.rawCount).toBe(0);
    expect(res.projection.pieces).toEqual([]);
    expect(res.projection.blocks).toEqual([]);
  });
});
