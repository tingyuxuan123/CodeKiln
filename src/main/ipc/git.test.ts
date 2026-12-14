import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  root: '',
  repo: '',
  managed: '',
  projects: new Map<string, any>(),
  conversations: new Map<string, any>(),
  open: vi.fn(),
  status: vi.fn(),
  panelStatus: vi.fn(),
  commit: vi.fn(),
  commitSelected: vi.fn(),
  commitAndPush: vi.fn(),
  commitMessageContext: vi.fn(),
  completeText: vi.fn(),
  remoteCandidates: vi.fn(),
  stage: vi.fn(),
  pull: vi.fn(),
  discard: vi.fn(),
  fileDiff: vi.fn(),
  running: vi.fn(),
  setBusy: vi.fn<(resolve: (id: string, command?: string) => boolean) => void>(),
  freeze: vi.fn(),
  thaw: vi.fn(),
  create: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.root },
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) =>
      mocks.handlers.set(channel, handler),
  },
}));
vi.mock('../windows/MainWindow', () => ({ isMainWebContents: (id: number) => id === 1 }));
vi.mock('../services/terminalService', () => ({ pickSessionCwd: vi.fn() }));
vi.mock('./agent', () => ({
  getSourceAuthorityRegistry: () => ({
    project: (id: string) => mocks.projects.get(id),
    conversation: (id: string) => mocks.conversations.get(id),
    projection: () => ({ conversations: [...mocks.conversations.values()] }),
  }),
}));
vi.mock('./capabilities', () => ({
  agentSessionIndex: {
    workspaceRoot: (id: string) => id,
    workspaceTreeRunning: mocks.running,
    currentIdentity: vi.fn(),
  },
}));
vi.mock('../services/agentHost', () => ({
  readSettingsState: () => ({}),
  completeText: mocks.completeText,
  freezeWorkspace: mocks.freeze,
  thawWorkspace: mocks.thaw,
  setWorkspaceBusyResolver: mocks.setBusy,
}));
vi.mock('../services/remoteModels', () => ({ remoteCandidates: mocks.remoteCandidates }));
vi.mock('../services/worktree/service', () => ({
  createSessionWorktree: mocks.create,
  rebuildSessionWorktree: vi.fn(),
  removeSessionWorktree: vi.fn(),
  repoIsClean: vi.fn(),
  worktreeStatus: vi.fn(),
}));
vi.mock('../services/gitVersionControl', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/gitVersionControl')>()),
  GitRepository: { open: mocks.open },
}));

const request = { conversationId: 'c', projectId: 'p' };
const invoke = (channel: string, value: unknown, sender = 1) =>
  mocks.handlers.get(channel)!({ sender: { id: sender } }, value);

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.handlers.clear();
  mocks.projects.clear();
  mocks.conversations.clear();
  mocks.root = mkdtempSync(join(tmpdir(), 'enso-git-ipc-'));
  mocks.repo = join(mocks.root, 'repo');
  mocks.managed = join(mocks.root, 'managed');
  mkdirSync(mocks.repo);
  mkdirSync(join(mocks.repo, '.git'));
  mkdirSync(mocks.managed);
  mkdirSync(join(mocks.managed, '.git'));
  mocks.projects.set('p', {
    projectId: 'p',
    canonicalPath: mocks.repo,
    state: 'active',
    kind: 'local',
  });
  mocks.conversations.set('c', {
    conversationId: 'c',
    projectId: 'p',
    kind: 'root',
    lifecycle: 'ready',
    version: 1,
  });
  mocks.running.mockReturnValue(false);
  mocks.freeze.mockResolvedValue({ ok: true });
  mocks.thaw.mockResolvedValue({ ok: true });
  mocks.stage.mockResolvedValue(undefined);
  mocks.discard.mockResolvedValue(undefined);
  mocks.status.mockResolvedValue({ ok: true, staged: [], unstaged: [] });
  mocks.panelStatus.mockResolvedValue({ ok: true, staged: [], unstaged: [], worktrees: [] });
  mocks.commit.mockResolvedValue(undefined);
  mocks.commitSelected.mockResolvedValue(undefined);
  mocks.commitAndPush.mockResolvedValue({ ok: true });
  mocks.commitMessageContext.mockResolvedValue('Selected diff only');
  mocks.completeText.mockResolvedValue('Improve navigation\n\nKeep selected paths stable.');
  mocks.remoteCandidates.mockResolvedValue([
    { providerId: 'configured', modelId: 'utility' },
    { providerId: 'fallback', modelId: 'fallback' },
  ]);
  mocks.open.mockResolvedValue({
    status: mocks.status,
    panelStatus: mocks.panelStatus,
    commit: mocks.commit,
    commitSelected: mocks.commitSelected,
    commitAndPush: mocks.commitAndPush,
    commitMessageContext: mocks.commitMessageContext,
    stage: mocks.stage,
    pull: mocks.pull,
    discard: mocks.discard,
    fileDiff: mocks.fileDiff,
  });
  (await import('./worktree')).registerWorktreeHandlers();
  (await import('./git')).registerGitHandlers();
});
afterEach(() => rmSync(mocks.root, { recursive: true, force: true }));

describe('Git IPC 授权和工作区操作门', () => {
  it('rejects malformed Git actions before acquiring the workspace, and gates valid mutations', async () => {
    const expected = { head: 'a'.repeat(40), branch: 'main' };
    for (const action of [
      { kind: 'exec' },
      { kind: 'merge', hash: '--help' },
      { kind: 'branch', name: '-x', hash: expected.head },
      { kind: 'addRemote', name: 'up', url: 'ext::bin' },
      { kind: 'lines', mode: 'stage', path: '../x', lines: [1], snapshot: 'x' },
    ]) {
      expect(await invoke('git:action', { ...request, expected, action })).toMatchObject({
        ok: false,
        code: 'invalid-request',
      });
    }
    expect(mocks.open).not.toHaveBeenCalled();
    mocks.running.mockReturnValue(true);
    mocks.freeze.mockResolvedValue({ ok: false, error: 'lock conflict' });
    expect(
      await invoke('git:action', { ...request, expected, action: { kind: 'undo' } })
    ).toMatchObject({ ok: false, code: 'workspace-busy' });
    expect(mocks.open).not.toHaveBeenCalled();
    expect(await invoke('git:log', { ...request, filter: { skip: -1 } })).toMatchObject({
      ok: false,
      code: 'invalid-request',
    });
    expect(await invoke('git:refs', request, 2)).toMatchObject({ ok: false, code: 'unavailable' });
  });
  it('拉取成功只传回恢复提示，不暴露内部状态', async () => {
    const warning = 'Original changes remain in the stash.';
    mocks.pull.mockResolvedValueOnce({ carried: 'restored' });
    expect(await invoke('git:pull', request)).toEqual({ ok: true });
    mocks.pull.mockResolvedValueOnce({ carried: 'conflicted', warning });
    expect(await invoke('git:pull', request)).toEqual({ ok: true, warning });
  });

  it('提交并推送验证确认的目标，复用一个写门并保留局部成功状态', async () => {
    const selection = { head: 'a'.repeat(40), branch: 'main', paths: ['picked.ts'] };
    const input = { ...request, selection, message: 'message', upstream: 'origin/main' };
    expect(await invoke('git:commit-and-push', { ...input, upstream: [] })).toMatchObject({
      ok: false,
      code: 'invalid-request',
    });
    expect(await invoke('git:commit-and-push', { ...input, amend: true })).toMatchObject({
      ok: false,
      code: 'invalid-request',
    });
    expect(mocks.open).not.toHaveBeenCalled();
    const rejected = { ok: false, committed: true, error: 'remote rejected' };
    mocks.running.mockReturnValue(true);
    mocks.commitAndPush.mockResolvedValueOnce(rejected);
    expect(await invoke('git:commit-and-push', input)).toEqual(rejected);
    expect(mocks.commitAndPush).toHaveBeenCalledWith('message', selection, 'origin/main');
    expect(mocks.freeze).toHaveBeenCalledOnce();
    expect(mocks.thaw).toHaveBeenCalledOnce();
  });

  it('生成草稿不走写门，只把 Main 收集的上下文交给已配置的一个模型', async () => {
    const selection = { head: null, branch: 'main', paths: ['picked.ts'] };
    expect(
      await invoke('git:generate-commit-message', { ...request, selection, language: 1 })
    ).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(
      await invoke('git:generate-commit-message', { ...request, selection, language: 'en' }, 2)
    ).toMatchObject({ ok: false });
    expect(mocks.completeText).not.toHaveBeenCalled();
    expect(
      await invoke('git:generate-commit-message', {
        ...request,
        selection,
        language: 'en',
        diff: 'do not trust renderer content',
      })
    ).toEqual({ ok: true, message: 'Improve navigation\n\nKeep selected paths stable.' });
    expect(mocks.commitMessageContext).toHaveBeenCalledWith(selection);
    expect(mocks.completeText).toHaveBeenCalledWith(
      expect.objectContaining({
        userText: 'Selected diff only',
        candidates: [{ providerId: 'configured', modelId: 'utility' }],
      })
    );
    expect(mocks.freeze).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it.each([null, [], {}, { conversationId: 'c', projectId: 1 }])(
    '脏请求不读取仓库 %j',
    async (value) => {
      expect(await invoke('git:status', value)).toMatchObject({
        ok: false,
        code: 'invalid-request',
      });
      expect(mocks.open).not.toHaveBeenCalled();
    }
  );

  it('拒绝不受信窗口、跨项目和 SSH，不采信 renderer cwd', async () => {
    expect(await invoke('git:status', request, 2)).toMatchObject({ ok: false });
    expect(await invoke('git:status', { ...request, projectId: 'other' })).toMatchObject({
      ok: false,
    });
    expect(mocks.open).not.toHaveBeenCalled();
    expect(await invoke('git:status', { ...request, cwd: '/attacker' })).toMatchObject({
      ok: true,
    });
    expect(mocks.open).toHaveBeenCalledWith(mocks.repo, expect.any(Function));
    mocks.open.mockClear();
    mocks.projects.get('p').kind = 'ssh';
    expect(await invoke('git:status', request)).toMatchObject({ ok: false });
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it('按权威 worktree 绑定读取，并拒绝不同项目的绑定', async () => {
    const registry = (await import('./worktree')).getWorktreeRegistry();
    registry.set({
      conversationId: 'c',
      projectId: 'p',
      repoPath: mocks.repo,
      path: mocks.managed,
      branch: 'feature',
      baseBranch: 'main',
      baseCommit: 'abc',
      createdAt: 1,
    });
    expect(await invoke('git:status', request)).toMatchObject({ ok: true });
    expect(mocks.open).toHaveBeenCalledWith(mocks.managed, expect.any(Function));
    registry.set({ ...registry.get('c')!, projectId: 'other' });
    mocks.open.mockClear();
    expect(await invoke('git:status', request)).toMatchObject({ ok: false });
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it('running 时允许读取和暂存，写操作仍持有工作区锁', async () => {
    mocks.running.mockReturnValue(true);
    expect(await invoke('git:status', request)).toMatchObject({ ok: true });
    expect(await invoke('git:stage', { ...request, paths: ['file.txt'] })).toMatchObject({
      ok: true,
    });
    expect(mocks.stage).toHaveBeenCalledWith(['file.txt']);
    expect(mocks.freeze).toHaveBeenCalledOnce();
    expect(mocks.thaw).toHaveBeenCalledOnce();
  });

  it('只有显式请求面板详情时才计算附加信息，拒绝非布尔开关', async () => {
    expect(await invoke('git:status', { ...request, includePanelDetails: 'yes' })).toMatchObject({
      ok: false,
      code: 'invalid-request',
    });
    expect(await invoke('git:status', request)).not.toHaveProperty('worktrees');
    expect(await invoke('git:status', { ...request, includePanelDetails: true })).toMatchObject({
      ok: true,
      worktrees: [],
    });
    expect(mocks.panelStatus).toHaveBeenCalledTimes(1);
  });

  it('amend 请求必须指定预期 HEAD，且冻结后把它交给写服务', async () => {
    const expectedHead = 'a'.repeat(40);
    for (const value of [
      { ...request, message: 'changed', amend: true },
      { ...request, message: 'changed', amend: true, expectedHead },
      { ...request, message: 'changed', amend: 'true', expectedHead },
      { ...request, message: 'changed', amend: true, expectedHead: 123, expectedBranch: 'main' },
      {
        ...request,
        message: 'changed',
        amend: true,
        expectedHead: 'invalid',
        expectedBranch: 'main',
      },
      { ...request, message: 'changed', amend: true, expectedHead, expectedBranch: [] },
    ]) {
      expect(await invoke('git:commit', value)).toMatchObject({
        ok: false,
        code: 'invalid-request',
      });
    }
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(
      await invoke('git:commit', {
        ...request,
        message: 'changed',
        amend: true,
        expectedHead,
        expectedBranch: 'main',
      })
    ).toEqual({ ok: true });
    expect(mocks.freeze).toHaveBeenCalledOnce();
    expect(mocks.commit).toHaveBeenCalledWith('changed', { head: expectedHead, branch: 'main' });
  });

  it('拒绝混合路径数组和缺少删除清单，空路径数组只传空数组', async () => {
    expect(await invoke('git:stage', { ...request, paths: ['file.txt', 1] })).toMatchObject({
      ok: false,
    });
    expect(await invoke('git:discard', request)).toMatchObject({ ok: false });
    expect(mocks.open).not.toHaveBeenCalled();
    expect(await invoke('git:stage', { ...request, paths: [] })).toEqual({ ok: true });
    expect(mocks.stage).toHaveBeenCalledWith([]);
  });

  it('勾选提交校验整个选择并进写门，不回退到提交整个暂存区', async () => {
    const selection = { head: null, branch: 'main', paths: ['a.txt'] };
    for (const invalid of [
      null,
      { ...selection, paths: ['a.txt', 3] },
      { ...selection, head: 'no' },
      { ...selection, branch: [] },
    ]) {
      expect(
        await invoke('git:commit', { ...request, message: 'picked', selection: invalid })
      ).toMatchObject({ ok: false, code: 'invalid-request' });
    }
    expect(mocks.open).not.toHaveBeenCalled();
    expect(await invoke('git:commit', { ...request, message: 'picked', selection })).toEqual({
      ok: true,
    });
    expect(mocks.freeze).toHaveBeenCalledOnce();
    expect(mocks.commitSelected).toHaveBeenCalledWith('picked', selection, false);
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it('并行读取不占用写门，不阻塞暂存和迁移尝试', async () => {
    const { withSessionGitWorkspace } = await import('./worktree');
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reading = withSessionGitWorkspace(request, false, () => wait);
    expect(await invoke('git:status', request)).toMatchObject({ ok: true });
    expect(await invoke('git:stage', { ...request, paths: [] })).toMatchObject({ ok: true });
    mocks.create.mockRejectedValue(new Error('test migration'));
    expect(await invoke('worktree:create', request)).toMatchObject({
      ok: false,
      error: 'test migration',
    });
    expect(mocks.create).toHaveBeenCalled();
    release();
    await reading;
    expect(await invoke('git:stage', { ...request, paths: [] })).toMatchObject({ ok: true });
  });

  it('迁移已开始时拒绝 Git 读写，避免落到旧目录', async () => {
    let release!: (value: unknown) => void;
    mocks.create.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const migrating = invoke('worktree:create', request);
    expect(await invoke('git:status', request)).toMatchObject({
      ok: false,
      code: 'workspace-busy',
    });
    expect(await invoke('git:stage', request)).toMatchObject({ ok: false, code: 'workspace-busy' });
    expect(mocks.open).not.toHaveBeenCalled();
    release({
      conversationId: 'c',
      projectId: 'p',
      repoPath: mocks.repo,
      path: mocks.managed,
      branch: 'feature',
      baseBranch: 'main',
      baseCommit: 'abc',
      createdAt: 1,
    });
    await migrating;
  });

  it('Git 写操作与切分支、迁移共用同一个操作门', async () => {
    const { withSessionGitWorkspace } = await import('./worktree');
    const [busy] = mocks.setBusy.mock.calls[0];
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = withSessionGitWorkspace(request, true, async () => {
      expect(busy('c', 'prompt')).toBe(false);
      expect(busy('c', 'prompt-child')).toBe(false);
      expect(busy('c', 'spawn-parent')).toBe(true);
      return wait;
    });
    expect(
      await invoke('worktree:switch-branch', { conversationId: 'c', branch: 'feature' })
    ).toMatchObject({ ok: false, code: 'busy' });
    expect(await invoke('worktree:create', request)).toMatchObject({ ok: false });
    expect(mocks.create).not.toHaveBeenCalled();
    release();
    await writing;
    expect(await invoke('git:status', request)).toMatchObject({ ok: true });
  });

  it('等待 Git 锁回执时续投交给 worker 排队，仍不允许启动新会话', async () => {
    const [busy] = mocks.setBusy.mock.calls[0];
    const ack = Promise.withResolvers<{ ok: boolean }>();
    mocks.freeze.mockReturnValueOnce(ack.promise);
    const writing = invoke('git:stage', request);
    expect(mocks.freeze).toHaveBeenCalledOnce();
    expect(busy('c', 'prompt')).toBe(false);
    expect(busy('c', 'spawn-parent')).toBe(true);
    expect(mocks.stage).not.toHaveBeenCalled();
    ack.resolve({ ok: true });
    expect(await writing).toEqual({ ok: true });
  });

  it('冻结期间授权变化拒绝写，并且总会解冻和释放门', async () => {
    mocks.freeze.mockImplementation(async () => {
      mocks.conversations.set('c', { ...mocks.conversations.get('c'), version: 2 });
      return { ok: true };
    });
    expect(await invoke('git:stage', request)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(mocks.stage).not.toHaveBeenCalled();
    expect(mocks.thaw).toHaveBeenCalled();
    expect(await invoke('git:status', request)).toMatchObject({ ok: true });
  });

  it('解冻连续失败保留操作门并返回明确恢复信息', async () => {
    mocks.thaw.mockResolvedValue({ ok: false });
    expect(await invoke('git:stage', request)).toMatchObject({
      ok: false,
      code: 'workspace-blocked',
    });
    expect(mocks.thaw).toHaveBeenCalledTimes(2);
    expect(mocks.setBusy.mock.calls[0][0]('c', 'prompt')).toBe(true);
    expect(await invoke('git:status', request)).toMatchObject({
      ok: false,
      code: 'workspace-busy',
    });
  });

  it('预览不可用返回标记，普通 Git 异常保留可展示原因', async () => {
    const { GitPreviewUnavailable } = await import('../services/gitVersionControl');
    mocks.fileDiff.mockRejectedValue(
      new GitPreviewUnavailable('binary', '二进制文件不支持文本预览。')
    );
    expect(
      await invoke('git:file-diff', { ...request, path: 'binary.dat', staged: true })
    ).toMatchObject({ ok: false, unavailable: true, code: 'binary' });
    mocks.status.mockRejectedValue(new Error('git unavailable'));
    expect(await invoke('git:status', request)).toMatchObject({
      ok: false,
      error: 'git unavailable',
      code: 'git-error',
    });
  });
});
