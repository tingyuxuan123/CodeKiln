import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitTools } from './gitTools';
import { GitRepository } from './gitVersionControl';

let dir: string;
let tools: GitTools;
let repo: GitRepository;
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
const write = (data: string, file = 'a b') => writeFileSync(join(dir, file), data);
const read = () => readFileSync(join(dir, 'a b'), 'utf8');
const current = () => ({ head: git('rev-parse', 'HEAD').trim(), branch: 'main' });
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kiln-tools-'));
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, '.git', 'empty.gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  git('init', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.org');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  write('one\ntwo\nthree\n');
  git('add', '.');
  git('commit', '-m', 'first');
  repo = await GitRepository.open(dir);
  tools = new GitTools(repo);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('keeps unrelated staged changes and unselected lines out of a partial commit', async () => {
  write('other', 'other');
  git('add', 'other');
  write('one\nadded\ntwo\nthree\nlast');
  const p = await tools.inspect('a b', 'unstaged');
  expect(p.hunks).toHaveLength(2);
  await tools.act(current(), {
    kind: 'lines',
    mode: 'commit',
    message: 'add one',
    path: 'a b',
    snapshot: p.snapshot,
    lines: [0],
  });
  expect(git('show', 'HEAD:a b')).toBe('one\nadded\ntwo\nthree\n');
  expect(git('diff', '--cached', '--name-only')).toBe('other\n');
  expect(git('ls-tree', 'HEAD', 'other')).toBe('');
  expect(read()).toBe('one\nadded\ntwo\nthree\nlast');
});

it('stages and unstages exact edits, refuses stale discards and preserves final newline state', async () => {
  write('ONE\ntwo\nthree\nmore');
  const act = async (mode: 'stage' | 'unstage' | 'discard', lines: number[]) => {
    const { snapshot } = await tools.inspect('a b', mode === 'unstage' ? 'staged' : 'unstaged');
    await tools.act(current(), { kind: 'lines', mode, path: 'a b', snapshot, lines });
  };
  await act('stage', [0, 1]);
  expect(git('show', ':a b')).toBe('ONE\ntwo\nthree\n');
  await act('unstage', [0, 1]);
  expect(git('diff', '--cached')).toBe('');
  const { snapshot } = await tools.inspect('a b', 'unstaged');
  write('ONE\ntwo\nthree\nnewer');
  await expect(
    tools.act(current(), { kind: 'lines', mode: 'discard', path: 'a b', snapshot, lines: [2] })
  ).rejects.toThrow();
  expect(read()).toContain('newer');
  await act('discard', [0, 1]);
  expect(read()).toBe('one\ntwo\nthree\nnewer');
});

it('uses hashes for stashes and protects changed HEAD and occupied branches', async () => {
  const start = current();
  write('stash me');
  await tools.act(start, { kind: 'stash', message: 'test stash' });
  const { stashes } = await tools.refs();
  expect(stashes[0].name).toContain('test stash');
  await tools.act(start, { kind: 'pop', hash: stashes[0].hash });
  expect(read()).toBe('stash me');
  git('commit', '-am', 'new');
  await expect(tools.act(start, { kind: 'undo' })).rejects.toThrow();
  await expect(tools.act(current(), { kind: 'deleteBranch', name: 'main' })).rejects.toThrow();
  await tools.act(current(), { kind: 'undo' });
  expect(git('show', ':a b')).toBe('stash me');
});

it('reads topology, path filters, refs, blame and compares two revisions', async () => {
  const first = current().head;
  git('checkout', '-b', 'topic');
  write('second\n');
  git('commit', '-am', 'on topic');
  git('checkout', 'main');
  write('different', 'b');
  git('add', '.');
  git('commit', '-m', 'main changes');
  git('merge', '--no-edit', 'topic');
  const { commits } = await tools.log({ skip: 0 });
  expect(commits[0].parents).toHaveLength(2);
  expect(commits[0].refs).toContain('main');
  expect(
    (await tools.log({ skip: 0, path: 'a b', query: 'topic' })).commits.map((c) => c.subject)
  ).toEqual(['on topic']);
  expect((await tools.blame('a b', current().head)).lines[0]).toMatchObject({
    author: 'Test',
    text: 'second',
  });
  expect((await repo.commitDiff(current().head, 'a b', first)).oldText).toBe('one\ntwo\nthree\n');
  expect((await repo.commitFiles(current().head, first)).files).toHaveLength(2);
});

it('commits the confirmed index only and refuses a changed index', async () => {
  write('staged');
  git('add', '.');
  write('local');
  const snapshot = (await repo.panelStatus()).indexSnapshot;
  expect(snapshot).toMatch(/^[a-f0-9]{64}$/);
  if (!snapshot) throw new Error('missing index snapshot');
  const action = { kind: 'commitIndex' as const, message: 'index only', snapshot };
  write('unexpected', 'other');
  git('add', 'other');
  await expect(tools.act(current(), action)).rejects.toThrow();
  git('restore', '--staged', 'other');
  await tools.act(current(), action);
  expect(git('show', 'HEAD:a b')).toBe('staged');
  expect(read()).toBe('local');
});

it('publishes and pushes to a local bare remote, and rejects a stale force lease', async () => {
  const bare = join(dir, '.git', 'bare');
  git('init', '--bare', bare);
  git('remote', 'add', 'origin', bare);
  await tools.act(current(), { kind: 'publish', remote: 'origin', name: 'main' });
  const first = current().head;
  write('new');
  git('commit', '-am', 'new');
  await tools.act(current(), { kind: 'push', upstream: 'origin/main' });
  const second = current().head;
  await tools.act(current(), { kind: 'reset', mode: 'hard', hash: first });
  await expect(
    tools.act(current(), { kind: 'lease', upstream: 'origin/main', hash: first })
  ).rejects.toThrow();
  expect(git('--git-dir', bare, 'rev-parse', 'main').trim()).toBe(second);
  await tools.act(current(), { kind: 'sync', upstream: 'origin/main' });
  expect(current().head).toBe(second);
});

describe('同步面板带未提交改动拉取', () => {
  const upstream = 'origin/main';
  let bare: string;
  beforeEach(() => {
    bare = join(dir, '.git', 'remote.git');
    git('init', '--bare', '-b', 'main', bare);
    git('remote', 'add', 'origin', bare);
    git('push', '-u', 'origin', 'main');
    const peer = join(dir, '.git', 'peer');
    git('clone', bare, peer);
    writeFileSync(join(peer, 'a b'), 'ONE\ntwo\nthree\n');
    git(
      '-C',
      peer,
      '-c',
      'user.name=Peer',
      '-c',
      'user.email=peer@example.org',
      'commit',
      '-am',
      'remote'
    );
    git('-C', peer, 'push');
    write('notes', 'notes.txt');
  });

  it.each(['pullMerge', 'pullRebase'] as const)(
    '%s 自动恢复本地改动，不提交未跟踪文件',
    async (kind) => {
      write('one\ntwo\nTHREE\n');
      await tools.act(current(), { kind, upstream });
      expect(read()).toBe('ONE\ntwo\nTHREE\n');
      expect(git('show', 'HEAD:a b')).toBe('ONE\ntwo\nthree\n');
      expect(readFileSync(join(dir, 'notes.txt'), 'utf8')).toBe('notes');
      expect(git('stash', 'list')).toBe('');
    },
    30_000
  );

  it('分叉后同步只推送已提交内容，保留本地未提交改动', async () => {
    write('committed', 'local.txt');
    git('add', 'local.txt');
    git('commit', '-m', 'local');
    write('one\ntwo\nTHREE\n');
    await tools.act(current(), { kind: 'sync', upstream });
    expect(git('--git-dir', bare, 'rev-parse', 'main').trim()).toBe(current().head);
    expect(git('--git-dir', bare, 'show', 'main:local.txt')).toBe('committed');
    expect(git('--git-dir', bare, 'show', 'main:a b')).toBe('ONE\ntwo\nthree\n');
    expect(read()).toBe('ONE\ntwo\nTHREE\n');
    expect(git('ls-files', '--others', '--exclude-standard')).toBe('notes.txt\n');
  }, 30_000);

  it.each(['pullMerge', 'pullRebase', 'sync'] as const)(
    '%s 仅落后时报告恢复冲突，保留原储藏',
    async (kind) => {
      write('mine\ntwo\nthree\n');
      expect(await tools.act(current(), { kind, upstream })).toEqual({
        warning: expect.any(String),
      });
      expect(current().head).toBe(git('--git-dir', bare, 'rev-parse', 'main').trim());
      expect(read()).toContain('<<<<<<<');
      expect(git('show', 'refs/stash:a b')).toBe('mine\ntwo\nthree\n');
    },
    30_000
  );
});

it('manages tags, branches and remotes without leaking credentials', async () => {
  const start = current();
  await tools.act(start, { kind: 'tag', name: 'v1', hash: start.head });
  await tools.act(start, { kind: 'branch', name: 'new', hash: start.head });
  await tools.act(start, { kind: 'rename', name: 'new', next: 'new-name' });
  await tools.act(start, { kind: 'addRemote', name: 'example', url: 'https://example.com/r.git' });
  git('remote', 'add', 'private', 'https://name:secret@example.com/r');
  const refs = await tools.refs();
  expect(JSON.stringify(refs)).not.toContain('secret');
  expect(refs.tags[0].name).toBe('v1');
  expect(refs.branches.map((b) => b.name)).toContain('new-name');
  await tools.act(start, { kind: 'deleteTag', name: 'v1' });
  await tools.act(start, { kind: 'removeRemote', name: 'example' });
  expect(git('tag')).toBe('');
  expect(git('remote')).toBe('private\n');
});

it('resolves a conflict block, preserves surrounding lines and completes a merge', async () => {
  git('checkout', '-b', 'topic');
  write('incoming\ntwo\nthree\n');
  git('commit', '-am', 'topic');
  git('checkout', 'main');
  write('ours\ntwo\nthree\n');
  git('commit', '-am', 'local');
  await expect(
    tools.act(current(), { kind: 'merge', hash: git('rev-parse', 'topic').trim() })
  ).rejects.toThrow();
  expect((await repo.panelStatus()).operation).toBe('merge');
  const { snapshot } = await tools.inspect('a b', 'conflict');
  await tools.act(current(), { kind: 'resolve', path: 'a b', snapshot, choices: ['both'] });
  expect(read()).toBe('ours\nincoming\ntwo\nthree\n');
  expect(git('ls-files', '-u')).toBe('');
  await tools.act(current(), { kind: 'continue', operation: 'merge' });
  expect(git('rev-list', '--parents', '-1', 'HEAD').trim().split(' ')).toHaveLength(3);
});
