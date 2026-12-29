import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSwarmWorkingCopyPath, resolveSystemGit, WorkingCopyService } from './index';
import * as writePlan from './writePlan';

const CONFLICT_MARKER = /^(?:<{7} working-copy|>{7} coordinator)$/m;
// 真实 Git 多轮快照、同步和重试在并行运行整仓检查时可能超过 Vitest 默认 5 秒。
const MULTI_ROUND_GIT_TIMEOUT = 15_000;

function runGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

// Windows 无须创建文件链接的权限：使用 Git 的 core.symlinks=false 工作树表示，索引仍为 120000。
function addGitLink(cwd: string, name: string, target: string): void {
  if (process.platform !== 'win32') {
    symlinkSync(target, path.join(cwd, name));
    return;
  }
  runGit(cwd, 'config', 'core.symlinks', 'false');
  writeFileSync(path.join(cwd, name), target);
  const blob = runGit(cwd, 'hash-object', '-w', name);
  runGit(cwd, 'update-index', '--add', '--cacheinfo', `120000,${blob},${name}`);
}

function gitLinkTarget(file: string): string {
  return process.platform === 'win32' ? readFileSync(file, 'utf8') : readlinkSync(file);
}

function expectUnstored(cwd: string, file: string): void {
  const oid = runGit(cwd, 'hash-object', '--no-filters', file);
  const object = execFileSync('git', ['cat-file', '--batch-check'], {
    cwd,
    input: `${oid}\n`,
    encoding: 'utf8',
  });
  expect(object.trim()).toBe(`${oid} missing`);
}

function assertNoConflictMarkers(dir: string): void {
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const buf = readFileSync(full);
        if (!buf.subarray(0, 8000).includes(0)) {
          expect(
            CONFLICT_MARKER.test(buf.toString('utf8')),
            `conflict marker leaked in ${full}`
          ).toBe(false);
        }
      }
    }
  };
  walk(dir);
}

describe('WorkingCopyService (git backend)', () => {
  let tmp: string;
  let repo: string;
  let root: string;
  let service: WorkingCopyService;

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'enso-wc-git-')));
    repo = path.join(tmp, 'repo');
    root = path.join(tmp, 'copies');
    mkdirSync(repo, { recursive: true });
    runGit(repo, 'init');
    runGit(repo, 'config', 'core.autocrlf', 'false');
    writeFileSync(path.join(repo, 'a.txt'), 'line1\nline2\nline3\n');
    writeFileSync(path.join(repo, 'b.txt'), 'hello\n');
    runGit(repo, 'add', '-A');
    runGit(repo, 'commit', '-m', 'initial');

    service = new WorkingCopyService({
      root,
      resolveGit: resolveSystemGit,
    });
  });

  afterEach(() => {
    assertNoConflictMarkers(repo);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('opens a detached git worktree carrying uncommitted and untracked coordinator changes', async () => {
    writeFileSync(path.join(repo, 'a.txt'), 'line1-dirty\nline2\nline3\n');
    writeFileSync(path.join(repo, 'untracked.txt'), 'draft\n');

    const opened = await service.open({ id: 'w1', dir: repo, ownerId: 'conv-1' });
    expect(opened.kind).toBe('copy');
    if (opened.kind !== 'copy') return;

    expect(opened.copy.kind).toBe('git-worktree');
    expect(opened.copy.status).toBe('open');
    expect(readFileSync(path.join(opened.copy.cwd, 'a.txt'), 'utf8')).toBe(
      'line1-dirty\nline2\nline3\n'
    );
    expect(readFileSync(path.join(opened.copy.cwd, 'untracked.txt'), 'utf8')).toBe('draft\n');
    expect(isSwarmWorkingCopyPath(opened.copy.path, root)).toBe(true);
    expect(isSwarmWorkingCopyPath(repo, root)).toBe(false);

    // Freshly opened copy has zero pending changes to land.
    const measure = await service.measure('w1');
    expect(measure.files).toBe(0);
  });

  it('syncs non-conflicting changes, lands cleanly without touching git index, and supports undo', async () => {
    const opened = await service.open({ id: 'w1', dir: repo, ownerId: 'conv-1' });
    expect(opened.kind).toBe('copy');
    if (opened.kind !== 'copy') return;

    // Worker edits a.txt; coordinator edits b.txt independently.
    writeFileSync(path.join(opened.copy.cwd, 'a.txt'), 'line1\nline2-worker\nline3\n');
    writeFileSync(path.join(opened.copy.cwd, 'new.txt'), 'created-by-worker\n');
    writeFileSync(path.join(repo, 'b.txt'), 'hello-coordinator\n');

    const beforeMeasure = await service.measure('w1');
    expect(beforeMeasure.files).toBe(2);

    const landed = await service.land('w1');
    expect(landed.status).toBe('landed');
    if (landed.status !== 'landed') return;
    expect(landed.files).toEqual(['a.txt', 'new.txt']);
    expect(landed.sourceHash).toBe(beforeMeasure.hash);
    expect(landed.landingId).toBeTruthy();

    // Coordinator gets worker changes as unstaged working tree edits; b.txt preserved.
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('line1\nline2-worker\nline3\n');
    expect(readFileSync(path.join(repo, 'new.txt'), 'utf8')).toBe('created-by-worker\n');
    expect(readFileSync(path.join(repo, 'b.txt'), 'utf8')).toBe('hello-coordinator\n');
    // Git index stays untouched (nothing staged).
    expect(runGit(repo, 'diff', '--cached', '--name-only')).toBe('');

    // Landing diff preview is readable.
    const diff = await service.readLandingFileDiff('w1', landed.landingId!, 'a.txt');
    expect(diff).toEqual({
      before: 'line1\nline2\nline3\n',
      after: 'line1\nline2-worker\nline3\n',
      binary: false,
    });

    // After landing, copy measure is clean.
    expect((await service.measure('w1')).files).toBe(0);

    // Undo restores coordinator files while copy keeps its changes ready to re-land.
    const undone = await service.undo('w1', landed.landingId!);
    expect(undone).toEqual({ status: 'undone', files: ['a.txt', 'new.txt'] });
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('line1\nline2\nline3\n');
    expect(existsSync(path.join(repo, 'new.txt'))).toBe(false);
    expect((await service.measure('w1')).files).toBe(2);
  });

  it(
    'land 和 mergeBack 返回实际落地的版本哈希，三方合并后不能沿用旧验收',
    async () => {
      const opened = await service.open({ id: 'w1', dir: repo });
      if (opened.kind !== 'copy') throw new Error('expected copy');
      writeFileSync(path.join(opened.copy.cwd, 'a.txt'), 'worker\nline2\nline3\n');
      const verified = await service.measure('w1');
      writeFileSync(path.join(repo, 'a.txt'), 'line1\nline2\ncoordinator\n');
      const landed = await service.land('w1');
      if (landed.status !== 'landed' || !landed.landingId) throw new Error('expected landed');
      expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('worker\nline2\ncoordinator\n');
      expect(landed.sourceHash).not.toBe(verified.hash);
      expect((await service.undo('w1', landed.landingId)).status).toBe('undone');
      const merged = await service.measure('w1');
      expect(landed.sourceHash).toBe(merged.hash);
      expect(await service.mergeBack('w1')).toMatchObject({
        status: 'landed',
        sourceHash: merged.hash,
      });
      const clean = await service.measure('w1');
      expect(await service.land('w1')).toMatchObject({
        status: 'landed',
        files: [],
        sourceHash: clean.hash,
      });
    },
    MULTI_ROUND_GIT_TIMEOUT
  );

  it('guards undo when coordinator edited landed file unless force is true', async () => {
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    writeFileSync(path.join(opened.copy.cwd, 'a.txt'), 'worker-v1\n');
    const landed = await service.land('w1');
    if (landed.status !== 'landed' || !landed.landingId) throw new Error('expected landed');

    writeFileSync(path.join(repo, 'a.txt'), 'manual-user-edit\n');
    expect(await service.undo('w1', landed.landingId)).toEqual({
      status: 'changed',
      files: ['a.txt'],
    });
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('manual-user-edit\n');

    expect(await service.undo('w1', landed.landingId, { force: true })).toEqual({
      status: 'undone',
      files: ['a.txt'],
    });
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('line1\nline2\nline3\n');
  });

  it('keeps text conflicts in copy, blocks mergeBack until resolved, and never leaks markers to coordinator', async () => {
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');

    writeFileSync(path.join(opened.copy.cwd, 'b.txt'), 'worker-change\n');
    writeFileSync(path.join(repo, 'b.txt'), 'coordinator-change\n');

    const firstLand = await service.land('w1');
    expect(firstLand).toEqual({
      status: 'conflicted',
      conflicts: [{ path: 'b.txt', kind: 'text' }],
    });
    // Coordinator directory untouched and clean of markers.
    expect(readFileSync(path.join(repo, 'b.txt'), 'utf8')).toBe('coordinator-change\n');
    assertNoConflictMarkers(repo);

    // Copy contains our labeled markers; mergeBack refuses while markers remain.
    const copyContent = readFileSync(path.join(opened.copy.cwd, 'b.txt'), 'utf8');
    expect(copyContent).toContain('<<<<<<< working-copy');
    expect(copyContent).toContain('>>>>>>> coordinator');
    expect(await service.mergeBack('w1')).toEqual({
      status: 'conflicted',
      conflicts: [{ path: 'b.txt', kind: 'text' }],
    });

    // Worker resolves conflict, then mergeBack succeeds cleanly.
    writeFileSync(path.join(opened.copy.cwd, 'b.txt'), 'resolved-both\n');
    const resolved = await service.land('w1');
    expect(resolved.status).toBe('landed');
    expect(readFileSync(path.join(repo, 'b.txt'), 'utf8')).toBe('resolved-both\n');
  });

  it(
    '主目录被忽略的本地文件不在快照里，工蜂取消忽略并新增同名文件时整批拒绝落地',
    async () => {
      writeFileSync(path.join(repo, '.gitignore'), 'local.json\n');
      writeFileSync(path.join(repo, 'local.json'), 'user-only');
      const opened = await service.open({ id: 'w1', dir: repo });
      if (opened.kind !== 'copy') throw new Error('expected copy');
      expect(existsSync(path.join(opened.copy.cwd, 'local.json'))).toBe(false);
      writeFileSync(path.join(opened.copy.cwd, '.gitignore'), '');
      writeFileSync(path.join(opened.copy.cwd, 'a.txt'), 'other change');
      writeFileSync(path.join(opened.copy.cwd, 'local.json'), 'worker');

      const blocked = await service.land('w1');
      expect(readFileSync(path.join(repo, 'local.json'), 'utf8')).toBe('user-only');
      expect(readFileSync(path.join(repo, '.gitignore'), 'utf8')).toBe('local.json\n');
      expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('line1\nline2\nline3\n');
      expect(blocked).toMatchObject({
        status: 'conflicted',
        conflicts: [{ path: 'local.json', kind: 'obstructed' }],
      });
      expect(await service.mergeBack('w1')).toEqual(blocked);
      expect((await service.measure('w1')).files).toBe(3);
      expect(existsSync(path.join(root, 'w1', 'landings'))).toBe(false);

      rmSync(path.join(opened.copy.cwd, 'local.json'));
      const landed = await service.land('w1');
      if (landed.status !== 'landed' || !landed.landingId) throw new Error('expected landed');
      expect((await service.undo('w1', landed.landingId)).status).toBe('undone');
      expect(readFileSync(path.join(repo, 'local.json'), 'utf8')).toBe('user-only');
    },
    MULTI_ROUND_GIT_TIMEOUT
  );

  it('主目录中被忽略的父路径为链接时，落地不能写穿链接或先改其它文件', async () => {
    const outside = path.join(tmp, 'outside');
    mkdirSync(outside);
    symlinkSync(
      outside,
      path.join(repo, 'local'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    writeFileSync(path.join(repo, '.gitignore'), 'local\n');
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    writeFileSync(path.join(opened.copy.cwd, '.gitignore'), '');
    mkdirSync(path.join(opened.copy.cwd, 'local'));
    writeFileSync(path.join(opened.copy.cwd, 'local', 'new.txt'), 'worker');
    const blocked = await service.land('w1');
    expect(existsSync(path.join(outside, 'new.txt'))).toBe(false);
    expect(readFileSync(path.join(repo, '.gitignore'), 'utf8')).toBe('local\n');
    expect(blocked).toMatchObject({
      status: 'conflicted',
      conflicts: [{ path: 'local/new.txt', kind: 'obstructed' }],
    });
  });

  it(
    'handles binary conflicts via aside/ without overwriting coordinator',
    async () => {
      writeFileSync(path.join(repo, 'img.bin'), Buffer.from([0, 1, 2, 3]));
      runGit(repo, 'add', 'img.bin');
      runGit(repo, 'commit', '-m', 'add bin');

      const opened = await service.open({ id: 'w1', dir: repo });
      if (opened.kind !== 'copy') throw new Error('expected copy');

      const workerBin = Buffer.from([0, 9, 9, 9]);
      const coordBin = Buffer.from([0, 5, 5, 5]);
      writeFileSync(path.join(opened.copy.cwd, 'img.bin'), workerBin);
      writeFileSync(path.join(repo, 'img.bin'), coordBin);

      const synced = await service.sync('w1');
      expect(synced.status).toBe('conflicted');
      if (synced.status !== 'conflicted') return;
      expect(synced.conflicts).toHaveLength(1);
      const conflict = synced.conflicts[0]!;
      expect(conflict.kind).toBe('whole-file');
      if (conflict.kind !== 'whole-file') return;
      expect(conflict.copyVersion).toBeTruthy();
      expect(readFileSync(conflict.copyVersion!)).toEqual(workerBin);
      // Copy now holds coordinator version safely until worker chooses.
      expect(readFileSync(path.join(opened.copy.cwd, 'img.bin'))).toEqual(coordBin);

      const restarted = new WorkingCopyService({ root, resolveGit: resolveSystemGit });
      expect(await restarted.land('w1')).toEqual(synced);
      expect(await restarted.mergeBack('w1')).toEqual(synced);
      expect((await restarted.measure('w1')).files).toBe(1);
      expect(await restarted.prune(0)).toEqual([]);
      expect(readFileSync(conflict.copyVersion!)).toEqual(workerBin);
      expect(readFileSync(path.join(repo, 'img.bin'))).toEqual(coordBin);

      writeFileSync(path.join(opened.copy.cwd, 'img.bin'), readFileSync(conflict.copyVersion!));
      expect((await restarted.measure('w1')).files).toBe(1);
      expect((await restarted.land('w1')).status).toBe('landed');
      expect(readFileSync(path.join(repo, 'img.bin'))).toEqual(workerBin);
      expect((await restarted.measure('w1')).files).toBe(0);
      expect((await restarted.sync('w1')).status).toBe('synced');
    },
    MULTI_ROUND_GIT_TIMEOUT
  );

  it.each(['worker', 'coordinator'])(
    '%s 删除而另一方修改：重启后仍需工蜂明确处理',
    async (deletedBy) => {
      const opened = await service.open({ id: 'w1', dir: repo });
      if (opened.kind !== 'copy') throw new Error('expected copy');
      const worker = path.join(opened.copy.cwd, 'b.txt');
      const main = path.join(repo, 'b.txt');
      const workerDeleted = deletedBy === 'worker';
      rmSync(workerDeleted ? worker : main);
      writeFileSync(workerDeleted ? main : worker, 'changed');
      const first = await service.land('w1');
      expect(first).toMatchObject({
        status: 'conflicted',
        conflicts: [
          {
            path: 'b.txt',
            kind: 'whole-file',
            copyVersion: workerDeleted ? null : expect.any(String),
          },
        ],
      });

      const restarted = new WorkingCopyService({ root, resolveGit: resolveSystemGit });
      expect((await restarted.measure('w1')).files).toBe(1);
      expect(await restarted.sync('w1')).toEqual(first);
      expect(await restarted.land('w1')).toEqual(first);
      expect(existsSync(main)).toBe(workerDeleted);
      if (workerDeleted) rmSync(worker);
      else writeFileSync(worker, 'new resolution');
      expect((await restarted.mergeBack('w1')).status).toBe('landed');
      expect((await restarted.measure('w1')).files).toBe(0);
      if (workerDeleted) expect(existsSync(main)).toBe(false);
      else expect(readFileSync(main, 'utf8')).toBe('new resolution');
    },
    MULTI_ROUND_GIT_TIMEOUT
  );

  it(
    '忽略未跟踪的冲突文件不能冒充工蜂选择删除',
    async () => {
      const opened = await service.open({ id: 'w1', dir: repo });
      if (opened.kind !== 'copy') throw new Error('expected copy');
      writeFileSync(path.join(opened.copy.cwd, 'pic.bin'), Buffer.from([0, 1]));
      writeFileSync(path.join(repo, 'pic.bin'), Buffer.from([0, 2]));
      const first = await service.land('w1');
      expect(first.status).toBe('conflicted');
      const ignore = path.join(opened.copy.cwd, '.gitignore');
      writeFileSync(ignore, 'pic.bin\n');
      expect((await service.land('w1')).status).toBe('conflicted');
      expect(readFileSync(path.join(repo, 'pic.bin'))).toEqual(Buffer.from([0, 2]));
      expect(existsSync(path.join(repo, '.gitignore'))).toBe(false);
      rmSync(ignore);
      expect(await service.mergeBack('w1')).toEqual(first);
    },
    MULTI_ROUND_GIT_TIMEOUT
  );

  it('returns retry on mergeBack if coordinator modifies target file after sync', async () => {
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    writeFileSync(path.join(opened.copy.cwd, 'a.txt'), 'worker-edit\n');
    expect((await service.sync('w1')).status).toBe('synced');

    // User modifies same file between sync and mergeBack.
    writeFileSync(path.join(repo, 'a.txt'), 'user-raced-edit\n');
    expect(await service.mergeBack('w1')).toEqual({
      status: 'retry',
      files: ['a.txt'],
    });
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('user-raced-edit\n');
  });

  it('supports discard snapshot, restore to original path, and forgetByOwner ref cleanup', async () => {
    const opened = await service.open({ id: 'w1', dir: repo, ownerId: 'conv-owner' });
    const other = await service.open({ id: 'w2', dir: repo, ownerId: 'conv-other' });
    if (opened.kind !== 'copy' || other.kind !== 'copy') throw new Error('expected copies');

    writeFileSync(path.join(opened.copy.cwd, 'a.txt'), 'discarded-work\n');
    const discarded = await service.discard('w1');
    expect(discarded.status).toBe('discarded');
    expect(existsSync(opened.copy.path)).toBe(false);

    const restored = await service.restore('w1');
    expect(restored.status).toBe('open');
    expect(restored.path).toBe(opened.copy.path);
    expect(readFileSync(path.join(restored.cwd, 'a.txt'), 'utf8')).toBe('discarded-work\n');

    const landed = await service.land('w1');
    expect(landed.status).toBe('landed');
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('discarded-work\n');

    await service.forgetByOwner('conv-owner');
    expect(await service.get('w1')).toBeUndefined();
    expect(await service.get('w2')).toBeDefined();
    expect(runGit(repo, 'for-each-ref', 'refs/enso/swarm/w1/')).toBe('');
    expect(runGit(repo, 'for-each-ref', 'refs/enso/swarm/w2/')).not.toBe('');
  });

  it('returns use-claims on unborn repository, unavailable git, and copies-inside-directory', async () => {
    const unborn = path.join(tmp, 'unborn');
    mkdirSync(unborn);
    runGit(unborn, 'init');
    expect(await service.open({ id: 'u1', dir: unborn })).toEqual({
      kind: 'use-claims',
      reason: 'unborn-repository',
    });

    const noGit = new WorkingCopyService({ root, resolveGit: async () => null });
    expect(await noGit.open({ id: 'u2', dir: repo })).toEqual({
      kind: 'use-claims',
      reason: 'git-unavailable',
    });

    const inside = new WorkingCopyService({
      root: path.join(repo, '.swarm-copies'),
      resolveGit: resolveSystemGit,
    });
    expect(await inside.open({ id: 'u3', dir: repo })).toEqual({
      kind: 'use-claims',
      reason: 'copies-inside-directory',
    });
  });

  it('新增符号链接不会变成零成果：阻止同步、落地和清理，混合改动也不部分应用', async () => {
    writeFileSync(path.join(repo, 'README.md'), 'guide');
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const worker = opened.copy.cwd;
    const link = path.join(worker, 'docs.md');
    addGitLink(worker, 'docs.md', 'README.md');
    const measure = await service.measure('w1');
    expect(measure.files).toBe(1);
    const blocked = { status: 'conflicted', conflicts: [{ path: 'docs.md', kind: 'unsupported' }] };
    expect(await service.land('w1')).toEqual(blocked);
    expect(await service.sync('w1')).toEqual(blocked);
    expect(await service.mergeBack('w1')).toEqual(blocked);
    expect(await service.prune(0)).toEqual([]);
    expect(gitLinkTarget(link)).toBe('README.md');
    rmSync(link);
    addGitLink(worker, 'docs.md', 'a.txt');
    expect((await service.measure('w1')).hash).not.toBe(measure.hash);
    writeFileSync(path.join(worker, 'b.txt'), 'worker edit');
    expect((await service.measure('w1')).files).toBe(2);
    expect(await service.land('w1')).toEqual(blocked);
    expect(readFileSync(path.join(repo, 'b.txt'), 'utf8')).toBe('hello\n');
    expect(existsSync(path.join(repo, 'docs.md'))).toBe(false);
    rmSync(link);
    expect(await service.land('w1')).toMatchObject({ status: 'landed', files: ['b.txt'] });
  });

  it('忽略规则下的工蜂新链接仍阻止清理，不收录普通忽略文件或扫描忽略的依赖目录', async () => {
    writeFileSync(path.join(repo, '.gitignore'), 'docs.md\n*.secret\nnode_modules/\n');
    writeFileSync(path.join(repo, 'local.secret'), `coordinator ${tmp}`);
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const worker = opened.copy.cwd;
    expect(existsSync(path.join(worker, 'local.secret'))).toBe(false);
    writeFileSync(path.join(worker, 'worker.secret'), `private ${tmp}`);
    mkdirSync(path.join(worker, 'node_modules'));
    const kind = process.platform === 'win32' ? 'junction' : 'file';
    const target = process.platform === 'win32' ? repo : 'worker.secret';
    symlinkSync(target, path.join(worker, 'node_modules', 'generated'), kind);
    expect((await service.measure('w1')).files).toBe(0);
    const link = path.join(worker, 'docs.md');
    symlinkSync(target, link, kind);
    expect((await service.measure('w1')).files).toBe(1);
    const blocked = { status: 'conflicted', conflicts: [{ path: 'docs.md', kind: 'unsupported' }] };
    expect(await service.land('w1')).toEqual(blocked);
    expect(await service.mergeBack('w1')).toEqual(blocked);
    expect(await service.prune(0)).toEqual([]);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(runGit(worker, 'diff', '--cached', '--name-only')).toBe('');
    expectUnstored(repo, 'local.secret');
    expectUnstored(worker, 'worker.secret');
  });

  it('主目录强制暂存的忽略链接不误报删除，含被忽略目录下的已知路径', async () => {
    writeFileSync(path.join(repo, '.gitignore'), 'docs.md\nprivate/\n');
    mkdirSync(path.join(repo, 'private'));
    addGitLink(repo, 'docs.md', 'a.txt');
    addGitLink(repo, 'private/docs.md', '../a.txt');
    runGit(repo, 'add', '-f', 'docs.md', 'private/docs.md');
    const staged = runGit(repo, 'ls-files', '--stage');
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const worker = opened.copy.cwd;
    expect((await service.measure('w1')).files).toBe(0);
    writeFileSync(path.join(worker, 'b.txt'), 'worker');
    expect(await service.land('w1')).toMatchObject({ status: 'landed', files: ['b.txt'] });
    expect((await service.measure('w1')).files).toBe(0);
    expect(runGit(repo, 'ls-files', '--stage')).toBe(staged);
    expect(runGit(worker, 'diff', '--cached', '--name-only')).toBe('');
    const file = path.join(worker, 'private', 'docs.md');
    rmSync(file);
    writeFileSync(file, `ignored replacement ${tmp}`);
    expect(await service.land('w1')).toEqual({
      status: 'conflicted',
      conflicts: [{ path: 'private/docs.md', kind: 'unsupported' }],
    });
    expectUnstored(worker, 'private/docs.md');
    expect(gitLinkTarget(path.join(repo, 'private', 'docs.md'))).toBe('../a.txt');
  });

  it('core.symlinks=false 的已知忽略链接保持 Git 链接身份，不收录改写后的普通文件', async () => {
    runGit(repo, 'config', 'core.symlinks', 'false');
    writeFileSync(path.join(repo, '.gitignore'), 'docs.md\n');
    writeFileSync(path.join(repo, 'docs.md'), 'a.txt');
    const blob = runGit(repo, 'hash-object', '-w', 'docs.md');
    runGit(repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},docs.md`);
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const worker = opened.copy.cwd;
    expect((await service.measure('w1')).files).toBe(0);
    writeFileSync(path.join(worker, 'docs.md'), `not a link ${tmp}`);
    expect((await service.measure('w1')).files).toBe(1);
    expect((await service.land('w1')).status).toBe('conflicted');
    expectUnstored(worker, 'docs.md');
  });

  it('未变的符号链接不阻断普通落地，链接改常规文件或删除都必须阻断', async () => {
    addGitLink(repo, 'docs.md', 'a.txt');
    runGit(repo, 'add', 'docs.md');
    runGit(repo, 'commit', '-m', 'link');
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const worker = opened.copy.cwd;
    expect((await service.measure('w1')).files).toBe(0);
    writeFileSync(path.join(worker, 'b.txt'), 'allowed');
    expect(await service.land('w1')).toMatchObject({ status: 'landed', files: ['b.txt'] });
    const link = path.join(worker, 'docs.md');
    runGit(worker, 'rm', '--cached', '-f', '--', 'docs.md');
    rmSync(link);
    writeFileSync(link, 'regular replacement');
    const blocked = { status: 'conflicted', conflicts: [{ path: 'docs.md', kind: 'unsupported' }] };
    expect(await service.mergeBack('w1')).toEqual(blocked);
    expect((await service.measure('w1')).files).toBe(1);
    rmSync(link);
    expect(await service.land('w1')).toEqual(blocked);
    expect(gitLinkTarget(path.join(repo, 'docs.md'))).toBe('a.txt');
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('line1\nline2\nline3\n');
  });

  it('主目录新增符号链接时不推进基准或局部同步', async () => {
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    addGitLink(repo, 'docs.md', 'a.txt');
    writeFileSync(path.join(repo, 'a.txt'), 'main');
    writeFileSync(path.join(opened.copy.cwd, 'b.txt'), 'worker');
    const blocked = { status: 'conflicted', conflicts: [{ path: 'docs.md', kind: 'unsupported' }] };
    expect(await service.sync('w1')).toEqual(blocked);
    expect(await service.land('w1')).toEqual(blocked);
    expect(await service.mergeBack('w1')).toEqual(blocked);
    expect(readFileSync(path.join(opened.copy.cwd, 'a.txt'), 'utf8')).toBe('line1\nline2\nline3\n');
    expect(readFileSync(path.join(repo, 'b.txt'), 'utf8')).toBe('hello\n');
  });

  it('新增嵌套仓库产生 Git 子模块条目时也计入成果并阻断', async () => {
    const opened = await service.open({ id: 'w1', dir: repo });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const nested = path.join(opened.copy.cwd, 'nested');
    mkdirSync(nested);
    runGit(nested, 'init', '-q');
    runGit(nested, 'config', 'core.autocrlf', 'false');
    writeFileSync(path.join(nested, 'note'), 'keep me');
    runGit(nested, 'add', 'note');
    runGit(nested, 'commit', '-m', 'nested');
    expect((await service.measure('w1')).files).toBe(1);
    expect(await service.land('w1')).toEqual({
      status: 'conflicted',
      conflicts: [{ path: 'nested', kind: 'unsupported' }],
    });
    expect(await service.prune(0)).toEqual([]);
    expect(readFileSync(path.join(nested, 'note'), 'utf8')).toBe('keep me');
  });

  it('prunes idle clean or discarded copies while keeping copies with unlanded changes', async () => {
    const clean = await service.open({ id: 'clean', dir: repo });
    const dirty = await service.open({ id: 'dirty', dir: repo });
    if (clean.kind !== 'copy' || dirty.kind !== 'copy') throw new Error('expected copies');
    writeFileSync(path.join(dirty.copy.cwd, 'a.txt'), 'keep-me\n');

    const old = new Date(Date.now() - 20_000);
    utimesSync(path.join(root, 'clean', 'state.json'), old, old);
    utimesSync(path.join(root, 'dirty', 'state.json'), old, old);

    const forgotten = await service.prune(10_000);
    expect(forgotten).toEqual(['clean']);
    expect(await service.get('clean')).toBeUndefined();
    expect(await service.get('dirty')).toBeDefined();
  });
});

describe('WorkingCopyService (non-git clone backend)', () => {
  let tmp: string;
  let dir: string;
  let root: string;

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'enso-wc-clone-')));
    dir = path.join(tmp, 'docs');
    root = path.join(tmp, 'copies');
    mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    writeFileSync(path.join(dir, 'note.md'), 'hello\n');
  });

  afterEach(() => {
    assertNoConflictMarkers(dir);
    rmSync(tmp, { recursive: true, force: true });
  });

  function cloneService(): WorkingCopyService {
    return new WorkingCopyService({
      root,
      resolveGit: resolveSystemGit,
      cloneEntries: async (sources, into) => {
        for (const source of sources) {
          if (process.platform === 'win32' && lstatSync(source).isSymbolicLink()) {
            symlinkSync(readlinkSync(source), path.join(into, path.basename(source)), 'junction');
            continue;
          }
          await cp(source, path.join(into, path.basename(source)), {
            recursive: true,
            preserveTimestamps: true,
            verbatimSymlinks: true,
          });
        }
      },
    });
  }

  it('克隆仅按符号链接本身比对，改指向或换常规文件须阻断，不读写链接目标', async () => {
    const service = cloneService();
    const first = path.join(tmp, 'first');
    const second = path.join(tmp, 'second');
    mkdirSync(first);
    mkdirSync(second);
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    symlinkSync(first, path.join(dir, 'docs'), kind);
    const opened = await service.open({ id: 'c1', dir });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const worker = opened.copy.cwd;
    const link = path.join(worker, 'docs');
    writeFileSync(path.join(first, 'external'), 'untouched');
    expect((await service.measure('c1')).files).toBe(0);
    expect((await service.sync('c1')).status).toBe('synced');
    rmSync(link);
    symlinkSync(second, link, kind);
    expect((await service.measure('c1')).files).toBe(1);
    const blocked = { status: 'conflicted', conflicts: [{ path: 'docs', kind: 'unsupported' }] };
    expect(await service.land('c1')).toEqual(blocked);
    expect(await service.prune(0)).toEqual([]);
    rmSync(link);
    writeFileSync(link, 'regular');
    writeFileSync(path.join(worker, 'note.md'), 'worker');
    expect(await service.mergeBack('c1')).toEqual(blocked);
    expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('hello\n');
    expect(readFileSync(path.join(first, 'external'), 'utf8')).toBe('untouched');
  });

  it('预检后写入落地记录期间用户保存了文件，整批重验防止覆盖、删除或部分应用', async () => {
    const service = cloneService();
    writeFileSync(path.join(dir, 'del'), 'old');
    const opened = await service.open({ id: 'c1', dir });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    writeFileSync(path.join(opened.copy.cwd, 'a-first'), 'worker new');
    writeFileSync(path.join(opened.copy.cwd, 'note.md'), 'worker edit');
    rmSync(path.join(opened.copy.cwd, 'del'));
    const prepare = writePlan.prepareWrites;
    const spy = vi.spyOn(writePlan, 'prepareWrites').mockImplementation(async (...args) => {
      const plan = await prepare(...args);
      if (args[0] !== dir) return plan;
      return {
        ...plan,
        apply: async () => {
          writeFileSync(path.join(dir, 'del'), 'user saved');
          writeFileSync(path.join(dir, 'note.md'), 'user edit');
          return plan.apply();
        },
      };
    });
    try {
      const result = await service.land('c1');
      expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('user edit');
      expect(readFileSync(path.join(dir, 'del'), 'utf8')).toBe('user saved');
      expect(existsSync(path.join(dir, 'a-first'))).toBe(false);
      expect(result).toMatchObject({
        status: 'conflicted',
        conflicts: [
          { path: 'del', kind: 'obstructed' },
          { path: 'note.md', kind: 'obstructed' },
        ],
      });
      expect(readdirSync(path.join(root, 'c1', 'landings'))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([false, true])(
    '同步主目录的目录变文件，不改动工蜂无关成果；工蜂额外子项阻断=%s',
    async (blocked) => {
      const service = cloneService();
      mkdirSync(path.join(dir, 'a'));
      writeFileSync(path.join(dir, 'a', 'b'), 'original');
      const opened = await service.open({ id: 'c1', dir });
      if (opened.kind !== 'copy') throw new Error('expected copy');
      const worker = opened.copy.cwd;
      writeFileSync(path.join(worker, 'note.md'), 'worker note');
      rmSync(path.join(dir, 'a'), { recursive: true });
      writeFileSync(path.join(dir, 'a'), 'coordinator file');
      writeFileSync(path.join(dir, '0-first'), 'coordinator addition');
      if (blocked) {
        writeFileSync(path.join(worker, 'a', 'extra'), 'keep');
        await expect(service.land('c1')).resolves.toMatchObject({
          status: 'conflicted',
          conflicts: [{ path: 'a', kind: 'obstructed' }],
        });
        expect(existsSync(path.join(worker, '0-first'))).toBe(false);
        expect(readFileSync(path.join(worker, 'a', 'extra'), 'utf8')).toBe('keep');
        expect(readFileSync(path.join(worker, 'a', 'b'), 'utf8')).toBe('original');
        rmSync(path.join(worker, 'a', 'extra'));
      }
      await expect(service.land('c1')).resolves.toMatchObject({
        status: 'landed',
        files: ['note.md'],
      });
      expect(readFileSync(path.join(worker, 'a'), 'utf8')).toBe('coordinator file');
      expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('worker note');
      expect((await service.measure('c1')).files).toBe(0);
    }
  );

  it('仅逐项确认已登记整文件冲突，拒绝未知与非冲突路径；重启后保留确认，正常落地其它成果', async () => {
    const service = cloneService();
    const opened = await service.open({ id: 'c1', dir });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const worker = opened.copy.cwd;
    for (const file of ['a.bin', 'b.bin']) {
      writeFileSync(path.join(worker, file), Buffer.from([0, 1]));
      writeFileSync(path.join(dir, file), Buffer.from([0, 2]));
    }
    writeFileSync(path.join(worker, 'note.md'), 'worker note');
    const first = await service.land('c1');
    expect(first.status).toBe('conflicted');
    for (const bad of ['missing', 'note.md', '../a.bin']) {
      await expect(service.land('c1', { acceptCoordinator: ['a.bin', bad] })).rejects.toThrow();
      expect(await service.land('c1')).toEqual(first);
      expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('hello\n');
    }
    const remaining = await service.land('c1', { acceptCoordinator: ['a.bin'] });
    expect(remaining).toMatchObject({
      status: 'conflicted',
      conflicts: [{ path: 'b.bin', kind: 'whole-file' }],
    });
    const restarted = cloneService();
    expect(await restarted.land('c1')).toEqual(remaining);
    expect((await restarted.measure('c1')).files).toBe(2);
    await expect(restarted.land('c1', { acceptCoordinator: ['a.bin'] })).rejects.toThrow();
    await expect(restarted.land('c1', { acceptCoordinator: ['b.bin'] })).resolves.toMatchObject({
      status: 'landed',
      files: ['note.md'],
    });
    expect(readFileSync(path.join(dir, 'a.bin'))).toEqual(Buffer.from([0, 2]));
    expect(readFileSync(path.join(dir, 'b.bin'))).toEqual(Buffer.from([0, 2]));
    expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('worker note');
    expect((await restarted.measure('c1')).files).toBe(0);
  });

  it('克隆副本中文件改多层目录后可完整撤销，主目录若新增文件则整批拒绝', async () => {
    const service = cloneService();
    writeFileSync(path.join(dir, 'a'), 'original');
    const opened = await service.open({ id: 'c1', dir });
    if (opened.kind !== 'copy') throw new Error('expected copy');
    const a = path.join(opened.copy.cwd, 'a');
    rmSync(a);
    mkdirSync(path.join(a, 'sub'), { recursive: true });
    writeFileSync(path.join(a, 'b'), 'worker-b');
    writeFileSync(path.join(a, 'sub', 'c'), 'worker-c');
    writeFileSync(path.join(opened.copy.cwd, 'note.md'), 'worker-note');
    const landed = await service.land('c1');
    if (landed.status !== 'landed' || !landed.landingId) throw new Error('expected landed');
    const extra = path.join(dir, 'a', 'sub', 'extra');
    writeFileSync(extra, 'user');
    for (const force of [false, true]) {
      await expect(service.undo('c1', landed.landingId, { force })).resolves.toMatchObject({
        status: 'changed',
      });
      expect(readFileSync(extra, 'utf8')).toBe('user');
      expect(readFileSync(path.join(dir, 'a', 'b'), 'utf8')).toBe('worker-b');
      expect(readFileSync(path.join(dir, 'a', 'sub', 'c'), 'utf8')).toBe('worker-c');
      expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('worker-note');
    }
    rmSync(extra);
    await expect(service.undo('c1', landed.landingId)).resolves.toMatchObject({ status: 'undone' });
    expect(readFileSync(path.join(dir, 'a'), 'utf8')).toBe('original');
    expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('hello\n');
    expect((await service.measure('c1')).files).toBe(4);
    expect((await service.land('c1')).status).toBe('landed');
    expect(readFileSync(path.join(dir, 'a', 'b'), 'utf8')).toBe('worker-b');
  });

  it('clones non-git directory excluding derived directories from base, supports land/undo/discard/restore', async () => {
    const service = cloneService();
    const opened = await service.open({ id: 'c1', dir });
    expect(opened.kind).toBe('copy');
    if (opened.kind !== 'copy') return;
    expect(opened.copy.kind).toBe('clone');
    // Derived dependency directory is present in worker copy for commands...
    expect(existsSync(path.join(opened.copy.cwd, 'node_modules', 'pkg', 'index.js'))).toBe(true);
    // ...but editing inside node_modules does not count as unlanded work.
    writeFileSync(path.join(opened.copy.cwd, 'node_modules', 'pkg', 'index.js'), 'changed\n');
    expect((await service.measure('c1')).files).toBe(0);

    // Editing a real file lands and undoes cleanly.
    writeFileSync(path.join(opened.copy.cwd, 'note.md'), 'updated-doc\n');
    const landed = await service.land('c1');
    expect(landed.status).toBe('landed');
    if (landed.status !== 'landed' || !landed.landingId) return;
    expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('updated-doc\n');

    expect(await service.undo('c1', landed.landingId)).toEqual({
      status: 'undone',
      files: ['note.md'],
    });
    expect(readFileSync(path.join(dir, 'note.md'), 'utf8')).toBe('hello\n');

    await service.discard('c1');
    expect(existsSync(opened.copy.path)).toBe(false);
    const restored = await service.restore('c1');
    expect(readFileSync(path.join(restored.cwd, 'note.md'), 'utf8')).toBe('updated-doc\n');
  });

  it('falls back to use-claims on win32 non-git directory', async () => {
    const service = new WorkingCopyService({
      root,
      resolveGit: resolveSystemGit,
      platform: 'win32',
    });
    expect(await service.open({ id: 'w-win', dir })).toEqual({
      kind: 'use-claims',
      reason: 'no-cheap-clone',
    });
  });
});
