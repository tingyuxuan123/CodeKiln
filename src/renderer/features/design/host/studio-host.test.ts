import type { DesignRootRef } from '@shared/types/design';
import { beforeEach, expect, it, vi } from 'vitest';
import { takePendingDesignPath } from '../vetta/src/canvas/design-runtime';
import { claimCanvasReveal, requestCanvasReveal } from '../vetta/src/gallery/open-project';
import { createMainDesignHost } from './main-host';
import { useDesignRegistry } from './registry';
import { projectWindowSession } from './studio-host';
import { closeDesignGallery, openDesignGallery } from './workspace-view';

const mock = vi.hoisted(() => {
  const state = {
    activeId: 'previous',
    conversations: {} as Record<string, Record<string, unknown>>,
    selectConversation: vi.fn((id: string) => {
      state.activeId = id;
    }),
    selectTab: vi.fn(),
    send: vi.fn(async () => null),
    newConversation: vi.fn(async (projectId: string, options?: { background?: boolean }) => {
      state.conversations.fresh = { id: 'fresh', projectId, status: 'idle' };
      if (!options?.background) state.activeId = 'fresh';
      return 'fresh';
    }),
  };
  return {
    state,
    open: vi.fn(async () => ({ ok: true }) as { ok: boolean; error?: string }),
    bind: vi.fn(async () => ({ ok: true })),
    resolve: vi.fn(async (ref: DesignRootRef) => ({ ok: true, root: { ref, path: '/work' } })),
    dock: vi.fn(),
  };
});
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: { getState: () => mock.state },
  hydrateParentHistoryTail: vi.fn(),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: {
    getState: () => ({
      designEnabled: true,
      projects: [{ id: 'p', name: 'demo', path: '/work' }],
      projectGroups: [],
      language: 'zh',
    }),
  },
}));
vi.mock('@/lib/sidePanelDock', () => ({
  addSidePanelDesign: mock.dock,
  setSidePanelDesignVisible: mock.dock,
}));
vi.mock('@/stores/sidePanel', () => ({
  useSidePanelStore: { getState: () => ({ maximize: mock.dock }) },
}));
vi.mock('@/stores/modelDirectory/useProviders', () => ({ readMaterializedProviders: () => [] }));
vi.mock('@/stores/oauthCredentials', () => ({
  oauthCredentialContext: () => ({}),
  useOauthCredentialStore: { getState: () => ({}) },
}));
vi.mock('@shared/defaultModel', () => ({
  scopedDefaultModels: () => ({}),
  resolveChatModel: () => ({ source: 'global', providerId: 'provider', modelId: 'model' }),
}));
vi.mock('@/components/ui/toast', () => ({ addToast: vi.fn() }));

const host = createMainDesignHost();
const open = (vetdPath = '/work/designs/app.vetd') =>
  host.navigation!.open!({
    target: 'design-studio',
    cwd: '/work',
    vetdPath,
  });
beforeEach(() => {
  vi.clearAllMocks();
  mock.state.conversations = {};
  mock.state.activeId = 'previous';
  vi.stubGlobal('electronAPI', {
    design: { resolveRoot: mock.resolve },
    designWindow: { open: mock.open, bind: mock.bind },
  });
  takePendingDesignPath('/work');
  closeDesignGallery();
  openDesignGallery();
});

it('explicit Code navigation reveals the Dock once even when the same root is already active', async () => {
  mock.state.conversations.previous = {
    id: 'previous',
    projectId: 'p',
    sessionFile: 'current.jsonl',
    createdAt: 1,
  };
  requestCanvasReveal('/work');
  await host.sessions!.open!({ cwd: '/work', sessionPath: 'current.jsonl' });
  expect(mock.dock).toHaveBeenCalledWith(
    expect.objectContaining({ conversationId: 'previous', width: 'max' })
  );
  expect(claimCanvasReveal('/work')).toBe(false);
  expect(useDesignRegistry.getState().ui.workspaceView).toBeNull();
});

it('opens the exact gallery bundle in its own window without touching the main workspace or Code', async () => {
  mock.state.conversations.existing = {
    id: 'existing',
    projectId: 'p',
    sessionFile: 'earlier.jsonl',
    createdAt: 2,
  };
  await open();
  expect(mock.open).toHaveBeenCalledExactlyOnceWith({
    projectId: 'p',
    launch: { kind: 'document', folder: 'designs', name: 'app.vetd' },
  });
  await open('/work/旧版.vetd');
  expect(mock.open).toHaveBeenLastCalledWith({
    projectId: 'p',
    launch: { kind: 'document', folder: 'root', name: '旧版.vetd' },
  });
  expect(useDesignRegistry.getState().ui.workspaceView).toBe('gallery');
  expect(takePendingDesignPath('/work')).toBeNull();
  expect(mock.state.activeId).toBe('previous');
  expect(mock.state.newConversation).not.toHaveBeenCalled();
  expect(mock.state.selectConversation).not.toHaveBeenCalled();
  expect(mock.dock).not.toHaveBeenCalled();
});

it('resumes only an eligible local root upon connecting AI, not on gallery navigation', async () => {
  for (const [id, extra] of Object.entries({
    older: {},
    latest: { activeTabId: 'child' },
    child: { parentId: 'latest' },
    readOnly: { historyOnly: true },
    archived: { archived: true },
    worktree: { worktree: { path: '/work/wt' } },
    other: { projectId: 'other' },
    running: { status: 'running' },
  })) {
    mock.state.conversations[id] = {
      id,
      projectId: 'p',
      sessionFile: `${id}.jsonl`,
      createdAt: Object.keys(mock.state.conversations).length,
      ...extra,
    };
  }
  await open();
  expect(mock.bind).not.toHaveBeenCalled();
  await expect(
    projectWindowSession({
      requestId: 'req',
      projectId: 'p',
      sessionId: null,
      text: '',
      skipIfStreaming: false,
      connect: true,
    })
  ).resolves.toBe('latest');
  expect(mock.bind).toHaveBeenCalledWith('req', 'latest');
  expect(mock.state.activeId).toBe('previous');
  expect(mock.state.selectTab).not.toHaveBeenCalled();
  expect(useDesignRegistry.getState().ui.workspaceView).toBe('gallery');
  expect(mock.dock).not.toHaveBeenCalled();
  expect(mock.state.newConversation).not.toHaveBeenCalled();
});

it('a window request pinned to A cannot join another window creating a new chat B', async () => {
  mock.state.conversations.A = { id: 'A', projectId: 'p', sessionFile: 'a.jsonl', createdAt: 1 };
  const creating = Promise.withResolvers<string>();
  mock.state.newConversation.mockImplementationOnce(() => creating.promise);
  const input = { projectId: 'p', text: 'notes', skipIfStreaming: true };
  const change = projectWindowSession({
    ...input,
    requestId: 'new',
    sessionId: null,
    newChat: true,
  });
  await vi.waitFor(() => expect(mock.state.newConversation).toHaveBeenCalledOnce());
  await expect(projectWindowSession({ ...input, requestId: 'old', sessionId: 'A' })).resolves.toBe(
    'A'
  );
  mock.state.conversations.B = { id: 'B', projectId: 'p' };
  creating.resolve('B');
  await expect(change).resolves.toBe('B');
  expect(mock.bind.mock.calls).toEqual([
    ['old', 'A'],
    ['new', 'B'],
  ]);
});

it.each(['prompt', 'draft'] as const)(
  'passes the AI %s to the window, never sending it from the gallery',
  async (kind) => {
    const text = '@skill:vetta-ui-design 登录页';
    await host.navigation!.open!({ target: 'design-studio', cwd: '/work', [kind]: text });
    expect(mock.open).toHaveBeenCalledExactlyOnceWith({ projectId: 'p', launch: { kind, text } });
    expect(mock.state.send).not.toHaveBeenCalled();
    expect(mock.state.newConversation).not.toHaveBeenCalled();
    expect(useDesignRegistry.getState().ui.workspaceView).toBe('gallery');
  }
);

it('rejects foreign, nested, stale and malformed targets before opening a window', async () => {
  mock.resolve.mockImplementationOnce(async (ref) => ({
    ok: true,
    root: { ref, path: '/work/wt' },
  }));
  await expect(open()).rejects.toThrow();
  for (const invalid of [
    '/work-other/secret.vetd',
    '/work/nested/other.vetd',
    '/work/designs/../x.vetd',
    '/work/a.ts',
  ])
    await expect(open(invalid)).rejects.toThrow();
  expect(mock.open).not.toHaveBeenCalled();
});

it('reports a failed open instead of silently falling back to an embedded editor', async () => {
  mock.open.mockResolvedValueOnce({ ok: false, error: 'unavailable' });
  await expect(open()).rejects.toThrow('unavailable');
  expect(useDesignRegistry.getState().ui.workspaceView).toBe('gallery');
  expect(takePendingDesignPath('/work')).toBeNull();
  expect(mock.state.newConversation).not.toHaveBeenCalled();
});

it('leaving design cancels a pending gallery navigation', async () => {
  const pending = open();
  closeDesignGallery();
  openDesignGallery();
  await pending;
  expect(mock.open).not.toHaveBeenCalled();
  expect(mock.state.selectConversation).not.toHaveBeenCalled();
});

it('does not bind when a session root has moved, or its window was closed before dispatch', async () => {
  mock.state.conversations.a = { id: 'a', projectId: 'p' };
  const request = {
    requestId: 'req',
    projectId: 'p',
    sessionId: 'a',
    text: 'late',
    skipIfStreaming: false,
  };
  mock.resolve.mockImplementationOnce(async (ref) => ({
    ok: true,
    root: { ref, path: '/changed' },
  }));
  await expect(projectWindowSession(request)).rejects.toThrow();
  expect(mock.bind).not.toHaveBeenCalled();
  mock.bind.mockResolvedValueOnce({ ok: false });
  await expect(projectWindowSession(request)).rejects.toThrow();
  expect(mock.state.send).not.toHaveBeenCalled();
});

it('only the first project window request creates a chat and restores the main selection before binding', async () => {
  const bind = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('electronAPI', { design: { resolveRoot: mock.resolve }, designWindow: { bind } });
  mock.state.conversations.previous = { id: 'previous', projectId: 'elsewhere' };
  const input = { projectId: 'p', sessionId: null, text: 'notes', skipIfStreaming: true };
  const ids = await Promise.all(
    ['a', 'b'].map((requestId) => projectWindowSession({ ...input, requestId }))
  );
  expect(ids).toEqual(['fresh', 'fresh']);
  expect(mock.state.activeId).toBe('previous');
  expect(mock.state.newConversation).toHaveBeenCalledTimes(1);
  expect(mock.state.newConversation).toHaveBeenCalledWith('p', {
    forceNew: true,
    background: true,
  });
  expect(mock.state.selectConversation).not.toHaveBeenCalled();
  expect(bind.mock.calls).toEqual([
    ['a', 'fresh'],
    ['b', 'fresh'],
  ]);
  bind.mockResolvedValueOnce({ ok: false });
  await expect(
    projectWindowSession({ ...input, requestId: 'c', sessionId: 'fresh' })
  ).rejects.toThrow();
});
