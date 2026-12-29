import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync, lstatSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { createRedactor } from '@shared/log/redact';
import type {
  GitCommitAndPushResult,
  GitCommitFilesResult,
  GitCommitSelection,
  GitErrorCode,
  GitFile,
  GitFileDiffResult,
  GitHistoryResult,
  GitLineCounts,
  GitStatusResult,
  GitWorktreeInfo,
} from '@shared/types/git';
import type { GitOperation } from '@shared/types/gitTools';
import { isSwarmWorkingCopyPath } from './workingCopy/service';

let hiddenWorktreeRoots: readonly string[] = [];

/** 配置 Git 面板隐藏的内部工作副本根目录（如 Swarm 工作副本目录）。 */
export function setHiddenWorktreeRoots(roots: readonly string[]): void {
  hiddenWorktreeRoots = roots.filter((root) => root.length > 0);
}

const MAX_TEXT_BYTES = 2_000_000;
const MAX_OUTPUT_BYTES = 8_000_000;
const PANEL_TIMEOUT_MS = 5_000;
const MAX_UNTRACKED_STATS_FILES = 128;
const MAX_DRAFT_CONTEXT_FILES = 24;
const MAX_DRAFT_CONTEXT_CHARS = 24_000;
const redact = createRedactor();

export type GitPullMode = 'config' | 'merge' | 'rebase';
export type GitPullCarried = 'restored' | 'conflicted' | 'kept';
export interface GitPullResult {
  carried: GitPullCarried;
  warning?: string;
}

// 旧版 Git 仅在变基时接受 --autostash，合并拉取从 2.27 起支持。
const MERGE_AUTOSTASH_MIN: readonly [number, number] = [2, 27];

export function parseGitVersion(output: string): [number, number] | null {
  const match = /^git version (\d+)\.(\d+)/.exec(output.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

export function supportsMergeAutostash(version: [number, number] | null): boolean {
  return (
    version !== null &&
    (version[0] > MERGE_AUTOSTASH_MIN[0] ||
      (version[0] === MERGE_AUTOSTASH_MIN[0] && version[1] >= MERGE_AUTOSTASH_MIN[1]))
  );
}

export function parsePullRebaseValue(value: string): boolean | null {
  switch (value.trim().toLowerCase()) {
    case 'true':
    case 'yes':
    case 'on':
    case '1':
    case 'merges':
    case 'm':
    case 'interactive':
    case 'i':
      return true;
    case 'false':
    case 'no':
    case 'off':
    case '0':
      return false;
    default:
      return null;
  }
}

export function buildPullArgs({
  mode,
  configuredRebase,
  mergeAutostash,
  remote,
  merge,
}: {
  mode: GitPullMode;
  configuredRebase: boolean | null;
  mergeAutostash: boolean;
  remote: string;
  merge: string;
}): string[] {
  const args = ['pull'];
  const rebasing = mode === 'rebase' || (mode === 'config' && configuredRebase === true);
  if (mode === 'rebase') {
    args.push('--rebase');
  } else if (mode === 'merge') {
    args.push('--no-rebase', '--ff');
  } else if (configuredRebase === null) {
    args.push('--no-rebase');
  }
  if (!rebasing) args.push('--no-edit');
  if (rebasing || mergeAutostash) args.push('--autostash');
  args.push('--no-recurse-submodules', '--', remote, merge);
  return args;
}

function carriedWarning(carried: GitPullCarried): string | undefined {
  if (carried === 'conflicted') {
    return 'Pull finished, but some uncommitted changes conflict with the pulled changes and are marked in the working tree. Your original changes remain in the stash.';
  }
  if (carried === 'kept') {
    return 'Pull finished, but your uncommitted changes could not be restored and remain in the stash.';
  }
  return undefined;
}

export class GitOperationError extends Error {
  constructor(
    readonly code: GitErrorCode,
    message: string
  ) {
    super(message);
  }
}

export class GitPreviewUnavailable extends GitOperationError {
  readonly unavailable = true;
}

export function validateGitPath(value: string): void {
  if (
    !value ||
    value.startsWith('-') ||
    /[\\:\0]/.test(value) ||
    path.posix.isAbsolute(value) ||
    value
      .split('/')
      .some(
        (part) =>
          !part ||
          /[. ]$/.test(part) ||
          /^\.git$/i.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
      )
  ) {
    throw new GitOperationError('invalid-path', '文件标识必须是安全的仓库相对路径。');
  }
}

function run(
  cwd: string,
  args: string[],
  maxBuffer = MAX_OUTPUT_BYTES,
  timeout = 120_000,
  privateIndex?: string,
  input?: string
): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'Never',
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
  };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_PREFIX',
    'GIT_NAMESPACE',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_PARAMETERS',
    'GIT_GLOB_PATHSPECS',
    'GIT_NOGLOB_PATHSPECS',
    'GIT_ICASE_PATHSPECS',
  ])
    delete env[key];
  // Only commitSelected supplies this, from an exclusive Main-created temporary directory.
  if (privateIndex) env.GIT_INDEX_FILE = privateIndex;
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['--literal-pathspecs', ...args],
      {
        cwd,
        encoding: 'buffer',
        maxBuffer,
        timeout,
        windowsHide: true,
        env,
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr.toString('utf8').trim() || error.message));
        else resolve(stdout);
      }
    );
    child.stdin?.on('error', () => {
      /* Git reports early exits through the callback. */
    });
    child.stdin?.end(input);
  });
}

const text = async (cwd: string, args: string[]) => (await run(cwd, args)).toString('utf8');
const withoutNewline = (value: string) => value.replace(/\r?\n$/, '');

function fileStatus(code: string): GitFile['status'] {
  if (code === 'A') return 'added';
  if (code === 'D') return 'deleted';
  if (code === 'U') return 'conflicted';
  return 'modified';
}

function afterFields(record: string, count: number): string {
  let offset = 0;
  for (let i = 0; i < count; i++) {
    offset = record.indexOf(' ', offset);
    if (offset === -1) throw new Error('Git 返回了无效的文件状态。');
    offset++;
  }
  return record.slice(offset);
}

export function parseGitStatus(output: string): Extract<GitStatusResult, { ok: true }> {
  const result: Extract<GitStatusResult, { ok: true }> = {
    ok: true,
    branch: null,
    head: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
  };
  for (const record of output.split('\0')) {
    if (!record) continue;
    if (record.startsWith('# branch.oid ')) {
      const oid = record.slice(13);
      result.head = oid === '(initial)' ? null : oid;
    } else if (record.startsWith('# branch.head ')) {
      const branch = record.slice(14);
      result.branch = branch === '(detached)' ? null : branch;
    } else if (record.startsWith('# branch.upstream ')) {
      result.upstream = record.slice(18);
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
      if (match) {
        result.ahead = Number(match[1]);
        result.behind = Number(match[2]);
      }
    } else if (record.startsWith('? ')) {
      result.unstaged.push({ path: record.slice(2), status: 'untracked' });
    } else if (record.startsWith('1 ')) {
      const xy = record.slice(2, 4);
      const file = afterFields(record, 8);
      if (xy[0] !== '.') result.staged.push({ path: file, status: fileStatus(xy[0]) });
      if (xy[1] !== '.') result.unstaged.push({ path: file, status: fileStatus(xy[1]) });
    } else if (record.startsWith('u ')) {
      const file = { path: afterFields(record, 10), status: 'conflicted' as const };
      result.staged.push(file);
      result.unstaged.push(file);
    } else if (!record.startsWith('# ')) {
      throw new Error('Git 返回了无法识别的文件状态。');
    }
  }
  return result;
}

export function parseNumstat(output: string): Map<string, GitLineCounts> {
  const counts = new Map<string, GitLineCounts>();
  for (const record of output.split('\0')) {
    const first = record.indexOf('\t');
    const second = record.indexOf('\t', first + 1);
    if (first < 1 || second <= first + 1 || second === record.length - 1) continue;
    const addedText = record.slice(0, first);
    const deletedText = record.slice(first + 1, second);
    // `--no-renames -z`: one record per path; `-` means binary, not zero.
    if (!/^\d+$/.test(addedText) || !/^\d+$/.test(deletedText)) continue;
    const added = Number(addedText);
    const deleted = Number(deletedText);
    if (Number.isSafeInteger(added) && Number.isSafeInteger(deleted)) {
      counts.set(record.slice(second + 1), { added, deleted });
    }
  }
  return counts;
}

function worktreeCandidates(status: Extract<GitStatusResult, { ok: true }>): Map<string, GitFile> {
  return new Map([...status.staged, ...status.unstaged].map((file) => [file.path, file]));
}

function parseWorktreeDiff(output: string): Map<string, GitFile> {
  const records = output.split('\0');
  const files = new Map<string, GitFile>();
  let offset = 0;
  // With --raw --numstat -z --no-renames, raw metadata/path pairs precede counts.
  while (records[offset]?.startsWith(':')) {
    const metadata = records[offset++];
    const file = records[offset++];
    if (!file) throw new Error('Git returned an invalid worktree diff.');
    files.set(file, { path: file, status: fileStatus(metadata.split(' ').at(-1)?.[0] ?? '') });
  }
  for (const [file, lineCounts] of parseNumstat(records.slice(offset).join('\0'))) {
    const entry = files.get(file);
    if (entry) entry.lineCounts = lineCounts;
  }
  return files;
}

function commitArgs(message: string, amend: boolean): string[] {
  if (!message.trim() || message.includes('\0') || message.length > 100_000)
    throw new GitOperationError('invalid-message', '请输入有效的提交消息。');
  return [
    'commit',
    '--no-status',
    '--cleanup=verbatim',
    '--message',
    message,
    ...(amend ? ['--amend'] : []),
  ];
}

function decode(buffer: Buffer): string {
  if (buffer.includes(0)) throw new GitPreviewUnavailable('binary', '二进制文件不支持文本预览。');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
  } catch {
    throw new GitPreviewUnavailable('invalid-encoding', '文件不是有效 UTF-8 文本，无法预览。');
  }
}

export function isGitCommitHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(value);
}

function validateHash(hash: string): void {
  if (!isGitCommitHash(hash)) throw new GitOperationError('invalid-request', '无效的提交标识。');
}

function verifySelectionHead(
  status: { head: string | null; branch: string | null },
  selection: GitCommitSelection
): void {
  if (selection.head !== null) validateHash(selection.head);
  if (
    status.head !== (selection.head?.toLowerCase() ?? null) ||
    status.branch !== selection.branch
  ) {
    throw new GitOperationError(
      'stale-head',
      'The branch or latest commit changed. Refresh and review the selected files.'
    );
  }
}

/** A bounded read of a regular file; a symlink or changed size must not widen the read. */
async function readSizedTextFile(target: string, size: number): Promise<string | null> {
  const buffer = Buffer.alloc(size + 1);
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    if (!(await handle.stat()).isFile()) return null;
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return offset === buffer.length ? null : decode(buffer.subarray(0, offset));
  } finally {
    await handle.close();
  }
}

export class GitRepository {
  private constructor(
    readonly cwd: string,
    private readonly authorize: () => void,
    private readonly excludedWorktreeRoots: readonly string[] = hiddenWorktreeRoots
  ) {}

  static async open(
    cwd: string,
    authorize: () => void = () => {},
    options?: { readonly excludeWorktreeRoots?: readonly string[] }
  ): Promise<GitRepository> {
    const root = withoutNewline(await text(cwd, ['rev-parse', '--show-toplevel']));
    authorize();
    return new GitRepository(
      realpathSync(root),
      authorize,
      options?.excludeWorktreeRoots ?? hiddenWorktreeRoots
    );
  }

  write(args: string[], privateIndex?: string, input?: string): Promise<Buffer> {
    this.authorize();
    return run(this.cwd, args, MAX_OUTPUT_BYTES, 120_000, privateIndex, input);
  }

  async operation(): Promise<GitOperation | undefined> {
    const dir = await this.gitDir();
    for (const [marker, kind] of [
      ['rebase-merge', 'rebase'],
      ['rebase-apply', 'rebase'],
      ['MERGE_HEAD', 'merge'],
      ['CHERRY_PICK_HEAD', 'cherry-pick'],
      ['REVERT_HEAD', 'revert'],
    ] as const) {
      if (existsSync(path.join(dir, marker))) return kind;
    }
    return undefined;
  }

  status(): Promise<Extract<GitStatusResult, { ok: true }>> {
    return text(this.cwd, [
      '-c',
      'core.quotePath=false',
      'status',
      '--porcelain=v2',
      '--branch',
      '--ahead-behind',
      '-z',
      '--untracked-files=all',
      '--no-renames',
      '--ignore-submodules=none',
    ]).then(parseGitStatus);
  }

  async panelStatus(): Promise<Extract<GitStatusResult, { ok: true }>> {
    const status = await this.status();
    const [worktreeChanges, worktrees, operation, indexSnapshot, headMessage] = await Promise.all([
      this.worktreeChanges(status),
      this.worktrees(status.head).catch(() => undefined),
      this.operation(),
      status.staged.length ? this.indexSnapshot().catch(() => undefined) : undefined,
      status.head
        ? this.panelText([
            'log',
            '-1',
            '--no-show-signature',
            '--format=format:%B',
            status.head,
            '--',
          ])
            .then(withoutNewline)
            .catch(() => undefined)
        : undefined,
    ]);
    return {
      ...status,
      worktreeChanges,
      worktrees,
      headMessage,
      operation,
      indexSnapshot,
      repository: path.basename(this.cwd),
    };
  }

  private async panelText(args: string[]): Promise<string> {
    return (await run(this.cwd, args, MAX_OUTPUT_BYTES, PANEL_TIMEOUT_MS)).toString('utf8');
  }

  private async worktreeChanges(
    status: Extract<GitStatusResult, { ok: true }>
  ): Promise<GitFile[]> {
    const candidates = [...worktreeCandidates(status).values()];
    const [net, untrackedCounts] = await Promise.all([
      candidates.some((file) => file.status !== 'untracked')
        ? (async () => {
            const base =
              status.head ??
              (await this.panelText(['hash-object', '-t', 'tree', '--stdin'])).trim();
            validateHash(base);
            return parseWorktreeDiff(
              await this.panelText([
                'diff',
                '--raw',
                '--numstat',
                '-z',
                '--no-renames',
                '--no-ext-diff',
                '--no-textconv',
                '--ignore-submodules=none',
                base,
                '--',
              ])
            );
          })().catch(() => null)
        : new Map<string, GitFile>(),
      this.untrackedLineCounts(candidates),
    ]);
    return candidates.flatMap((file) => {
      if (file.status === 'conflicted') return [file];
      if (file.status === 'untracked') {
        // A staged removal can also have an untracked replacement. Show one unchecked row;
        // the full-file insertion count would be misleading against an existing HEAD blob.
        const lineCounts = net?.has(file.path) ? undefined : untrackedCounts.get(file.path);
        return [lineCounts ? { ...file, lineCounts } : file];
      }
      if (!net) return [file];
      const change = net.get(file.path);
      return change ? [change] : [];
    });
  }

  private async untrackedLineCounts(files: GitFile[]): Promise<Map<string, GitLineCounts>> {
    const counts = new Map<string, GitLineCounts>();
    let remaining = MAX_OUTPUT_BYTES;
    let attempts = 0;
    for (const file of files) {
      if (file.status !== 'untracked') continue;
      if (attempts++ >= MAX_UNTRACKED_STATS_FILES || remaining <= 0) break;
      try {
        const target = this.checkPath(file.path);
        const info = await lstat(target);
        if (!info.isFile() || info.size > MAX_TEXT_BYTES || info.size + 1 > remaining) continue;
        remaining -= info.size + 1;
        const content = await readSizedTextFile(target, info.size);
        if (content === null) continue;
        const added = content.split('\n').length - (content.endsWith('\n') || !content ? 1 : 0);
        counts.set(file.path, { added, deleted: 0 });
      } catch {
        // A missing, unreadable, binary or unsafe file still belongs in the change list.
      }
    }
    return counts;
  }

  private async worktrees(head: string | null): Promise<GitWorktreeInfo[]> {
    const output = await this.panelText(['worktree', 'list', '--porcelain', '-z']);
    const entries = output.split('\0\0').flatMap((record, index) => {
      const [location, ...fields] = record.split('\0');
      if (!location.startsWith('worktree ') || fields.includes('bare')) return [];
      const target = path.normalize(location.slice(9));
      if (
        index > 0 &&
        this.excludedWorktreeRoots.some((root) => isSwarmWorkingCopyPath(target, root))
      ) {
        return [];
      }
      const branch = fields.find((field) => field.startsWith('branch refs/heads/'))?.slice(18);
      const oid = fields.find((field) => field.startsWith('HEAD '))?.slice(5);
      return [
        {
          path: target,
          name: path.basename(target) || target,
          branch: branch ?? null,
          head: isGitCommitHash(oid) && /[1-9a-f]/i.test(oid) ? oid : null,
          primary: index === 0,
          locked: fields.some((field) => field === 'locked' || field.startsWith('locked ')),
        },
      ];
    });
    const mergedBranches =
      head && entries.some((entry) => !entry.primary && entry.branch && !entry.locked)
        ? await this.panelText([
            'for-each-ref',
            '--merged',
            head,
            '--format=%(refname:strip=2)',
            'refs/heads/',
          ]).then(
            (refs) => new Set(refs.split('\n')),
            () => null
          )
        : null;
    return Promise.all(
      entries.map(async ({ locked, ...entry }) => {
        let current = false;
        let missing = false;
        try {
          const canonical = await realpath(entry.path);
          missing = !(await stat(canonical)).isDirectory();
          current = !missing && canonical === this.cwd;
        } catch (error) {
          missing =
            error instanceof Error &&
            'code' in error &&
            (error.code === 'ENOENT' || error.code === 'ENOTDIR');
        }
        return {
          ...entry,
          current,
          missing,
          merged:
            current || entry.primary || missing || locked || !entry.branch
              ? null
              : (mergedBranches?.has(entry.branch) ?? null),
        };
      })
    );
  }

  checkPath(file: string): string {
    validateGitPath(file);
    const segments = file.split('/');
    let current = this.cwd;
    for (const segment of segments.slice(0, -1)) {
      current = path.join(current, segment);
      try {
        if (lstatSync(current).isSymbolicLink())
          throw new GitOperationError('invalid-path', '不能通过符号链接访问仓库文件。');
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
    }
    return path.join(this.cwd, ...segments);
  }

  private async head(): Promise<string | null> {
    try {
      return (await text(this.cwd, ['rev-parse', '--verify', 'HEAD'])).trim();
    } catch {
      // 仅空仓库可以没有 HEAD；其他仓库错误交给 status 明确返回。
      const status = await this.status();
      if (status.head) throw new Error('无法读取当前提交。');
      return null;
    }
  }

  private async gitDir(): Promise<string> {
    return withoutNewline(await text(this.cwd, ['rev-parse', '--absolute-git-dir']));
  }

  async assertWritable(gitDir?: string): Promise<Extract<GitStatusResult, { ok: true }>> {
    const directory = gitDir ?? (await this.gitDir());
    if (
      [
        'MERGE_HEAD',
        'CHERRY_PICK_HEAD',
        'REVERT_HEAD',
        'BISECT_LOG',
        'rebase-merge',
        'rebase-apply',
        'sequencer',
      ].some((marker) => existsSync(path.join(directory, marker)))
    )
      throw new GitOperationError('git-busy', '请先完成或取消正在进行的 Git 操作。');
    const status = await this.status();
    if ([...status.staged, ...status.unstaged].some((file) => file.status === 'conflicted')) {
      throw new GitOperationError('conflict', '请先解决 Git 冲突。');
    }
    return status;
  }

  private rejectDirectoryTarget(file: string): void {
    try {
      if (lstatSync(this.checkPath(file)).isDirectory()) {
        throw new GitOperationError(
          'invalid-path',
          '目标是目录，不能作为单个文件操作。请先处理目录中的文件。'
        );
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }

  private select(files: GitFile[], paths?: string[]): GitFile[] {
    const byPath = new Map(files.map((file) => [file.path, file]));
    const overlapping = new Set<string>();
    for (const file of files) {
      for (
        let index = file.path.indexOf('/');
        index !== -1;
        index = file.path.indexOf('/', index + 1)
      ) {
        const parent = file.path.slice(0, index);
        if (byPath.has(parent)) {
          overlapping.add(parent);
          overlapping.add(file.path);
        }
      }
    }
    const selected =
      paths === undefined
        ? files
        : [...new Set(paths)].map((file) => {
            this.checkPath(file);
            const entry = byPath.get(file);
            if (!entry)
              throw new GitOperationError('stale-file', `文件不在当前改动列表中：${file}`);
            return entry;
          });
    for (const entry of selected) {
      this.checkPath(entry.path);
      if (overlapping.has(entry.path)) {
        throw new GitOperationError(
          'invalid-path',
          '目标路径与其他改动文件存在父子关系，不能作为单个文件操作。请先处理路径替换。'
        );
      }
    }
    return selected;
  }

  async stage(paths?: string[]): Promise<void> {
    await this.assertWritable();
    const files = this.select((await this.status()).unstaged, paths);
    for (const file of files) this.rejectDirectoryTarget(file.path);
    if (files.length) await this.write(['add', '--all', '--', ...files.map((file) => file.path)]);
  }

  async unstage(paths?: string[]): Promise<void> {
    await this.assertWritable();
    const files = this.select((await this.status()).staged, paths);
    for (const file of files) this.rejectDirectoryTarget(file.path);
    if (!files.length) return;
    await this.write(
      (await this.head())
        ? ['restore', '--staged', '--source=HEAD', '--', ...files.map((file) => file.path)]
        : ['rm', '--cached', '--force', '--', ...files.map((file) => file.path)]
    );
  }

  async discard(paths: string[], confirmUntracked: boolean): Promise<void> {
    await this.assertWritable();
    const files = this.select((await this.status()).unstaged, paths);
    const tracked = files.filter((file) => file.status !== 'untracked');
    const untracked = files.filter((file) => file.status === 'untracked');
    for (const file of tracked) this.rejectDirectoryTarget(file.path);
    if (untracked.length && !confirmUntracked)
      throw new GitOperationError('confirmation-required', '删除未跟踪文件前必须明确确认。');
    for (const file of untracked) {
      const stat = lstatSync(this.checkPath(file.path));
      if (!stat.isFile() && !stat.isSymbolicLink())
        throw new GitOperationError(
          'invalid-path',
          '仅允许删除明确选中的未跟踪文件，不能删除目录。'
        );
    }
    // 未跟踪文件逐个 unlink，绝不递归删除；工作树恢复仅以索引为源。
    if (tracked.length)
      await this.write(['restore', '--worktree', '--', ...tracked.map((file) => file.path)]);
    for (const file of untracked) {
      this.authorize();
      unlinkSync(this.checkPath(file.path));
    }
  }

  async commit(
    message: string,
    amendTarget?: { head: string; branch: string | null }
  ): Promise<void> {
    const args = commitArgs(message, Boolean(amendTarget));
    const status = await this.assertWritable();
    if (amendTarget) {
      validateHash(amendTarget.head);
      if (!status.head)
        throw new GitOperationError('invalid-request', '仓库还没有提交，无法修改上次提交。');
      if (status.head !== amendTarget.head.toLowerCase() || status.branch !== amendTarget.branch)
        throw new GitOperationError(
          'stale-head',
          'HEAD changed. Turn off Amend and select it again.'
        );
    } else if (!status.staged.length) {
      throw new GitOperationError('empty-index', '暂存区为空，无法提交。');
    }
    await this.write(args);
  }

  async commitSelected(
    message: string,
    selection: GitCommitSelection,
    amend = false
  ): Promise<string | null> {
    const args = [...commitArgs(message, amend), '--only'];
    if (selection.paths.length === 0 && !amend)
      throw new GitOperationError('empty-selection', 'Select at least one file to commit.');
    if (selection.head !== null) validateHash(selection.head);
    return this.withLockedIndex(async (gitDir, directory, privateIndex) => {
      const status = await this.assertWritable(gitDir);
      if (amend && !status.head)
        throw new GitOperationError('invalid-request', '仓库还没有提交，无法修改上次提交。');
      verifySelectionHead(status, selection);
      const files = this.select([...worktreeCandidates(status).values()], selection.paths);
      for (const file of files) this.rejectDirectoryTarget(file.path);
      const writePaths = async (name: string, paths: string[]) => {
        const manifest = path.join(directory, name);
        await writeFile(manifest, `${paths.join('\0')}\0`, { mode: 0o600 });
        return [`--pathspec-from-file=${manifest}`, '--pathspec-file-nul'];
      };
      const untracked = files
        .filter((file) => file.status === 'untracked')
        .map((file) => file.path);
      if (untracked.length)
        await this.write(
          ['add', '--intent-to-add', ...(await writePaths('new-paths', untracked))],
          privateIndex
        );
      if (files.length)
        args.push(
          ...(await writePaths(
            'selected-paths',
            files.map((file) => file.path)
          ))
        );
      await this.write(args, privateIndex);
    });
  }

  private async indexSnapshot() {
    const raw = await run(
      this.cwd,
      ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', '--'],
      MAX_OUTPUT_BYTES,
      PANEL_TIMEOUT_MS
    );
    return createHash('sha256').update(raw).digest('hex');
  }

  async commitIndex(
    message: string,
    expected: { head: string | null; branch: string | null },
    snapshot: string
  ) {
    const args = commitArgs(message, false);
    return this.withLockedIndex(async (gitDir, _directory, index) => {
      const status = await this.assertWritable(gitDir);
      verifySelectionHead(status, { ...expected, paths: [] });
      if (!status.staged.length || (await this.indexSnapshot()) !== snapshot)
        throw new GitOperationError('stale-file', 'The index changed. Review staged files again.');
      await this.write(args, index);
    });
  }

  async commitLines(
    message: string,
    expected: { head: string | null; branch: string | null },
    file: string,
    cacheEntry: string
  ) {
    const args = commitArgs(message, false);
    return this.withLockedIndex(async (gitDir, directory, privateIndex) => {
      const status = await this.assertWritable(gitDir);
      verifySelectionHead(status, { ...expected, paths: [file] });
      if (!status.head || status.staged.some((item) => item.path === file))
        throw new GitOperationError(
          'stale-file',
          'Unstage this file before committing individual lines.'
        );
      const selected = path.join(directory, 'lines');
      await this.write(['read-tree', status.head], selected);
      for (const index of [selected, privateIndex])
        await this.write(['update-index', '--add', '--cacheinfo', cacheEntry], index);
      await this.write(args, selected);
    });
  }

  private async withLockedIndex(
    prepare: (gitDir: string, directory: string, index: string) => Promise<void>
  ): Promise<string | null> {
    const gitDir = await this.gitDir();
    const index = path.join(gitDir, 'index');
    const lockPath = `${index}.lock`;
    this.authorize();
    const lock = await open(lockPath, 'wx', 0o600).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
        throw new GitOperationError(
          'git-busy',
          'Git is already using the index. Try again when it is free.'
        );
      throw error;
    });
    let temporary: string | undefined;
    try {
      // Git's partial commit refreshes only the chosen paths in this private copy.
      // Prepare new paths there too, so a failed commit cannot change the real index.
      const directory = await mkdtemp(path.join(gitDir, 'codekiln-pick-'));
      temporary = directory;
      const privateIndex = path.join(directory, 'index');
      try {
        if (!(await lstat(index)).isFile())
          throw new GitOperationError('unsupported', 'The Git index is not a regular file.');
        await copyFile(index, privateIndex);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
      await prepare(gitDir, directory, privateIndex);
      try {
        await rename(privateIndex, index);
      } catch {
        throw new GitOperationError(
          'git-error',
          'The commit was created, but the index could not be updated. Check Git status before retrying.'
        );
      }
      return await this.head();
    } finally {
      await lock.close();
      await rm(lockPath, { force: true });
      if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
  }

  async commitAndPush(
    message: string,
    selection: GitCommitSelection,
    expectedUpstream: string
  ): Promise<GitCommitAndPushResult> {
    const before = await this.assertWritable();
    verifySelectionHead(before, selection);
    const target = await this.confirmedUpstream(before, expectedUpstream);
    if (before.behind > 0) {
      throw new GitOperationError(
        'git-error',
        'Integrate upstream changes before committing and pushing.'
      );
    }
    const committedHead = await this.commitSelected(message, selection);
    try {
      const after = await this.assertWritable();
      if (
        !committedHead ||
        committedHead === before.head ||
        after.head !== committedHead ||
        after.branch !== before.branch
      )
        throw new GitOperationError(
          'stale-head',
          'The branch or latest commit changed. Refresh and review before pushing.'
        );
      const current = await this.confirmedUpstream(after, expectedUpstream);
      if (current.remote !== target.remote || current.merge !== target.merge)
        throw new GitOperationError(
          'no-upstream',
          'The upstream changed. Refresh and confirm the push target again.'
        );
      // Send the captured commit, not whichever HEAD is current when Git starts.
      await this.pushRef(target, committedHead, true);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        committed: true,
        code: error instanceof GitOperationError ? error.code : 'git-error',
        error: redact(error instanceof Error ? error.message : String(error)),
      };
    }
  }

  async commitMessageContext(selection: GitCommitSelection): Promise<string> {
    if (!selection.paths.length)
      throw new GitOperationError(
        'empty-selection',
        'Select at least one file to generate a commit message.'
      );
    const status = await this.status();
    verifySelectionHead(status, selection);
    const files = this.select([...worktreeCandidates(status).values()], selection.paths);
    for (const file of files) {
      if (file.status === 'conflicted')
        throw new GitOperationError('conflict', 'Resolve Git conflicts before committing.');
      this.rejectDirectoryTarget(file.path);
    }
    this.authorize();

    // Metadata helps if a patch is too large or binary. Don't send obvious credential files' contents.
    const sample = files
      .filter(
        ({ path: file }) =>
          file.length <= 512 &&
          !/(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.netrc|\.pypirc)$|\.(?:pem|key|pfx|p12|keystore)$/i.test(
            file
          )
      )
      .slice(0, MAX_DRAFT_CONTEXT_FILES);
    const tracked = sample.filter((file) => file.status !== 'untracked');
    const newFiles = sample.filter((file) => file.status === 'untracked').slice(0, 8);
    const manifest = files
      .slice(0, 80)
      .map((file) => `${file.status} ${JSON.stringify(file.path)}`)
      .join('\n')
      .slice(0, 5000);
    const base =
      status.head ??
      (tracked.length
        ? (await this.panelText(['hash-object', '-t', 'tree', '--stdin'])).trim()
        : null);
    if (base) validateHash(base);
    const [patch, additions] = await Promise.all([
      base && tracked.length
        ? run(
            this.cwd,
            [
              'diff',
              '--no-ext-diff',
              '--no-textconv',
              '--no-color',
              '--no-renames',
              '--ignore-submodules=all',
              '--unified=1',
              base,
              '--',
              ...tracked.map((file) => file.path),
            ],
            896_000,
            PANEL_TIMEOUT_MS
          ).then(
            (value) => value.toString('utf8'),
            () => ''
          )
        : '',
      Promise.all(
        newFiles.map(async (file) => {
          try {
            const target = this.checkPath(file.path);
            const info = await lstat(target);
            if (!info.isFile() || info.size > 8192) return '';
            const content = await readSizedTextFile(target, info.size);
            return content ? `New file ${JSON.stringify(file.path)}:\n${content}` : '';
          } catch {
            return '';
          }
        })
      ),
    ]);
    verifySelectionHead(await this.status(), selection);
    return redact(
      `Selected files (${files.length}; details may be omitted):\n${manifest}\n\n${[patch, ...additions].filter(Boolean).join('\n\n')}`
    ).slice(0, MAX_DRAFT_CONTEXT_CHARS);
  }

  private async blob(revision: string, file: string): Promise<string> {
    const listing =
      revision === ':'
        ? await text(this.cwd, ['ls-files', '--stage', '-z', '--', file])
        : await text(this.cwd, ['ls-tree', '-r', '-z', revision, '--', file]);
    const records = listing.split('\0').filter(Boolean);
    const record = records.find((entry) => entry.slice(entry.indexOf('\t') + 1) === file);
    if (!record) return '';
    const metadata = record.slice(0, record.indexOf('\t')).split(' ');
    const mode = metadata[0];
    if (mode !== '100644' && mode !== '100755')
      throw new GitPreviewUnavailable('unsupported', '符号链接或子模块不支持文本预览。');
    const oid = revision === ':' ? metadata[1] : metadata[2];
    if (revision === ':' && metadata[2] !== '0')
      throw new GitPreviewUnavailable('conflict', '冲突文件不支持文本预览。');
    const size = Number((await text(this.cwd, ['cat-file', '-s', oid])).trim());
    if (!Number.isSafeInteger(size) || size > MAX_TEXT_BYTES)
      throw new GitPreviewUnavailable('too-large', '文件过大，无法预览（上限 2 MB）。');
    return decode(await run(this.cwd, ['cat-file', 'blob', oid], MAX_TEXT_BYTES + 1));
  }

  authorizeWrite(): void {
    this.authorize();
  }

  workingText(file: string): string {
    const target = this.checkPath(file);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(target);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return '';
      throw error;
    }
    if (!stat.isFile())
      throw new GitPreviewUnavailable('unsupported', '符号链接、目录或子模块不支持文本预览。');
    if (stat.size > MAX_TEXT_BYTES)
      throw new GitPreviewUnavailable('too-large', '文件过大，无法预览（上限 2 MB）。');
    return decode(readFileSync(target));
  }

  async fileDiff(
    file: string,
    comparison: boolean | 'worktree'
  ): Promise<Extract<GitFileDiffResult, { ok: true }>> {
    this.checkPath(file);
    const status = await this.status();
    const entry =
      comparison === 'worktree'
        ? worktreeCandidates(status).get(file)
        : (comparison ? status.staged : status.unstaged).find((entry) => entry.path === file);
    if (!entry) throw new GitOperationError('stale-file', '文件已不在当前改动列表中，请刷新。');
    if (entry.status === 'conflicted')
      throw new GitPreviewUnavailable('conflict', '冲突文件不支持文本预览。');
    const oldText =
      comparison === false
        ? await this.blob(':', file)
        : status.head
          ? await this.blob(status.head, file)
          : '';
    const newText = comparison === true ? await this.blob(':', file) : this.workingText(file);
    return { ok: true, path: file, oldText, newText };
  }

  async history(
    skip = 0,
    limit = 30,
    head?: string
  ): Promise<Extract<GitHistoryResult, { ok: true }>> {
    if (
      !Number.isSafeInteger(skip) ||
      skip < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      throw new GitOperationError('invalid-request', '无效的历史分页参数。');
    }
    if (head !== undefined) validateHash(head);
    const revision = head ?? (await this.head());
    if (!revision) return { ok: true, commits: [], hasMore: false };
    const output = await text(this.cwd, [
      'log',
      '--no-show-signature',
      `--skip=${skip}`,
      `--max-count=${limit + 1}`,
      '--format=%H%x00%s%x00%an%x00%aI',
      '-z',
      revision,
      '--',
    ]);
    const fields = output.split('\0');
    if (fields.at(-1) === '') fields.pop();
    const commits = [];
    for (let i = 0; i < fields.length; i += 4) {
      if (fields[i + 3] === undefined) throw new Error('Git 返回了无效的提交历史。');
      commits.push({
        hash: fields[i],
        subject: fields[i + 1],
        author: fields[i + 2],
        date: fields[i + 3],
      });
    }
    return { ok: true, commits: commits.slice(0, limit), hasMore: commits.length > limit };
  }

  private async commitBase(hash: string): Promise<string | null> {
    validateHash(hash);
    await run(this.cwd, ['cat-file', '-e', `${hash}^{commit}`]);
    const parents = (await text(this.cwd, ['rev-list', '--parents', '-n', '1', hash, '--']))
      .trim()
      .split(' ');
    return parents[1] ?? null;
  }

  async commitFiles(
    hash: string,
    compare?: string
  ): Promise<Extract<GitCommitFilesResult, { ok: true }>> {
    validateHash(hash);
    if (compare !== undefined) validateHash(compare);
    const base = compare ?? (await this.commitBase(hash));
    const output = await text(
      this.cwd,
      base
        ? [
            'diff-tree',
            '--no-commit-id',
            '--name-status',
            '-r',
            '-z',
            '--no-renames',
            base,
            hash,
            '--',
          ]
        : [
            'diff-tree',
            '--root',
            '--no-commit-id',
            '--name-status',
            '-r',
            '-z',
            '--no-renames',
            hash,
            '--',
          ]
    );
    const tokens = output.split('\0').filter(Boolean);
    const files: GitFile[] = [];
    for (let i = 0; i < tokens.length; i += 2) {
      if (!tokens[i + 1]) throw new Error('Git 返回了无效的历史文件列表。');
      files.push({ path: tokens[i + 1], status: fileStatus(tokens[i]) });
    }
    return { ok: true, files };
  }

  async commitDiff(
    hash: string,
    file: string,
    compare?: string
  ): Promise<Extract<GitFileDiffResult, { ok: true }>> {
    this.checkPath(file);
    const files = await this.commitFiles(hash, compare);
    if (!files.files.some((entry) => entry.path === file))
      throw new GitOperationError('stale-file', '文件不属于该提交。');
    const base = compare ?? (await this.commitBase(hash));
    const oldText = base ? await this.blob(base, file) : '';
    const newText = await this.blob(hash, file);
    return { ok: true, path: file, oldText, newText };
  }

  async confirmedUpstream(
    status: { branch: string | null; upstream: string | null },
    expected: string
  ): Promise<{ remote: string; merge: string }> {
    if (!status.upstream || status.upstream !== expected)
      throw new GitOperationError(
        'no-upstream',
        'The upstream changed. Refresh and confirm the push target again.'
      );
    const target = await this.upstream(status.branch);
    if (target.remote === '.')
      throw new GitOperationError(
        'no-upstream',
        'Commit and push requires a remote upstream branch.'
      );
    return target;
  }

  private async gitConfig(key: string): Promise<string | null> {
    try {
      return withoutNewline(await text(this.cwd, ['config', '--get', key]));
    } catch {
      return null;
    }
  }

  private async upstream(branch?: string | null): Promise<{ remote: string; merge: string }> {
    if (branch === undefined) branch = (await this.status()).branch;
    if (!branch)
      throw new GitOperationError('no-upstream', '当前 HEAD 未绑定分支，无法使用 upstream。');
    const remote = await this.gitConfig(`branch.${branch}.remote`);
    const merge = await this.gitConfig(`branch.${branch}.merge`);
    if (!remote || !merge)
      throw new GitOperationError(
        'no-upstream',
        '当前分支未配置 upstream，请先在外部 Git 工具中设置跟踪分支。'
      );
    if (remote.startsWith('-') || !merge.startsWith('refs/heads/'))
      throw new GitOperationError('no-upstream', '当前分支的 upstream 配置无效。');
    if (remote !== '.' && !(await text(this.cwd, ['remote'])).split(/\r?\n/).includes(remote)) {
      throw new GitOperationError('no-remote', 'upstream 对应的远端不存在。');
    }
    await run(this.cwd, ['check-ref-format', merge]);
    return { remote, merge };
  }

  async fetch(): Promise<void> {
    await this.assertWritable();
    const remotes = (await text(this.cwd, ['remote'])).trim();
    if (!remotes) throw new GitOperationError('no-remote', '仓库未配置远端。');
    await this.write(['fetch', '--all', '--no-recurse-submodules']);
  }

  private async pullRebases(branch: string | null): Promise<boolean | null> {
    const branchValue = branch ? await this.gitConfig(`branch.${branch}.rebase`) : null;
    const value = branchValue ?? (await this.gitConfig('pull.rebase'));
    return value === null ? null : parsePullRebaseValue(value);
  }

  private async gitVersion(): Promise<[number, number] | null> {
    try {
      return parseGitVersion(await text(this.cwd, ['version']));
    } catch {
      return null;
    }
  }

  private async stashTip(): Promise<string | null> {
    try {
      return (await text(this.cwd, ['rev-parse', '-q', '--verify', 'refs/stash'])).trim() || null;
    } catch {
      return null;
    }
  }

  private async hasUnmerged(): Promise<boolean> {
    try {
      const output = await text(this.cwd, [
        'diff',
        '--name-only',
        '--diff-filter=U',
        '--no-ext-diff',
        '--ignore-submodules=dirty',
      ]);
      return output.trim().length > 0;
    } catch {
      return false;
    }
  }

  // 拉取成功并不表示自动储藏已恢复；Git 会在恢复失败时留下新的储藏。
  private async carried(before: string | null): Promise<GitPullCarried> {
    if (await this.hasUnmerged()) return 'conflicted';
    if ((await this.stashTip()) !== before) return 'kept';
    return 'restored';
  }

  async pull(options?: {
    mode?: GitPullMode;
    target?: { remote: string; merge: string };
    branch?: string | null;
  }): Promise<GitPullResult> {
    const mode = options?.mode ?? 'config';
    const status = await this.assertWritable();
    const branch = options?.branch ?? status.branch;
    const target = options?.target ?? (await this.upstream(status.branch));
    const configuredRebase = mode === 'config' ? await this.pullRebases(branch) : null;
    const rebasing = mode === 'rebase' || configuredRebase === true;
    const mergeAutostash = rebasing ? false : supportsMergeAutostash(await this.gitVersion());
    const args = buildPullArgs({ mode, configuredRebase, mergeAutostash, ...target });
    const beforeStash = await this.stashTip();
    await this.write(args);
    const carried = await this.carried(beforeStash);
    return { carried, warning: carriedWarning(carried) };
  }

  async push(): Promise<void> {
    const target = await this.upstream();
    await this.assertWritable();
    await this.pushRef(target, 'HEAD');
  }

  private async pushRef(
    { remote, merge }: { remote: string; merge: string },
    source: string,
    branchOnly = false
  ): Promise<void> {
    // 显式 refspec 且禁用 mirror，避免用户配置把普通推送升级为 force/mirror。
    await this.write([
      '-c',
      `remote.${remote}.mirror=false`,
      'push',
      '--no-force',
      '--no-mirror',
      ...(branchOnly ? ['--no-follow-tags'] : []),
      '--recurse-submodules=no',
      '--',
      remote,
      `${source}:${merge}`,
    ]);
  }
}
