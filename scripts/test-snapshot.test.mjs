import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { capture, withSnapshot } from './test-snapshot.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'codekiln scope '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const write = (file, value) => writeFileSync(path.join(root, file), value);
  git('init', '-qb', 'main');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(path.join(root, 'src'));
  mkdirSync(path.join(root, 'node_modules'));
  write('.gitignore', 'node_modules/\n');
  write('src/a.ts', 'original');
  write('src/b.ts', 'other');
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=a@example.invalid', 'commit', '-qm', 'base');
  return { git, root, write };
}

test('默认包括暂存、未暂存、未跟踪及改名两端，保留空格和中文', (t) => {
  const { root, git, write } = fixture(t);
  git('mv', 'src/a.ts', 'src/改名 后.ts');
  write('src/b.ts', 'edit');
  write('src/untracked.ts', 'new');
  const { files } = capture(root);
  assert.deepEqual(files, ['src/a.ts', 'src/b.ts', 'src/untracked.ts', 'src/改名 后.ts']);
});

test('显式文件在 HEAD 上叠加本次内容，其他会话的半成品和后续改动都不进入副本', async (t) => {
  const { root, git, write } = fixture(t);
  write('src/a.ts', 'wanted');
  write('src/b.ts', 'not ready');
  git('add', 'src/b.ts');
  write('src/new.ts', 'new');
  const before = git('status', '--porcelain');
  const scope = capture(root, { files: ['src/a.ts', 'src/new.ts'] });
  let copy;
  await withSnapshot(scope, async (dir) => {
    copy = dir;
    assert.notEqual(dir, root);
    assert.equal(readFileSync(path.join(dir, 'src/b.ts'), 'utf8'), 'other');
    assert.equal(readFileSync(path.join(dir, 'src/new.ts'), 'utf8'), 'new');
    write('src/a.ts', 'later');
    assert.equal(readFileSync(path.join(dir, 'src/a.ts'), 'utf8'), 'wanted');
  });
  assert.equal(existsSync(copy), false);
  assert.equal(git('status', '--porcelain'), before);
  assert.equal(git('show', ':src/b.ts'), 'not ready');
});

test('部分暂存精确使用索引版本，失败后清理临时目录，不吞掉退出错误', async (t) => {
  const { root, git, write } = fixture(t);
  write('src/a.ts', 'staged');
  git('add', 'src/a.ts');
  write('src/a.ts', 'not staged');
  write('src/ignore.ts', 'no');
  const scope = capture(root, { staged: true });
  assert.deepEqual(scope.files, ['src/a.ts']);
  let copy;
  await assert.rejects(
    withSnapshot(scope, async (dir) => {
      copy = dir;
      assert.equal(readFileSync(path.join(dir, 'src/a.ts'), 'utf8'), 'staged');
      assert.equal(existsSync(path.join(dir, 'src/ignore.ts')), false);
      throw new Error('test failed');
    }),
    /test failed/
  );
  assert.equal(existsSync(copy), false);
});

test('同一 HEAD 下未跟踪、未暂存、索引内容及范围都参与指纹，文件顺序不影响复用', (t) => {
  const { root, git, write } = fixture(t);
  const initial = capture(root).key;
  write('src/new.ts', 'one');
  const first = capture(root).key;
  assert.notEqual(initial, first);
  write('src/new.ts', 'two');
  assert.notEqual(first, capture(root).key);
  const staged = () => capture(root, { staged: true }).key;
  const empty = staged();
  git('add', 'src/new.ts');
  assert.notEqual(empty, staged());
  const key = (...files) => capture(root, { files }).key;
  assert.equal(key('src/new.ts', 'src/a.ts'), key('src/a.ts', 'src/new.ts', 'src/a.ts'));
  assert.notEqual(key('src/a.ts'), key('src/new.ts'));
  write('src/a.ts', 'same name, different result');
  const changed = capture(root).key;
  write('src/a.ts', 'new content');
  assert.notEqual(changed, capture(root).key);
});

test('不接受越界、被忽略、拼错或与 --staged 混用的路径', (t) => {
  const { root } = fixture(t);
  for (const file of ['../other.ts', '.git/config', 'node_modules/x', 'src/no.ts', root, 'src']) {
    assert.throws(() => capture(root, { files: [file] }));
  }
  assert.throws(() => capture(root, { files: ['src/a.ts'], staged: true }));
});

test('已有文件新增可执行位也会带入快照', { skip: process.platform === 'win32' }, async (t) => {
  const { root } = fixture(t);
  chmodSync(path.join(root, 'src/a.ts'), 0o755);
  await withSnapshot(capture(root, { files: ['src/a.ts'] }), async (dir) => {
    assert.ok(statSync(path.join(dir, 'src/a.ts')).mode & 0o100);
  });
});
