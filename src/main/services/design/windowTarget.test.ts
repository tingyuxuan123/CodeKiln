import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isDesignWindowTarget } from './windowTarget';

const { root, enabled } = vi.hoisted(() => ({ root: vi.fn(), enabled: vi.fn() }));
vi.mock('../agentHost', () => ({ readSettingsState: () => ({ designEnabled: enabled() }) }));
vi.mock('./roots', () => ({ resolveDesignRoot: root }));
vi.mock('../../ipc/agent', () => ({
  getSourceAuthorityRegistry: () => ({
    project: (id: string) => ({
      kind: id === 'p' ? 'local' : id,
      state: id === 'archived' ? 'archived' : 'active',
    }),
    conversation: (id: string) => ({
      projectId: id === 'other' ? 'other' : 'p',
      kind: id === 'child' ? 'child' : 'root',
    }),
  }),
  designWindowSessionId: (id: string) => (id === 'ended' ? null : id),
}));
beforeEach(() => {
  root.mockImplementation(async ({ sessionId }) => ({
    path: sessionId === 'wt' ? '/other' : '/p',
  }));
  enabled.mockReturnValue(true);
});
afterEach(() => vi.resetAllMocks());
it('refuses nonlocal projects, disabled design, different projects, worktrees and child/ended chat', async () => {
  for (const id of ['ssh', 'scratch', 'archived'])
    expect(await isDesignWindowTarget(id)).toBe(false);
  expect(await isDesignWindowTarget('p')).toBe(true);
  expect(await isDesignWindowTarget('p', 'chat')).toBe(true);
  for (const id of ['child', 'other', 'wt', 'ended'])
    expect(await isDesignWindowTarget('p', id)).toBe(false);
  enabled.mockReturnValue(false);
  expect(await isDesignWindowTarget('p')).toBe(false);
});
