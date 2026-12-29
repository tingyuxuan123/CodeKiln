import { constants, existsSync, type Stats } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readlink,
  rm,
  stat,
  utimes,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { CopyBackend, CopyChanges, CopyState, FileVersion } from './backend';
import type { Git } from './git';

/**
 * Git 仓库工作副本后端：分离 HEAD 的 linked worktree + 临时索引快照树。
 * 使用 refs/enso/swarm/<id>/{base,discarded} 保活树对象，防止 GC 回收。
 *
 * Adapted from Open-Vetta Swarm git-backend (Apache-2.0).
 */

const IDENTITY = {
  GIT_AUTHOR_NAME: 'CodeKiln',
  GIT_AUTHOR_EMAIL: 'codekiln@localhost',
  GIT_COMMITTER_NAME: 'CodeKiln',
  GIT_COMMITTER_EMAIL: 'codekiln@localhost',
};

const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };
const SYMLINK = '120000';
const SUBMODULE = '160000';
const EXECUTABLE = '100755';

export interface GitRepositoryInfo {
  readonly toplevel: string;
  readonly head: string | null;
}

export async function findRepository(git: Git, dir: string): Promise<GitRepositoryInfo | null> {
  const top = await git.run(dir, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return null;
  const toplevel = resolve(top.stdout.trim());
  const head = await git.run(toplevel, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  return { toplevel, head: head.code === 0 ? head.stdout.trim() : null };
}

export async function openGitCopy(
  git: Git,
  repository: GitRepositoryInfo & { readonly head: string },
  input: {
    readonly id: string;
    readonly path: string;
    readonly cwd: string;
    readonly storage: string;
    readonly ownerId?: string;
  }
): Promise<CopyState> {
  const base = await snapshotTree(git, repository.toplevel, input.storage);
  await checkoutTree(git, repository.toplevel, input.path, repository.head, base);
  const state: CopyState = {
    version: 1,
    id: input.id,
    kind: 'git-worktree',
    coordinatorDir: repository.toplevel,
    path: input.path,
    cwd: input.cwd,
    status: 'open',
    base,
    ...(input.ownerId ? { ownerId: input.ownerId } : {}),
  };
  await keep(git, state, 'base', base);
  return state;
}

export function gitBackend(git: Git, state: CopyState, storage: string): CopyBackend {
  const repo = state.coordinatorDir;
  return {
    freezeCoordinator: () => snapshotTree(git, repo, storage),
    freezeCopy: () => snapshotTree(git, state.path, storage, state.base),
    async changed(from, to) {
      const raw = await git.ok(repo, [
        'diff-tree',
        '-r',
        '-z',
        '--raw',
        '--no-renames',
        '--no-abbrev',
        '--ignore-submodules=none',
        from,
        to,
      ]);
      return parseRawDiff(raw);
    },
    async read(frozen, relPath) {
      const entry = (
        await git.ok(repo, ['ls-tree', '-z', frozen, '--', relPath], { env: LITERAL })
      ).split('\0')[0];
      if (!entry) return null;
      const [mode, type, blob] = entry.slice(0, entry.indexOf('\t')).split(' ');
      if (type !== 'blob' || !blob || mode === SYMLINK) return null;
      const content = await git.raw(repo, ['cat-file', '--filters', `--path=${relPath}`, blob]);
      if (content.code !== 0) throw new Error(content.stderr.trim() || `cannot read ${relPath}`);
      return { content: content.stdout, executable: mode === EXECUTABLE };
    },
    async adoptBase(frozen) {
      await keep(git, state, 'base', frozen);
      return frozen;
    },
    async release() {
      // 未引用 tree 由 git GC 自动回收。
    },
    async patchBase(files) {
      const temp = await mkdtemp(join(storage, 'index-'));
      try {
        const env = { GIT_INDEX_FILE: join(temp, 'index'), ...LITERAL };
        await git.ok(repo, ['read-tree', state.base], { env });
        for (const file of files) {
          if (file.version === null) {
            await git.ok(repo, ['update-index', '--force-remove', '--', file.path], { env });
            continue;
          }
          const blob = await hashVersion(git, repo, file.path, file.version);
          const mode = file.version.executable ? EXECUTABLE : '100644';
          await git.ok(
            repo,
            ['update-index', '--add', '--cacheinfo', `${mode},${blob},${file.path}`],
            { env }
          );
        }
        const tree = (await git.ok(repo, ['write-tree'], { env })).trim();
        await keep(git, state, 'base', tree);
        return tree;
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    },
    async discard() {
      const tree = await snapshotTree(git, state.path, storage, state.base);
      const head = (await git.ok(state.path, ['rev-parse', 'HEAD'])).trim();
      const commit = await keep(git, state, 'discarded', tree, head);
      await git.ok(repo, ['worktree', 'remove', '--force', '--force', state.path]);
      return { ...state, status: 'discarded', discarded: { commit, head } };
    },
    async restore() {
      if (!state.discarded) throw new Error(`Working copy ${state.id} has no snapshot`);
      await checkoutTree(
        git,
        repo,
        state.path,
        state.discarded.head,
        `${state.discarded.commit}^{tree}`
      );
      await git.run(repo, ['update-ref', '-d', refOf(state, 'discarded')]);
      const { discarded: _, ...rest } = state;
      return { ...rest, status: 'open' };
    },
    async remove() {
      if (existsSync(state.path)) {
        await git.run(repo, ['worktree', 'remove', '--force', '--force', state.path]);
      }
      await git.run(repo, ['worktree', 'prune']);
      const refs = await git.run(repo, [
        'for-each-ref',
        '--format=%(refname)',
        `refs/enso/swarm/${state.id}/`,
      ]);
      for (const ref of refs.stdout.split('\n').filter(Boolean)) {
        await git.run(repo, ['update-ref', '-d', ref]);
      }
    },
  };
}

async function checkoutTree(
  git: Git,
  repo: string,
  targetPath: string,
  head: string,
  tree: string
): Promise<void> {
  await git.ok(repo, ['worktree', 'add', '--detach', '--no-checkout', targetPath, head]);
  try {
    await git.ok(targetPath, ['read-tree', '-u', '--reset', tree]);
    await git.ok(targetPath, ['reset', '-q']);
  } catch (error) {
    await git.run(repo, ['worktree', 'remove', '--force', '--force', targetPath]);
    throw error;
  }
}

function refOf(state: CopyState, name: 'base' | 'discarded'): string {
  return `refs/enso/swarm/${state.id}/${name}`;
}

async function keep(
  git: Git,
  state: CopyState,
  name: 'base' | 'discarded',
  tree: string,
  parent?: string
): Promise<string> {
  const args = [
    'commit-tree',
    tree,
    ...(parent ? ['-p', parent] : []),
    '-m',
    `CodeKiln working copy ${state.id} ${name}`,
  ];
  const commit = (await git.ok(state.coordinatorDir, args, { env: IDENTITY })).trim();
  await git.ok(state.coordinatorDir, ['update-ref', refOf(state, name), commit]);
  return commit;
}

async function hashVersion(
  git: Git,
  repo: string,
  relPath: string,
  version: FileVersion
): Promise<string> {
  return (
    await git.ok(repo, ['hash-object', '-w', `--path=${relPath}`, '--stdin'], {
      input: version.content,
    })
  ).trim();
}

async function snapshotTree(
  git: Git,
  checkout: string,
  storage: string,
  workerBase?: string
): Promise<string> {
  await mkdir(storage, { recursive: true });
  const temp = await mkdtemp(join(storage, 'index-'));
  try {
    const index = join(temp, 'index');
    const realIndex = resolve(
      checkout,
      (await git.ok(checkout, ['rev-parse', '--git-path', 'index'])).trim()
    );
    if (existsSync(realIndex)) {
      await copyFile(realIndex, index);
      const { atime, mtime } = await stat(realIndex);
      await utimes(index, atime, mtime);
    }
    const env = { GIT_INDEX_FILE: index };
    await git.ok(checkout, ['add', '-A'], { env });
    if (workerBase) await includeIgnoredWorkerLinks(git, checkout, env, workerBase);
    return (await git.ok(checkout, ['write-tree'], { env })).trim();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/** 仅补工蜂副本的链接。主目录未跟踪的忽略项仍然不会被带进副本。 */
async function includeIgnoredWorkerLinks(
  git: Git,
  checkout: string,
  env: NodeJS.ProcessEnv,
  base: string
): Promise<void> {
  const [ignored, deleted] = await Promise.all([
    // --directory 折叠整棵忽略目录，不为寻找新链接递归扫描 node_modules 等产物。
    git.ok(
      checkout,
      ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'],
      { env }
    ),
    // checkout 后索引 reset 到 HEAD。基准中强制暂存的链接即便在忽略目录内也要逐个核对。
    git.ok(
      checkout,
      [
        'diff-index',
        '--cached',
        '-z',
        '--raw',
        '--diff-filter=D',
        '--no-renames',
        '--no-abbrev',
        base,
      ],
      { env }
    ),
  ]);
  const candidates = new Map<string, string | undefined>();
  for (const path of ignored.split('\0')) {
    if (path) candidates.set(path.replace(/\/$/, ''), undefined);
  }
  for (const [path, header] of parseRawDiff(deleted).unsupported) {
    if (header.startsWith(`:${SYMLINK} `)) candidates.set(path, header.split(' ')[2]);
  }

  let placeholders: boolean | undefined;
  const entries: string[] = [];
  for (const [path, original] of candidates) {
    const info = await linkCandidate(checkout, path);
    if (!info) continue;
    let blob: string;
    const target = join(checkout, path);
    if (info.isSymbolicLink()) {
      // 不用 add -f：只允许 readlink 得到的链接文本进入对象库，不读取链接指向的内容。
      const input = await readlink(target, { encoding: 'buffer' });
      blob = (await git.ok(checkout, ['hash-object', '-w', '--stdin'], { input })).trim();
    } else if (original && info.isFile()) {
      placeholders ??=
        (await git.run(checkout, ['config', '--bool', 'core.symlinks'])).stdout.trim() === 'false';
      if (!placeholders || !(await matchesLinkPlaceholder(git, checkout, original, target, info)))
        continue;
      blob = original;
    } else continue;
    entries.push(`${SYMLINK} ${blob}\t${path}\0`);
  }
  if (entries.length)
    await git.ok(checkout, ['update-index', '-z', '--index-info'], {
      env,
      input: Buffer.from(entries.join('')),
    });
}

async function linkCandidate(root: string, path: string): Promise<Stats | undefined> {
  let current = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (index === parts.length - 1) return info;
    if (!info?.isDirectory()) return undefined;
  }
}

/** core.symlinks=false 用普通文件表示链接。仅原路径内容仍与原链接完全一致时沿用已有对象。 */
async function matchesLinkPlaceholder(
  git: Git,
  checkout: string,
  original: string,
  target: string,
  info: Stats
): Promise<boolean> {
  const link = await git.raw(checkout, ['cat-file', 'blob', original]);
  if (link.code !== 0 || link.stdout.length !== info.size) return false;
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await file.stat();
    return (
      current.isFile() &&
      current.dev === info.dev &&
      current.ino === info.ino &&
      (await file.readFile()).equals(link.stdout)
    );
  } finally {
    await file.close();
  }
}

function parseRawDiff(raw: string): CopyChanges {
  const fields = raw.split('\0');
  const files: string[] = [];
  const unsupported = new Map<string, string>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const header = fields[index] ?? '';
    const [before, after] = header.replace(/^:/, '').split(' ');
    const filePath = fields[index + 1];
    if (!filePath) continue;
    // 两端都要看：链接改常规文件或删除时新 mode 已不再是链接。头中含两侧 mode 和对象 ID。
    if ([before, after].some((mode) => mode === SYMLINK || mode === SUBMODULE)) {
      unsupported.set(filePath, header);
    } else files.push(filePath);
  }
  return { files, unsupported };
}
