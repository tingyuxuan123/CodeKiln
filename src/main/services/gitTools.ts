import type {
  GitAction,
  GitActionRequest,
  GitAttribution,
  GitInspectRequest,
  GitLogRequest,
  GitLogRow,
  GitRefs,
} from '@shared/types/gitTools';
import { editLines, inspectLines } from './gitLines';
import {
  GitOperationError,
  type GitRepository,
  isGitCommitHash,
  validateGitPath,
} from './gitVersionControl';

const changed = () =>
  new GitOperationError(
    'stale-head',
    'The branch or latest commit changed. Refresh and review the selected files.'
  );
const cleanRequired = () => new GitOperationError('dirty', 'Commit or stash your changes first.');
function remoteDisplay(url: string) {
  if (/^https?:\/\//i.test(url) || /^ssh:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    } catch {
      return '';
    }
  }
  return /^[\w.-]+@[\w.-]+:[\w./-]+$/.test(url) ? url : '';
}

export class GitTools {
  constructor(private readonly git: GitRepository) {}
  private async text(...args: string[]) {
    return (await this.git.write(args)).toString('utf8');
  }

  async refs(): Promise<{ ok: true } & GitRefs> {
    const [refs, stashes, remotes] = await Promise.all([
      this.text(
        'for-each-ref',
        '--format=%(refname)%00%(objectname)%00%(*objectname)%00%(symref)',
        'refs/heads/',
        'refs/remotes/',
        'refs/tags/'
      ),
      this.text('stash', 'list', '--format=%H%x00%s', '--no-show-signature'),
      this.text('remote', '-v'),
    ]);
    const result: { ok: true } & GitRefs = {
      ok: true,
      branches: [],
      remoteBranches: [],
      tags: [],
      stashes: [],
      remotes: [],
    };
    for (const line of refs.trimEnd().split('\n')) {
      const [ref, oid, peeled, symbolic] = line.split('\0');
      if (!ref || symbolic) continue;
      const group = ref.startsWith('refs/heads/')
        ? result.branches
        : ref.startsWith('refs/tags/')
          ? result.tags
          : result.remoteBranches;
      group.push({ name: ref.split('/').slice(2).join('/'), hash: peeled || oid });
    }
    for (const line of stashes.split('\n')) {
      const [hash, name] = line.split('\0');
      if (isGitCommitHash(hash)) result.stashes.push({ hash, name });
    }
    for (const line of remotes.split('\n')) {
      const m = /^([\w.-]+)\t(.*) \(fetch\)$/.exec(line);
      if (m) result.remotes.push({ name: m[1], url: remoteDisplay(m[2]) });
    }
    return result;
  }

  async log(filter: GitLogRequest['filter']) {
    if (filter.path) validateGitPath(filter.path);
    const args = [
      'log',
      '--topo-order',
      '--no-show-signature',
      '--decorate=short',
      '--format=%H%x00%P%x00%an%x00%aI%x00%D%x00%B',
      '-z',
      '--fixed-strings',
      '-i',
      `--skip=${filter.skip}`,
      '--max-count=81',
    ];
    if (filter.author) args.push(`--author=${filter.author}`);
    if (filter.since) args.push(`--since=${filter.since}T00:00:00`);
    if (filter.until) args.push(`--until=${filter.until}T23:59:59`);
    let target = filter.ref;
    if (filter.query) {
      if (/^[a-f0-9]{4,64}$/i.test(filter.query)) {
        const resolved = await this.text('rev-parse', '--verify', `${filter.query}^{commit}`).catch(
          () => ''
        );
        if (isGitCommitHash(resolved.trim())) target = resolved.trim();
        else args.push(`--grep=${filter.query}`);
      } else args.push(`--grep=${filter.query}`);
    }
    if (target) args.push(target);
    else
      args.push(
        '--branches',
        '--tags',
        '--remotes',
        ...((await this.git.status()).head ? ['HEAD'] : [])
      );
    args.push('--');
    if (filter.path) args.push(filter.path);
    const fields = (await this.text(...args)).split('\0');
    const commits: GitLogRow[] = [];
    for (let i = 0; i + 5 < fields.length; i += 6) {
      const [hash, parents, author, date, refs, message] = fields.slice(i, i + 6);
      if (!isGitCommitHash(hash)) throw new Error('Invalid Git history');
      commits.push({
        hash,
        parents: parents.split(' ').filter(Boolean),
        author,
        date,
        refs: refs.replace('HEAD -> ', '').split(', ').filter(Boolean),
        message: message.trimEnd(),
        subject: message.split('\n')[0],
      });
    }
    return { ok: true as const, commits: commits.slice(0, 80), hasMore: commits.length > 80 };
  }

  async blame(file: string, hash?: string) {
    this.git.checkPath(file);
    if (!hash) this.git.workingText(file);
    const raw = await this.text('blame', '--line-porcelain', ...(hash ? [hash] : []), '--', file);
    const lines: GitAttribution[] = [];
    let oid = '',
      author = '',
      date = 0,
      subject = '';
    for (const row of raw.split('\n')) {
      if (row.startsWith('\t'))
        lines.push({
          line: lines.length + 1,
          hash: oid,
          author,
          date,
          subject,
          text: row.slice(1),
        });
      else if (row.startsWith('author ')) author = row.slice(7);
      else if (row.startsWith('author-time ')) date = Number(row.slice(12)) * 1000;
      else if (row.startsWith('summary ')) subject = row.slice(8);
      else if (/^[a-f0-9]{40,64} \d+ \d+/.test(row)) oid = row.split(' ')[0];
    }
    return { ok: true as const, lines };
  }

  async inspect(path: string, scope: GitInspectRequest['scope']) {
    return { ok: true as const, ...(await inspectLines(this.git, path, scope)).inspection };
  }

  async act(expected: GitActionRequest['expected'], action: GitAction) {
    const git = this.git;
    const active =
      action.kind === 'abort' ||
      action.kind === 'skip' ||
      action.kind === 'continue' ||
      action.kind === 'resolve';
    const status = await (active ? git.status() : git.assertWritable());
    if (status.head !== expected.head || status.branch !== expected.branch) throw changed();
    const { head, branch } = status;
    const clean = () => {
      if (status.staged.length || status.unstaged.length) throw cleanRequired();
    };
    const write = (...args: string[]) => git.write(args);
    const verifyRemote = async (name: string) => {
      if (!(await this.text('remote')).split('\n').includes(name)) throw changed();
    };
    const push = (remote: string, ref: string, options: string[] = []) =>
      write(
        '-c',
        `remote.${remote}.mirror=false`,
        'push',
        '--no-mirror',
        '--no-follow-tags',
        '--recurse-submodules=no',
        ...options,
        '--',
        remote,
        ref
      );
    switch (action.kind) {
      case 'commitIndex':
        return git.commitIndex(action.message, expected, action.snapshot);
      case 'lines':
      case 'resolve':
        return editLines(git, expected, action);
      case 'stash': {
        for (const file of action.paths ?? []) {
          git.checkPath(file);
          if (![...status.staged, ...status.unstaged].some((f) => f.path === file)) throw changed();
        }
        return write(
          'stash',
          'push',
          '--include-untracked',
          '-m',
          action.message,
          '--',
          ...(action.paths ?? [])
        );
      }
      case 'apply':
      case 'pop':
      case 'drop': {
        const list = (await this.text('stash', 'list', '--format=%H')).split('\n');
        const i = list.indexOf(action.hash);
        if (i < 0 || i !== list.lastIndexOf(action.hash)) throw changed();
        return write('stash', action.kind, `stash@{${i}}`);
      }
      case 'branch':
      case 'tag':
        await write(
          'check-ref-format',
          `refs/${action.kind === 'branch' ? 'heads' : 'tags'}/${action.name}`
        );
        return write(action.kind, '--', action.name, action.hash);
      case 'deleteTag':
        return write('tag', '-d', '--', action.name);
      case 'rename':
      case 'deleteBranch': {
        if (
          action.name === branch ||
          (await this.text('worktree', 'list', '--porcelain', '-z'))
            .split('\0')
            .includes(`branch refs/heads/${action.name}`)
        )
          throw changed();
        return action.kind === 'rename'
          ? write('branch', '-m', '--', action.name, action.next)
          : write('branch', '-d', '--', action.name);
      }
      case 'addRemote':
        return write('remote', 'add', action.name, action.url);
      case 'editRemote':
        return write('remote', 'set-url', action.name, action.url);
      case 'removeRemote':
        return write('remote', 'remove', action.name);
      case 'pushTag':
      case 'deleteRemoteTag':
      case 'publish': {
        await verifyRemote(action.remote);
        if (action.kind === 'publish') {
          if (!head || branch !== action.name) throw changed();
          return push(action.remote, `refs/heads/${branch}:refs/heads/${branch}`, [
            '--set-upstream',
          ]);
        }
        const ref = `refs/tags/${action.name}`;
        await write('check-ref-format', ref);
        return push(action.remote, `${action.kind === 'pushTag' ? ref : ''}:${ref}`);
      }
      case 'pullMerge':
      case 'pullRebase':
      case 'sync':
      case 'push':
      case 'lease': {
        const { remote, merge } = await git.confirmedUpstream(status, action.upstream);
        if (!head || !branch) throw changed();
        if (action.kind === 'lease')
          return push(remote, `${head}:${merge}`, [`--force-with-lease=${merge}:${action.hash}`]);
        if (action.kind === 'push') return push(remote, `${head}:${merge}`);
        const mode =
          action.kind === 'pullRebase'
            ? 'rebase'
            : action.kind === 'pullMerge'
              ? 'merge'
              : 'config';
        const pulled = await git.pull({ mode, target: { remote, merge }, branch });
        if (action.kind === 'sync') {
          if (await git.operation()) {
            throw new GitOperationError('git-busy', '请先完成或取消正在进行的 Git 操作。');
          }
          // 自动储藏恢复冲突不影响已提交的历史，不要用 assertWritable 遮住恢复提示。
          const after = await git.status();
          if (after.branch !== branch || !after.head || after.upstream !== status.upstream)
            throw changed();
          if (after.ahead > 0) await push(remote, `${after.head}:${merge}`);
        }
        return pulled.warning ? { warning: pulled.warning } : undefined;
      }
      case 'merge':
      case 'rebase':
      case 'cherry-pick':
      case 'revert': {
        clean();
        if (!branch || !head) throw changed();
        if (action.kind === 'merge')
          return write('merge', '--no-edit', '--no-autostash', action.hash);
        if (action.kind === 'rebase')
          return write('rebase', '--no-autostash', '--no-update-refs', action.hash);
        return write(action.kind, '--no-edit', action.hash);
      }
      case 'abort':
      case 'continue':
      case 'skip': {
        if (
          (await git.operation()) !== action.operation ||
          (action.kind === 'skip' && action.operation === 'merge')
        )
          throw changed();
        return write(action.operation, `--${action.kind}`);
      }
      case 'undo':
        if (!head || !branch) throw changed();
        return write('reset', '--soft', `${head}^`, '--');
      case 'reset':
        if (!head || !branch) throw changed();
        return write('reset', `--${action.mode}`, action.hash, '--');
      case 'prune':
        return write('worktree', 'prune', '--expire=now');
    }
  }
}
