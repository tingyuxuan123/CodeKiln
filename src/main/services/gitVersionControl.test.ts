import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildPullArgs,
  GitRepository,
  parseGitStatus,
  parseGitVersion,
  parseNumstat,
  parsePullRebaseValue,
  supportsMergeAutostash,
  validateGitPath,
} from './gitVersionControl';

// A history test launches multiple real Git processes; full-suite load on Windows can
// exceed Vitest's 5s default before these children have exited and released their files.
vi.setConfig({ testTimeout: 30_000 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let root: string;
let repo: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'enso-git-panel-'));
  repo = join(root, 'repo');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'empty.gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  git(root, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'user.email', 'test@example.com');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('Git 版本管理', () => {
  it('初始仓库可暂存、取消暂存并创建首个提交', async () => {
    const repository = await GitRepository.open(repo);
    expect(await repository.history()).toEqual({ ok: true, commits: [], hasMore: false });
    writeFileSync(join(repo, 'a.txt'), 'first\n');
    await repository.stage(['a.txt']);
    expect((await repository.status()).staged).toEqual([{ path: 'a.txt', status: 'added' }]);
    await repository.unstage();
    expect(git(repo, 'ls-files')).toBe('');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('first\n');
    await repository.stage();
    await repository.commit('首个提交');
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('首个提交');
  });

  it('同一文件的暂存与未暂存内容独立展示，丢弃仅恢复到索引', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'a.txt'), 'staged\n');
    await repository.stage(['a.txt']);
    writeFileSync(join(repo, 'a.txt'), 'working\n');
    const status = await repository.status();
    expect(status.staged).toEqual([{ path: 'a.txt', status: 'modified' }]);
    expect(status.unstaged).toEqual([{ path: 'a.txt', status: 'modified' }]);
    expect(await repository.fileDiff('a.txt', true)).toMatchObject({
      oldText: 'base\n',
      newText: 'staged\n',
    });
    expect(await repository.fileDiff('a.txt', false)).toMatchObject({
      oldText: 'staged\n',
      newText: 'working\n',
    });
    await repository.discard(['a.txt'], false);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('staged\n');
    expect(git(repo, 'show', ':a.txt')).toBe('staged');
  });

  it('未跟踪文件删除必须确认，且批量校验失败时不先删除其他文件', async () => {
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'keep.txt'), 'keep');
    await expect(repository.discard(['keep.txt'], false)).rejects.toThrow();
    await expect(repository.discard(['keep.txt', '../outside'], true)).rejects.toThrow();
    expect(readFileSync(join(repo, 'keep.txt'), 'utf8')).toBe('keep');
    await repository.discard(['keep.txt'], true);
    expect((await repository.status()).unstaged).toEqual([]);
  });

  it('文件被目录替换后拒绝暂存父路径，不能带入未选中的目录内容', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base');
    writeFileSync(join(repo, 'b.txt'), 'base');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    unlinkSync(join(repo, 'a.txt'));
    mkdirSync(join(repo, 'a.txt'));
    writeFileSync(join(repo, 'a.txt', 'valuable.txt'), 'keep');
    writeFileSync(join(repo, 'b.txt'), 'changed');
    const repository = await GitRepository.open(repo);
    await expect(repository.stage(['b.txt', 'a.txt'])).rejects.toThrow();
    expect((await repository.status()).staged).toEqual([]);
    expect(readFileSync(join(repo, 'a.txt', 'valuable.txt'), 'utf8')).toBe('keep');
  });

  it('文件被目录替换后拒绝丢弃，校验完全部目标前不恢复其他文件', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base');
    writeFileSync(join(repo, 'b.txt'), 'base');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    unlinkSync(join(repo, 'a.txt'));
    mkdirSync(join(repo, 'a.txt'));
    writeFileSync(join(repo, 'a.txt', 'valuable.txt'), 'keep');
    writeFileSync(join(repo, 'b.txt'), 'changed');
    const repository = await GitRepository.open(repo);
    await expect(repository.discard(['b.txt', 'a.txt'], false)).rejects.toThrow();
    expect(readFileSync(join(repo, 'a.txt', 'valuable.txt'), 'utf8')).toBe('keep');
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('changed');
    expect(git(repo, 'show', 'HEAD:a.txt')).toBe('base');
  });

  it('取消暂存删除项不能递归取消未选中的暂存子项', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    unlinkSync(join(repo, 'a.txt'));
    mkdirSync(join(repo, 'a.txt'));
    writeFileSync(join(repo, 'a.txt', 'valuable.txt'), 'keep');
    git(repo, 'add', '--all');
    rmSync(join(repo, 'a.txt'), { recursive: true });
    const repository = await GitRepository.open(repo);
    const before = (await repository.status()).staged;
    await expect(repository.unstage(['a.txt'])).rejects.toThrow();
    expect((await repository.status()).staged).toEqual(before);
    expect(git(repo, 'show', ':a.txt/valuable.txt')).toBe('keep');
  });

  it('取消暂存子路径不能移除未选中的暂存父路径文件', async () => {
    mkdirSync(join(repo, 'folder'));
    writeFileSync(join(repo, 'folder', 'a.txt'), 'base');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'rm', '-r', 'folder');
    writeFileSync(join(repo, 'folder'), 'replacement');
    git(repo, 'add', 'folder');
    unlinkSync(join(repo, 'folder'));
    const repository = await GitRepository.open(repo);
    const before = (await repository.status()).staged;
    await expect(repository.unstage(['folder/a.txt'])).rejects.toThrow();
    expect((await repository.status()).staged).toEqual(before);
    expect(git(repo, 'show', ':folder')).toBe('replacement');
  });

  it('仅提交暂存区，保留未暂存内容，并可分页查看首个提交 diff', async () => {
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'a.txt'), 'staged\n');
    await repository.stage();
    writeFileSync(join(repo, 'a.txt'), 'working\n');
    await repository.commit('first');
    const hash = git(repo, 'rev-parse', 'HEAD');
    expect(git(repo, 'show', 'HEAD:a.txt')).toBe('staged');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('working\n');
    expect(await repository.commitFiles(hash)).toEqual({
      ok: true,
      files: [{ path: 'a.txt', status: 'added' }],
    });
    expect(await repository.commitDiff(hash, 'a.txt')).toEqual({
      ok: true,
      path: 'a.txt',
      oldText: '',
      newText: 'staged\n',
    });
    await repository.stage();
    await repository.commit('second');
    expect(await repository.history(0, 1)).toMatchObject({
      commits: [{ subject: 'second' }],
      hasMore: true,
    });
    expect(await repository.history(1, 1)).toMatchObject({
      commits: [{ subject: 'first' }],
      hasMore: false,
    });
  });

  it('二进制和大文件保留在列表且可暂存，预览返回明确不可用', async () => {
    writeFileSync(join(repo, 'binary.dat'), Buffer.from([1, 0, 2]));
    writeFileSync(join(repo, 'large.txt'), 'x'.repeat(2_000_001));
    const repository = await GitRepository.open(repo);
    expect((await repository.status()).unstaged).toHaveLength(2);
    await repository.stage();
    expect((await repository.status()).staged).toHaveLength(2);
    await expect(repository.fileDiff('binary.dat', true)).rejects.toMatchObject({
      unavailable: true,
    });
    await expect(repository.fileDiff('large.txt', true)).rejects.toMatchObject({
      unavailable: true,
    });
  });

  it('历史分页固定 head，新增提交不会让后续页重复或偏移', async () => {
    const repository = await GitRepository.open(repo);
    for (const message of ['first', 'second', 'third']) {
      writeFileSync(join(repo, 'a.txt'), message);
      await repository.stage();
      await repository.commit(message);
    }
    const head = git(repo, 'rev-parse', 'HEAD');
    expect(await repository.history(0, 1, head)).toMatchObject({
      commits: [{ subject: 'third' }],
      hasMore: true,
    });
    writeFileSync(join(repo, 'a.txt'), 'fourth');
    await repository.stage();
    await repository.commit('fourth');
    expect(await repository.history(1, 1, head)).toMatchObject({
      commits: [{ subject: 'second' }],
      hasMore: true,
    });
    expect(await repository.history(2, 1, head)).toMatchObject({
      commits: [{ subject: 'first' }],
      hasMore: false,
    });
    await expect(repository.history(0, 1, '--all')).rejects.toMatchObject({
      code: 'invalid-request',
    });
  });

  it('重命名按删除与新增列出，两边均可全部取消暂存', async () => {
    writeFileSync(join(repo, 'old name.txt'), 'content\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'mv', 'old name.txt', 'new name.txt');
    const repository = await GitRepository.open(repo);
    expect((await repository.status()).staged).toEqual([
      { path: 'new name.txt', status: 'added' },
      { path: 'old name.txt', status: 'deleted' },
    ]);
    await repository.unstage();
    expect((await repository.status()).staged).toEqual([]);
  });

  it('仓库子目录以仓库根为相对路径基准，带特殊字符文件按字面处理', async () => {
    mkdirSync(join(repo, 'nested'));
    writeFileSync(join(repo, '[literal].txt'), 'literal');
    writeFileSync(join(repo, 'l.txt'), 'other');
    const repository = await GitRepository.open(join(repo, 'nested'));
    await repository.stage(['[literal].txt']);
    expect(git(repo, 'ls-files')).toBe('[literal].txt');
  });

  it('丢弃和暂存都拒绝穿过目录符号链接，保留仓库外文件', async () => {
    const nested = join(repo, 'nested');
    const outside = join(root, 'outside');
    mkdirSync(nested);
    mkdirSync(outside);
    writeFileSync(join(nested, 'file.txt'), 'base');
    writeFileSync(join(outside, 'file.txt'), 'outside');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    rmSync(nested, { recursive: true });
    symlinkSync(outside, nested, process.platform === 'win32' ? 'junction' : 'dir');
    const repository = await GitRepository.open(repo);
    await expect(repository.discard(['nested/file.txt'], true)).rejects.toMatchObject({
      code: 'invalid-path',
    });
    await expect(repository.stage(['nested/file.txt'])).rejects.toMatchObject({
      code: 'invalid-path',
    });
    expect(readFileSync(join(outside, 'file.txt'), 'utf8')).toBe('outside');
    expect(git(repo, 'show', 'HEAD:nested/file.txt')).toBe('base');
  });

  it('空文件列表无副作用，提交前授权变化不修改索引或 HEAD', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base');
    let authorized = true;
    const repository = await GitRepository.open(repo, () => {
      if (!authorized) throw new Error('authority changed');
    });
    await repository.stage([]);
    expect(git(repo, 'ls-files')).toBe('');
    await repository.stage(['a.txt']);
    authorized = false;
    await expect(repository.commit('blocked')).rejects.toThrow('authority changed');
    expect((await repository.status()).head).toBeNull();
    expect(git(repo, 'show', ':a.txt')).toBe('base');
  });

  it('解析冲突、特殊字符文件名和分支领先落后，不能静默跳过冲突', () => {
    const status = parseGitStatus(
      [
        '# branch.oid abc',
        '# branch.head main',
        '# branch.upstream origin/main',
        '# branch.ab +2 -3',
        '1 MM N... 100644 100644 100644 abc def file with\nnewline.txt',
        'u UU N... 100644 100644 100644 100644 abc def ghi conflict.txt',
        '? new\tfile.txt',
        '',
      ].join('\0')
    );
    expect(status).toMatchObject({
      branch: 'main',
      head: 'abc',
      upstream: 'origin/main',
      ahead: 2,
      behind: 3,
    });
    expect(status.staged).toEqual([
      { path: 'file with\nnewline.txt', status: 'modified' },
      { path: 'conflict.txt', status: 'conflicted' },
    ]);
    expect(status.unstaged).toEqual([
      { path: 'file with\nnewline.txt', status: 'modified' },
      { path: 'conflict.txt', status: 'conflicted' },
      { path: 'new\tfile.txt', status: 'untracked' },
    ]);
  });

  it.each([
    '',
    '.',
    '..',
    '../file',
    '/file',
    'C:/file',
    '\\server\\file',
    '-x',
    ':(glob)*',
    'a/../b',
    '.. /outside',
    '.git/config',
    'x/.GIT/config',
    'NUL',
    'con.txt',
  ])('拒绝不安全路径 %j', (path) => {
    expect(() => validateGitPath(path)).toThrow();
  });

  it('继承的 Git 环境变量不能把索引写入权威仓库外', async () => {
    const outsideIndex = join(root, 'outside-index');
    vi.stubEnv('GIT_INDEX_FILE', outsideIndex);
    writeFileSync(join(repo, 'a.txt'), 'inside');
    const repository = await GitRepository.open(repo);
    await repository.stage(['a.txt']);
    expect(existsSync(outsideIndex)).toBe(false);
    expect(existsSync(join(repo, '.git', 'index'))).toBe(true);
    expect((await repository.status()).staged).toEqual([{ path: 'a.txt', status: 'added' }]);
  });

  it('没有 upstream 时 pull/push 返回清晰错误且不改工作树', async () => {
    const repository = await GitRepository.open(repo);
    await expect(repository.pull()).rejects.toThrow(/upstream/i);
    await expect(repository.push()).rejects.toThrow(/upstream/i);
    expect((await repository.status()).head).toBeNull();
  });
});

describe('拉取参数', () => {
  it('识别不同发行版的 Git，合并拉取从 2.27 起支持自动储藏', () => {
    expect(parseGitVersion('git version 2.54.0 (Apple Git-157)')).toEqual([2, 54]);
    expect(parseGitVersion('git version 2.47.1.windows.2')).toEqual([2, 47]);
    expect(parseGitVersion('git version 2.25.1')).toEqual([2, 25]);
    expect(parseGitVersion('git version invalid')).toBeNull();
    expect(supportsMergeAutostash(null)).toBe(false);
    expect(supportsMergeAutostash([2, 26])).toBe(false);
    expect(supportsMergeAutostash([2, 27])).toBe(true);
    expect(supportsMergeAutostash([2, 54])).toBe(true);
    expect(supportsMergeAutostash([3, 0])).toBe(true);
  });

  it('识别变基配置中的布尔值、模式、缩写和无效值', () => {
    for (const value of [' true ', 'YES', 'on', '1', 'merges', 'm', 'interactive', 'i'])
      expect(parsePullRebaseValue(value)).toBe(true);
    for (const value of ['false', 'no', ' OFF ', '0'])
      expect(parsePullRebaseValue(value)).toBe(false);
    for (const value of ['invalid', '']) expect(parsePullRebaseValue(value)).toBeNull();
  });

  it.each([
    ['rebase', null, false, ['--rebase', '--autostash']],
    ['merge', null, true, ['--no-rebase', '--ff', '--no-edit', '--autostash']],
    ['merge', null, false, ['--no-rebase', '--ff', '--no-edit']],
    ['config', null, true, ['--no-rebase', '--no-edit', '--autostash']],
    ['config', null, false, ['--no-rebase', '--no-edit']],
    ['config', false, true, ['--no-edit', '--autostash']],
    ['config', true, false, ['--autostash']],
  ] as const)(
    '模式 %s，变基配置 %s，合并支持自动储藏 %s',
    (mode, configuredRebase, mergeAutostash, flags) => {
      const remote = 'origin';
      const merge = 'refs/heads/main';
      expect(buildPullArgs({ mode, configuredRebase, mergeAutostash, remote, merge })).toEqual([
        'pull',
        ...flags,
        '--no-recurse-submodules',
        '--',
        remote,
        merge,
      ]);
    }
  );
});

describe('从上游拉取并恢复本地改动', () => {
  let remote: string;
  let other: string;
  let repository: GitRepository;
  beforeEach(async () => {
    remote = join(root, 'remote.git');
    git(root, 'init', '--bare', '-q', '-b', 'main', remote);
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-qu', 'origin', 'main');
    other = join(root, 'other');
    git(root, 'clone', '-q', remote, other);
    git(other, 'config', 'core.autocrlf', 'false');
    git(other, 'config', 'user.name', 'test');
    git(other, 'config', 'user.email', 'test@example.com');
    repository = await GitRepository.open(repo);
  });

  function pushFromPeer(file: string, content: string) {
    writeFileSync(join(other, file), content);
    git(other, 'add', file);
    git(other, 'commit', '-qm', 'remote');
    git(other, 'push', '-q');
  }

  it('远端操作使用已跟踪分支，默认合并分叉历史', async () => {
    pushFromPeer('remote.txt', 'remote');
    await repository.fetch();
    expect(await repository.status()).toMatchObject({
      upstream: 'origin/main',
      ahead: 0,
      behind: 1,
    });
    await repository.pull();
    expect(readFileSync(join(repo, 'remote.txt'), 'utf8')).toBe('remote');
    writeFileSync(join(repo, 'local.txt'), 'local');
    await repository.stage();
    await repository.commit('local');
    await repository.push();
    git(other, 'pull', '--ff-only', '-q');
    pushFromPeer('diverge.txt', 'remote divergence');
    writeFileSync(join(repo, 'local.txt'), 'diverge local');
    await repository.stage();
    await repository.commit('diverge local');
    await repository.pull();
    expect(git(repo, 'rev-list', '--merges', '--count', 'HEAD')).toBe('1');
    expect(git(repo, 'show', 'HEAD:diverge.txt')).toBe('remote divergence');
    expect(git(repo, 'show', 'HEAD:local.txt')).toBe('diverge local');
  });

  it('同一文件不同位置的修改自动合并，本地改动未提交，未跟踪文件不变', async () => {
    pushFromPeer('a.txt', 'ONE\ntwo\nthree\n');
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nTHREE\n');
    writeFileSync(join(repo, 'notes.txt'), 'notes\n');
    expect(await repository.pull()).toEqual({ carried: 'restored', warning: undefined });
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('ONE\ntwo\nTHREE\n');
    expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toBe('notes\n');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(remote, 'rev-parse', 'main'));
    expect(git(repo, 'status', '--porcelain')).toBe('M a.txt\n?? notes.txt');
    expect(git(repo, 'stash', 'list')).toBe('');
  });

  it('恢复时同一行冲突，拉取已完成，原改动保留在储藏中', async () => {
    pushFromPeer('a.txt', 'theirs\ntwo\nthree\n');
    writeFileSync(join(repo, 'a.txt'), 'mine\ntwo\nthree\n');
    expect(await repository.pull()).toMatchObject({
      carried: 'conflicted',
      warning: expect.stringMatching(/\S/),
    });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(remote, 'rev-parse', 'main'));
    const content = readFileSync(join(repo, 'a.txt'), 'utf8');
    expect(content).toContain('<<<<<<<');
    expect(content).toContain('mine');
    expect(git(repo, 'show', 'refs/stash:a.txt')).toBe('mine\ntwo\nthree');
    await expect(repository.pull()).rejects.toMatchObject({ code: 'conflict' });
  });

  it('未跟踪文件与上游新文件重名时拒绝覆盖，保留本地修改', async () => {
    pushFromPeer('new.txt', 'theirs\n');
    writeFileSync(join(repo, 'new.txt'), 'mine\n');
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nTHREE\n');
    const before = git(repo, 'rev-parse', 'HEAD');
    await expect(repository.pull()).rejects.toThrow('new.txt');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('mine\n');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\ntwo\nTHREE\n');
    expect(git(repo, 'stash', 'list')).toBe('');
  });

  it.each([
    ['config', 'true', null, '0'],
    ['config', 'true', 'false', '1'],
    ['merge', 'true', null, '1'],
    ['rebase', 'false', null, '0'],
  ] as const)(
    '分叉历史按显式模式 %s、pull.rebase=%s 和分支配置 %s 拉取',
    async (mode, rebase, override, merges) => {
      pushFromPeer('remote.txt', 'remote');
      writeFileSync(join(repo, 'local.txt'), 'local');
      git(repo, 'add', 'local.txt');
      git(repo, 'commit', '-qm', 'local');
      git(repo, 'config', 'pull.rebase', rebase);
      if (override !== null) git(repo, 'config', 'branch.main.rebase', override);
      writeFileSync(join(repo, 'a.txt'), 'local changes\n');
      await repository.pull({ mode });
      expect(git(repo, 'rev-list', '--merges', '--count', 'HEAD')).toBe(merges);
      expect(git(repo, 'show', 'HEAD:local.txt')).toBe('local');
      expect(git(repo, 'show', 'HEAD:remote.txt')).toBe('remote');
      expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('local changes\n');
      expect(git(repo, 'status', '--porcelain')).toBe('M a.txt');
    }
  );

  it('合并冲突未处理完时不开始新的拉取', async () => {
    pushFromPeer('a.txt', 'theirs\n');
    writeFileSync(join(repo, 'a.txt'), 'mine\n');
    git(repo, 'commit', '-qam', 'mine');
    await repository.fetch();
    expect(() => git(repo, 'merge', 'origin/main')).toThrow();
    await expect(repository.pull()).rejects.toMatchObject({ code: 'git-busy' });
    expect(await repository.operation()).toBe('merge');
    expect(git(repo, 'diff', '--name-only', '--diff-filter=U')).toBe('a.txt');
  });
});

describe('Git 面板增强（借鉴 Winc）', () => {
  it('解析 -z numstat：保留文件名的制表、换行和空格，不把二进制或无效数字当文本行', () => {
    const filename = 'a\tname\nwith a trailing space ';
    const output = [`3\t1\t${filename}`, '-\t-\tb.bin', '0\t2\tc.txt', '8x\t2\tbad', ''].join('\0');
    expect(parseNumstat(output)).toEqual(
      new Map([
        [filename, { added: 3, deleted: 1 }],
        ['c.txt', { added: 0, deleted: 2 }],
      ])
    );
  });

  it('工作树目录已删不影响基础状态或面板，区分主树、当前树和提交已合并', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    const linked = join(root, 'linked tree');
    const merged = join(root, 'already merged');
    const gone = join(root, 'gone tree');
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', linked);
    git(linked, 'commit', '-qm', 'ahead commit', '--allow-empty');
    git(repo, 'worktree', 'add', '-q', '-b', 'same-base', merged);
    git(repo, 'worktree', 'add', '-q', '--detach', gone);
    rmSync(gone, { recursive: true, force: true });

    const repository = await GitRepository.open(repo);
    expect(await repository.status()).toMatchObject({ branch: 'main', unstaged: [] });
    expect((await repository.panelStatus()).worktrees).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ branch: 'main', primary: true, current: true, merged: null }),
        expect.objectContaining({
          path: realpathSync(linked),
          branch: 'feature',
          primary: false,
          current: false,
          missing: false,
          merged: false,
        }),
        expect.objectContaining({ branch: 'same-base', current: false, merged: true }),
        expect.objectContaining({ branch: null, current: false, missing: true, merged: null }),
      ])
    );
    const isolated = await GitRepository.open(linked);
    expect((await isolated.panelStatus()).worktrees).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ branch: 'main', primary: true, current: false, merged: null }),
        expect.objectContaining({ branch: 'feature', primary: false, current: true, merged: null }),
      ])
    );
  });

  it('首个提交前从空树比较工作区与未跟踪文本，忽略二进制行数', async () => {
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'a.txt'), 'first\nsecond\n');
    writeFileSync(join(repo, 'new.txt'), 'a\r\nb\r\nc');
    writeFileSync(join(repo, 'binary.bin'), Buffer.from([0, 1, 2]));
    await repository.stage(['a.txt']);
    writeFileSync(join(repo, 'a.txt'), 'first\n');
    expect((await repository.panelStatus()).worktreeChanges).toEqual([
      { path: 'a.txt', status: 'added', lineCounts: { added: 1, deleted: 0 } },
      { path: 'binary.bin', status: 'untracked' },
      { path: 'new.txt', status: 'untracked', lineCounts: { added: 3, deleted: 0 } },
    ]);
  });

  it('工作区与 HEAD 的净改动已抵消时，不把索引里的变化当作可选文件', async () => {
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'a.txt'), 'first\n');
    await repository.stage();
    await repository.commit('original');
    writeFileSync(join(repo, 'a.txt'), 'first\nsecond\nthird\n');
    await repository.stage();
    writeFileSync(join(repo, 'a.txt'), 'first\n');
    expect(await repository.panelStatus()).toMatchObject({
      staged: [{ path: 'a.txt', status: 'modified' }],
      unstaged: [{ path: 'a.txt', status: 'modified' }],
      worktreeChanges: [],
    });
  });

  it('amend 只带入暂存内容，保留未暂存改动，不额外创建一条历史', async () => {
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'a.txt'), 'first\n');
    await repository.stage();
    await repository.commit('original');
    const head = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'a.txt'), 'first\nsecond\n');
    await repository.stage();
    writeFileSync(join(repo, 'a.txt'), 'unstaged\n');
    await repository.commit('amended', { head, branch: 'main' });
    expect(git(repo, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('amended');
    expect(git(repo, 'show', 'HEAD:a.txt')).toBe('first\nsecond');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('unstaged\n');
  });

  it('可仅修改提交信息；HEAD 已更换时拒绝覆盖新提交', async () => {
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'a.txt'), 'base\n');
    await repository.stage();
    await repository.commit('original\n\nbody');
    const head = git(repo, 'rev-parse', 'HEAD');
    expect((await repository.panelStatus()).headMessage).toBe('original\n\nbody');
    await repository.commit('new message', { head, branch: 'main' });
    const newHead = git(repo, 'rev-parse', 'HEAD');
    expect(newHead).not.toBe(head);
    expect(git(repo, 'rev-list', '--count', 'HEAD')).toBe('1');
    await expect(repository.commit('stale edit', { head, branch: 'main' })).rejects.toMatchObject({
      code: 'stale-head',
    });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(newHead);
    expect(git(repo, 'show', 'HEAD:a.txt')).toBe('base');
  });

  it('切到指向同一提交的另一个分支时，旧分支的 amend 请求也会被拒绝', async () => {
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'a.txt'), 'base\n');
    await repository.stage();
    await repository.commit('original');
    const head = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'switch', '-qc', 'different-branch');
    await expect(
      repository.commit('not for this branch', { head, branch: 'main' })
    ).rejects.toMatchObject({ code: 'stale-head' });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('空仓库 amend 返回明确错误', async () => {
    const repository = await GitRepository.open(repo);
    writeFileSync(join(repo, 'a.txt'), 'first\n');
    await repository.stage();
    await expect(
      repository.commit('x', { head: 'a'.repeat(40), branch: 'main' })
    ).rejects.toMatchObject({
      code: 'invalid-request',
    });
  });
});

describe('按勾选文件提交', () => {
  it('提交只包含选中的工作区版本，保留未选文件的暂存与工作区内容', async () => {
    writeFileSync(join(repo, 'picked.txt'), 'base\n');
    writeFileSync(join(repo, 'excluded.txt'), 'base\n');
    writeFileSync(join(repo, 'deleted.txt'), 'delete me\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    const head = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'picked.txt'), 'staged\n');
    writeFileSync(join(repo, 'excluded.txt'), 'excluded index\n');
    git(repo, 'add', '.');
    git(repo, 'rm', '-q', 'deleted.txt');
    writeFileSync(join(repo, 'picked.txt'), 'selected working file\n');
    writeFileSync(join(repo, 'excluded.txt'), 'excluded worktree\n');
    writeFileSync(join(repo, '[new] file.txt'), 'new\n');
    writeFileSync(join(repo, 'new unchecked.txt'), 'unchecked\n');

    const repository = await GitRepository.open(repo);
    expect(await repository.fileDiff('picked.txt', 'worktree')).toMatchObject({
      oldText: 'base\n',
      newText: 'selected working file\n',
    });
    const status = await repository.panelStatus();
    expect(status.worktreeChanges?.filter((file) => file.path === 'picked.txt')).toEqual([
      { path: 'picked.txt', status: 'modified', lineCounts: { added: 1, deleted: 1 } },
    ]);
    await repository.commitSelected('chosen', {
      head,
      branch: 'main',
      paths: ['picked.txt', '[new] file.txt', 'deleted.txt'],
    });

    expect(
      git(repo, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').split('\n')
    ).toEqual(['[new] file.txt', 'deleted.txt', 'picked.txt']);
    expect(git(repo, 'show', 'HEAD:picked.txt')).toBe('selected working file');
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('excluded.txt');
    expect(git(repo, 'show', ':excluded.txt')).toBe('excluded index');
    expect(readFileSync(join(repo, 'excluded.txt'), 'utf8')).toBe('excluded worktree\n');
    expect(git(repo, 'ls-files', '--others', '--exclude-standard')).toBe('new unchecked.txt');
  });

  it('可以只勾选一个新文件创建首个提交，不带入其它已暂存文件', async () => {
    writeFileSync(join(repo, 'already staged.txt'), 'skip\n');
    writeFileSync(join(repo, 'new.txt'), 'keep\n');
    git(repo, 'add', 'already staged.txt');
    const repository = await GitRepository.open(repo);
    await repository.commitSelected('first', { head: null, branch: 'main', paths: ['new.txt'] });
    expect(git(repo, 'ls-tree', '--name-only', 'HEAD')).toBe('new.txt');
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('already staged.txt');
  });

  it('linked worktree 的部分提交不会修改主工作树的索引或 HEAD', async () => {
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    const head = git(repo, 'rev-parse', 'HEAD');
    const linked = join(root, 'linked picks');
    git(repo, 'worktree', 'add', '-q', '-b', 'picks', linked);
    writeFileSync(join(repo, 'main.txt'), 'main index\n');
    git(repo, 'add', 'main.txt');
    writeFileSync(join(linked, 'picked.txt'), 'linked selection\n');

    const repository = await GitRepository.open(linked);
    await repository.commitSelected('linked commit', {
      head,
      branch: 'picks',
      paths: ['picked.txt'],
    });
    expect(git(linked, 'show', 'HEAD:picked.txt')).toBe('linked selection');
    expect(git(linked, 'status', '--short')).toBe('');
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('main.txt');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('提交 hook 拒绝时，未跟踪文件不会留在暂存区，HEAD 和其它暂存内容不变', async () => {
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    writeFileSync(join(repo, 'staged.txt'), 'staged\n');
    git(repo, 'add', 'staged.txt');
    writeFileSync(join(repo, 'new.txt'), 'pending\n');
    const index = git(repo, 'ls-files', '--stage');
    const head = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'config', 'core.hooksPath', '.git/pick-hooks');
    mkdirSync(join(repo, '.git', 'pick-hooks'));
    writeFileSync(join(repo, '.git', 'pick-hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });

    const repository = await GitRepository.open(repo);
    await expect(
      repository.commitSelected('hook must refuse', {
        head,
        branch: 'main',
        paths: ['new.txt'],
      })
    ).rejects.toThrow();
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(repo, 'ls-files', '--stage')).toBe(index);
    expect(git(repo, 'ls-files', '--others', '--exclude-standard')).toBe('new.txt');
    expect(existsSync(join(repo, '.git', 'index.lock'))).toBe(false);
  });

  it('空勾选不能普通提交；amend 空勾选只改消息，不带入原暂存内容', async () => {
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    writeFileSync(join(repo, 'base.txt'), 'staged edits\n');
    git(repo, 'add', '.');
    const head = git(repo, 'rev-parse', 'HEAD');
    const repository = await GitRepository.open(repo);
    const selection = { head, branch: 'main', paths: [] };
    await expect(repository.commitSelected('empty', selection)).rejects.toMatchObject({
      code: 'empty-selection',
    });
    await repository.commitSelected('new message only', selection, true);
    expect(git(repo, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(repo, 'show', 'HEAD:base.txt')).toBe('base');
    expect(git(repo, 'show', ':base.txt')).toBe('staged edits');
  });

  it('先拒绝过期路径、过期分支及其它 Git 进程的 index.lock', async () => {
    writeFileSync(join(repo, 'tracked.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    const head = git(repo, 'rev-parse', 'HEAD');
    const repository = await GitRepository.open(repo);
    await expect(
      repository.commitSelected('not changed', { head, branch: 'main', paths: ['tracked.txt'] })
    ).rejects.toMatchObject({ code: 'stale-file' });
    writeFileSync(join(repo, 'tracked.txt'), 'change\n');
    await expect(
      repository.commitSelected('not this branch', {
        head,
        branch: 'other',
        paths: ['tracked.txt'],
      })
    ).rejects.toMatchObject({ code: 'stale-head' });
    const lock = join(repo, '.git', 'index.lock');
    writeFileSync(lock, 'held outside CodeKiln');
    await expect(
      repository.commitSelected('locked', { head, branch: 'main', paths: ['tracked.txt'] })
    ).rejects.toMatchObject({ code: 'git-busy' });
    expect(readFileSync(lock, 'utf8')).toBe('held outside CodeKiln');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });
});

describe('提交并推送到已确认的上游', () => {
  let remote: string;
  let head: string;

  beforeEach(() => {
    remote = join(root, 'push-target.git');
    git(root, 'init', '-q', '--bare', '-b', 'main', remote);
    for (const file of ['selected.txt', 'keep-staged.txt'])
      writeFileSync(join(repo, file), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    head = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-qu', 'origin', 'main');
    writeFileSync(join(repo, 'selected.txt'), 'chosen change\n');
    writeFileSync(join(repo, 'keep-staged.txt'), 'leave in the index\n');
    git(repo, 'add', 'keep-staged.txt');
  });

  const selection = () => ({ head, branch: 'main', paths: ['selected.txt'] });

  it('只提交勾选文件、推送到上游，非勾选的暂存和未推的标签不受影响', async () => {
    git(repo, 'tag', '-am', 'local tag', 'local-only');
    git(repo, 'config', 'push.followTags', 'true');
    const repository = await GitRepository.open(repo);
    expect(await repository.commitAndPush('selected', selection(), 'origin/main')).toEqual({
      ok: true,
    });
    expect(git(remote, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(git(remote, 'show', 'main:selected.txt')).toBe('chosen change');
    expect(git(remote, 'show', 'main:keep-staged.txt')).toBe('base');
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('keep-staged.txt');
    expect(git(remote, 'tag')).toBe('');
  });

  it('确认后的上游变化不会创建本地提交，也不会向旧目标发送', async () => {
    git(repo, 'branch', '--unset-upstream');
    const repository = await GitRepository.open(repo);
    await expect(
      repository.commitAndPush('not confirmed', selection(), 'origin/main')
    ).rejects.toMatchObject({ code: 'no-upstream' });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(remote, 'rev-parse', 'main')).toBe(head);
  });

  it('远端变动不强推；返回已完成本地提交，让用户可以只重试推送', async () => {
    const other = join(root, 'other');
    git(root, 'clone', '-q', remote, other);
    git(other, 'config', 'user.name', 'test');
    git(other, 'config', 'user.email', 'test@example.com');
    git(other, 'commit', '-qm', 'remote advanced', '--allow-empty');
    git(other, 'push', '-q');
    const repository = await GitRepository.open(repo);
    expect(
      await repository.commitAndPush('local still saved', selection(), 'origin/main')
    ).toMatchObject({
      ok: false,
      committed: true,
    });
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('local still saved');
    expect(git(remote, 'log', '-1', '--format=%s', 'main')).toBe('remote advanced');
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('keep-staged.txt');
  });
});

describe('AI 提交草稿的 Git 上下文', () => {
  it('使用勾选的磁盘差异和新文件，跳过未勾选的暂存内容及明显凭据文件', async () => {
    writeFileSync(join(repo, 'choice.txt'), 'baseline\n');
    writeFileSync(join(repo, 'skip.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    const head = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'choice.txt'), 'STALE-INDEX-CONTENT\n');
    writeFileSync(join(repo, 'skip.txt'), 'NEVER-IN-MODEL\n');
    git(repo, 'add', '.');
    writeFileSync(join(repo, 'choice.txt'), 'VISIBLE-WORKTREE-DELTA\n');
    writeFileSync(join(repo, '[new].txt'), 'NEW-FILE-CONTENT\n');
    writeFileSync(join(repo, '.env.local'), 'SENSITIVE-CONTENT-OMITTED\n');
    const indexBefore = git(repo, 'ls-files', '--stage');
    const repository = await GitRepository.open(repo);
    const context = await repository.commitMessageContext({
      head,
      branch: 'main',
      paths: ['choice.txt', '[new].txt', '.env.local'],
    });
    expect(context).toContain('+VISIBLE-WORKTREE-DELTA');
    expect(context).toContain('NEW-FILE-CONTENT');
    expect(context).not.toMatch(
      /NEVER-IN-MODEL|STALE-INDEX-CONTENT|SENSITIVE-CONTENT-OMITTED|skip\.txt/
    );
    expect(git(repo, 'ls-files', '--stage')).toBe(indexBefore);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('先拒绝过期的 HEAD 和路径，不给模型读非候选文件', async () => {
    const repository = await GitRepository.open(repo);
    await expect(
      repository.commitMessageContext({
        head: '1'.repeat(40),
        branch: 'main',
        paths: ['secret.txt'],
      })
    ).rejects.toMatchObject({ code: 'stale-head' });
    await expect(
      repository.commitMessageContext({
        head: null,
        branch: 'main',
        paths: ['../outside.txt'],
      })
    ).rejects.toMatchObject({ code: 'invalid-path' });
  });

  it('过滤内部 Swarm 工作副本 worktree，保留普通 linked worktree', async () => {
    writeFileSync(join(repo, 'seed.txt'), 'seed\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'seed');
    const swarmRoot = join(root, 'swarm-copies');
    const swarmCopy = join(swarmRoot, 'w1', 'repo');
    const userWorktree = join(root, 'user-wt');
    mkdirSync(join(swarmRoot, 'w1'), { recursive: true });
    git(repo, 'worktree', 'add', '--detach', swarmCopy, 'HEAD');
    git(repo, 'worktree', 'add', '-b', 'feat-user', userWorktree, 'HEAD');

    const repository = await GitRepository.open(repo, () => {}, {
      excludeWorktreeRoots: [swarmRoot],
    });
    const status = await repository.panelStatus();
    const paths = status.worktrees?.map((wt) => realpathSync(wt.path)) ?? [];
    expect(paths).toContain(realpathSync(repo));
    expect(paths).toContain(realpathSync(userWorktree));
    expect(paths).not.toContain(realpathSync(swarmCopy));
  });
});
