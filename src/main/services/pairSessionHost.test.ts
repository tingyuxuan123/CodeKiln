import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  row: { projectId: 'p', queuedMessages: [] },
  persist: vi.fn(),
}));
vi.mock('../ipc/settings', () => ({
  readPersistedConversation: () => mocks.row,
  patchConversationsState: mocks.persist,
}));

import {
  applyPairQueueActionHeadless,
  applyPairSessionConfigHeadless,
  configurePairSessionHost,
  setPairHeadless,
} from './pairSessionHost';
import { updateRemoteCatalog } from './remoteHost/catalog';

describe('headless mutation admission', () => {
  const setModel = vi.fn();
  const prompt = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    updateRemoteCatalog({
      catalog: [{ id: 's', title: '', projectId: 'p', projectName: 'P', status: 'idle' }],
      projects: [],
      providers: [],
      projectPaths: [],
      theme: 'system',
    });
    configurePairSessionHost({
      isAlive: () => true,
      requestSnapshot: vi.fn(),
      spawn: vi.fn(),
      prompt,
      steer: vi.fn(),
      abort: vi.fn(),
      setModel,
      setReasoning: vi.fn(),
      setThinking: vi.fn(),
      compact: vi.fn(),
      rewind: vi.fn(),
      retry: vi.fn(),
      stopTask: vi.fn(),
      stopSubagent: vi.fn(),
      createAuthority: vi.fn(),
      worktreePath: () => undefined,
      worktreeMissing: () => false,
      projectPath: () => undefined,
      loadLocalSkills: () => false,
    });
    setPairHeadless(true);
  });
  it('awaits model admission before persisting the configuration', async () => {
    let admit: (() => void) | undefined;
    setModel.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          admit = resolve;
        })
    );
    const pending = applyPairSessionConfigHeadless({
      type: 'set-model',
      sessionId: 's',
      providerId: 'v',
      modelId: 'm',
    });
    expect(mocks.persist).not.toHaveBeenCalled();
    admit?.();
    await pending;
    expect(mocks.persist).toHaveBeenCalledOnce();
  });
  it('never publishes optimistic queue state when the worker rejects delivery', async () => {
    prompt.mockRejectedValueOnce(new Error('stale worker'));
    await expect(
      applyPairQueueActionHeadless({ type: 'enqueue', sessionId: 's', text: 'hello' })
    ).rejects.toThrow();
    expect(mocks.persist).not.toHaveBeenCalled();
  });
  it('serializes concurrent queue mutations while worker admission is pending', async () => {
    let admit: (() => void) | undefined;
    prompt.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          admit = resolve;
        })
    );
    const first = applyPairQueueActionHeadless({ type: 'enqueue', sessionId: 's', text: 'first' });
    const second = applyPairQueueActionHeadless({
      type: 'enqueue',
      sessionId: 's',
      text: 'second',
    });
    expect(prompt).toHaveBeenCalledOnce();
    admit?.();
    await Promise.all([first, second]);
    expect(prompt).toHaveBeenCalledOnce();
  });
});
