import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const split = (value) => value.split('\0').filter(Boolean);
const git = (cwd, args, options) =>
  execFileSync('git', ['--no-optional-locks', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });

function validate(file) {
  if (
    path.isAbsolute(file) ||
    file.includes('\\') ||
    file
      .split('/')
      .some((s) => !s || s === '.' || s === '..' || s === '.git' || s === 'node_modules')
  ) {
    throw new Error(`需要仓库内的文件路径：${file}`);
  }
}

/** 只取 HEAD / 索引里 Git 已识别的文件；未暂存内容按字节固定，不能仅用 HEAD 复用结果。 */
export function capture(root, { staged = false, files = [] } = {}) {
  if (staged && files.length) throw new Error('--staged 不能与文件列表混用');
  root = realpathSync(root);
  const head = git(root, ['rev-parse', '--verify', 'HEAD']).trim();
  const index = git(root, staged ? ['ls-files', '-s', '-z'] : ['ls-tree', '-rz', head]);
  const paths = new Set();
  for (const record of split(index)) {
    const tab = record.indexOf('\t');
    const file = record.slice(tab + 1);
    validate(file);
    if (!/^100(644|755) /.test(record) || (staged && !record.slice(0, tab).endsWith(' 0'))) {
      throw new Error(`隔离测试不接受链接、子模块或冲突文件：${file}`);
    }
    paths.add(file);
  }
  // 不启用 rename 检测：旧路径的消费者不能因重命名而漏测。
  const changed = new Set(
    split(
      git(root, [
        'diff',
        '--no-renames',
        '--name-only',
        '-z',
        ...(staged ? ['--cached'] : []),
        head,
        '--',
      ])
    )
  );
  if (!staged) {
    for (const file of split(git(root, ['ls-files', '-zo', '--exclude-standard'])))
      changed.add(file);
  }
  const selected = files.length
    ? [...new Set(files.map((s) => s.replaceAll(path.sep, '/').replace(/^\.\//, '')))].sort()
    : [...changed].sort();
  const hash = createHash('sha256')
    .update(JSON.stringify([head, staged, selected]))
    .update(index);
  const overlay = new Map();
  if (!staged) {
    for (const file of selected) {
      validate(file);
      if (!paths.has(file) && !changed.has(file)) throw new Error(`未找到 Git 可见文件：${file}`);
      const target = path.join(root, file);
      const stat = lstatSync(target, { throwIfNoEntry: false });
      if (!stat) {
        paths.delete(file);
        overlay.set(file, null);
        hash.update('deleted');
        continue;
      }
      if (!stat.isFile() || realpathSync(target) !== target)
        throw new Error(`只接受普通文件：${file}`);
      const content = readFileSync(target);
      hash.update(`${stat.mode}:${content.length}:`).update(content);
      paths.add(file);
      overlay.set(file, { content, mode: stat.mode });
    }
  }
  return { root, index, paths, overlay, files: selected, key: hash.digest('hex') };
}

/** 在私有索引上导出源码，复用已安装依赖，不 checkout、stash 或暂存用户的工作树。 */
export async function withSnapshot({ root, index, overlay }, run) {
  const temp = mkdtempSync(path.join(realpathSync(tmpdir()), 'ck-tests-'));
  const dir = path.join(temp, 'repo');
  try {
    mkdirSync(dir);
    const env = { ...process.env, GIT_INDEX_FILE: path.join(temp, 'index') };
    git(root, ['update-index', '-z', '--index-info'], { env, input: index });
    git(root, ['checkout-index', '--all', `--prefix=${dir.replaceAll(path.sep, '/')}/`], { env });
    for (const [file, data] of overlay) {
      const target = path.join(dir, file);
      if (!data) rmSync(target, { force: true });
      else {
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, data.content);
        if (process.platform !== 'win32') chmodSync(target, data.mode & 0o777);
      }
    }
    for (const modules of ['node_modules', 'packages/remote/node_modules']) {
      const source = path.join(root, modules);
      if (existsSync(source) && existsSync(path.dirname(path.join(dir, modules)))) {
        symlinkSync(source, path.join(dir, modules), 'junction');
      }
    }
    return await run(dir);
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
