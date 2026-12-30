import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdtemp, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDesignBundleRelPath, isSyncableDesignRelPath } from '@shared/design/gitSync';
import type { DesignGitSyncError } from '@shared/types/design';
import { isErrno, MAX_FILE_BYTES, MAX_LIST_FILES } from './errors';
import { commandEnvironment } from './process';

export class SyncError extends Error {
  constructor(readonly code: DesignGitSyncError) {
    super(code);
  }
}
export function fail(code: DesignGitSyncError): never {
  throw new SyncError(code);
}
export const lines = (raw: string) => raw.split('\0').filter(Boolean);
export const pathsInput = (names: string[]) => `${names.join('\0')}\0`;

interface Options {
  index?: string;
  input?: string | Buffer;
  fallback?: DesignGitSyncError;
  limit?: number;
}

export class Git {
  constructor(
    readonly cwd: string,
    readonly signal: AbortSignal
  ) {}
  bytes(args: string[], options: Options = {}): Promise<Buffer> {
    this.signal.throwIfAborted();
    const network = args[0] === 'fetch' || args[0] === 'push';
    const env = commandEnvironment({
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'Never',
      SSH_ASKPASS_REQUIRE: 'never',
      SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      ...(options.index ? { GIT_INDEX_FILE: options.index } : {}),
    });
    return new Promise((resolve, reject) => {
      const child = execFile(
        'git',
        [
          '--literal-pathspecs',
          '-c',
          `core.hooksPath=${os.devNull}`,
          '-c',
          'core.fsmonitor=false',
          '-c',
          'submodule.recurse=false',
          ...args,
        ],
        {
          cwd: this.cwd,
          env,
          signal: this.signal,
          timeout: network ? 15000 : 10000,
          encoding: 'buffer',
          maxBuffer: options.limit ?? 8 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (!error) return resolve(stdout);
          const message = stderr.toString();
          let code: DesignGitSyncError =
            options.fallback ?? (network ? 'network_error' : 'git_error');
          if (this.signal.aborted) code = 'cancelled';
          else if (error.code === 'ENOENT') code = 'no_git';
          else if (
            /authentication failed|could not read (?:username|password)|permission denied \(publickey|terminal prompts disabled|returned error: (401|403)/i.test(
              message
            )
          )
            code = 'auth_failed';
          else if (
            /identity unknown|empty ident|auto-detect email|no email was given/i.test(message)
          )
            code = 'identity_required';
          else if (/index\.lock/.test(message)) code = 'busy';
          else if (network && /non-fast-forward|fetch first/.test(message)) code = 'behind';
          // Never project Git diagnostics (including credential-bearing remote URLs) across IPC.
          reject(new SyncError(code));
        }
      );
      child.stdin?.on('error', () => {}); // Early exit is reported via execFile.
      child.stdin?.end(options.input);
    });
  }
  async run(args: string[], options?: Options) {
    return new TextDecoder('utf-8', { fatal: true })
      .decode(await this.bytes(args, options))
      .replace(/\r?\n$/, '');
  }

  async refs(fetch: boolean) {
    const ref = await this.run(['symbolic-ref', '--quiet', 'HEAD'], {
      fallback: 'detached_head',
    });
    if (!ref.startsWith('refs/heads/')) fail('detached_head');
    const branch = ref.slice('refs/heads/'.length);
    const [remote, target, upstream] = (
      await this.run([
        'for-each-ref',
        '--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)',
        ref,
      ])
    ).split('\0');
    if (
      !remote ||
      remote === '.' ||
      remote.startsWith('-') ||
      !target?.startsWith('refs/heads/') ||
      !upstream?.startsWith('refs/remotes/')
    )
      fail('no_remote');
    let offline: 'auth_failed' | 'network_error' | undefined;
    if (fetch) {
      try {
        await this.run(['fetch', '--prune', '--no-recurse-submodules', '--no-tags', '--', remote]);
      } catch (e) {
        if (!(e instanceof SyncError) || (e.code !== 'network_error' && e.code !== 'auth_failed'))
          throw e;
        offline = e.code;
      }
    }
    const [head, tip] = (
      await this.run(['rev-parse', ref, upstream], { fallback: 'no_remote' })
    ).split('\n');
    const [ahead, behind] = (
      await this.run(['rev-list', '--count', '--left-right', `${head}...${tip}`])
    )
      .split(/\s+/)
      .map(Number);
    const refs = { head, tip, branch, ref, remote, target, ahead, behind, offline };
    if (fetch) await this.verifyHead(refs);
    return refs;
  }

  async verifyHead({ ref, head }: { ref: string; head: string }) {
    const [branch, current] = await Promise.all([
      this.run(['symbolic-ref', '--quiet', 'HEAD'], { fallback: 'stale_preview' }),
      this.run(['rev-parse', 'HEAD'], { fallback: 'stale_preview' }),
    ]);
    if (branch !== ref || current !== head) fail('stale_preview');
  }

  async requireIdle() {
    const dir = await this.run(['rev-parse', '--absolute-git-dir']);
    for (const name of [
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'rebase-apply',
      'rebase-merge',
      'index.lock',
    ]) {
      if (
        await lstat(path.join(dir, name)).catch((e) => {
          if (!isErrno(e, 'ENOENT')) throw e;
        })
      )
        fail('busy');
    }
    if (await this.run(['ls-files', '--unmerged', '-z'])) fail('busy');
  }

  async changes(from: string, to: string) {
    const records = lines(
      await this.run(['diff', '--raw', '-z', '--no-abbrev', '--no-renames', from, to, '--'])
    );
    if (records.length > 2 * MAX_LIST_FILES) fail('unsafe_path');
    const changes: Delta[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < records.length; i += 2) {
      const name = records[i + 1];
      const key = name.normalize('NFC').toLowerCase();
      const match =
        /^:(100644|100755|000000) (100644|100755|000000) ([a-f0-9]+) ([a-f0-9]+) [ADM]$/.exec(
          records[i]
        );
      if (!match || seen.has(key)) fail('unsafe_path');
      seen.add(key);
      changes.push({
        name,
        before: match[1] === '000000' ? undefined : match[3],
        after: match[2] === '000000' ? undefined : match[4],
        mode: match[2],
      });
    }
    return changes;
  }

  /** One bounded process even for a whole gallery of image files. */
  async blobs(ids: Set<string>) {
    const blobs = new Map<string, Buffer>();
    if (!ids.size) return blobs;
    const output = await this.bytes(['cat-file', '--batch'], {
      input: `${[...ids].join('\n')}\n`,
      limit: 128 * 1024 * 1024,
    });
    let offset = 0;
    for (const id of ids) {
      const boundary = output.indexOf(10, offset);
      const [oid, type, n] = output.toString('ascii', offset, boundary).split(' ');
      const size = Number(n);
      if (
        oid !== id ||
        type !== 'blob' ||
        !Number.isSafeInteger(size) ||
        size > MAX_FILE_BYTES ||
        boundary + size + 1 >= output.length
      )
        fail('unsafe_path');
      blobs.set(id, output.subarray(boundary + 1, boundary + 1 + size));
      offset = boundary + size + 2;
    }
    return blobs;
  }

  /** Neither staging nor merge preparation may touch the user's real index. */
  async commit(
    head: string,
    message: string,
    prepare: (index: string) => Promise<void>,
    secondParent?: string
  ) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codekiln-sync-'));
    const index = path.join(dir, 'index');
    try {
      await this.run(['read-tree', head], { index });
      await prepare(index);
      const tree = await this.run(['write-tree'], { index });
      return await this.run(
        ['commit-tree', tree, '-p', head, ...(secondParent ? ['-p', secondParent] : []), '-F', '-'],
        { input: `${message}\n` }
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Two-tree read preserves staging outside the change set. Compare-and-swap the ref, and
   * install the prepared index only after all file writes succeed. No MERGE_HEAD is created. */
  async advance(refs: Refs, next: string, write: () => Promise<void>) {
    const { head, ref } = refs;
    const index = path.resolve(this.cwd, await this.run(['rev-parse', '--git-path', 'index']));
    const lock = `${index}.lock`;
    if (!(await lstat(index)).isFile()) fail('unsafe_path');
    await copyFile(index, lock, constants.COPYFILE_EXCL);
    try {
      await this.verifyHead(refs);
      await this.run(['read-tree', '-i', '-m', head, next], { index: lock, fallback: 'busy' });
      await write();
      this.signal.throwIfAborted();
      // Complete the short ref/index transaction even if the owner closes during it.
      const finish = new Git(this.cwd, new AbortController().signal);
      await finish.run(['update-ref', '-m', 'CodeKiln design sync', ref, next, head], {
        fallback: 'stale_preview',
      });
      try {
        await rename(lock, index);
      } catch (error) {
        await finish.run(['update-ref', ref, head, next]);
        throw error;
      }
    } finally {
      await rm(lock, { force: true });
    }
  }
}
export type Refs = Awaited<ReturnType<Git['refs']>>;
export interface Delta {
  name: string;
  before?: string;
  after?: string;
  mode: string;
}

/** Check every existing component, including in-tree symlinks and dangling leaves. */
export async function inspectPath(root: string, name: string) {
  let current = root;
  const parts = name.split('/');
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const info = await lstat(current).catch((e) => {
      if (!isErrno(e, 'ENOENT')) throw e;
    });
    if (!info) return false;
    if (i === parts.length - 1 ? !info.isFile() : !info.isDirectory()) fail('unsafe_path');
  }
  return true;
}

export function bundlePath(name: string, rootIsBundle: boolean) {
  const match = rootIsBundle ? null : /^((?:[^./][^/]*\/)*?[^./][^/]*\.vetd\/)(.+)$/.exec(name);
  const prefix = match?.[1] ?? '';
  const rel = match?.[2] ?? name;
  if (
    (!match && !rootIsBundle) ||
    (prefix && !isDesignBundleRelPath(prefix.slice(0, -1))) ||
    !isSyncableDesignRelPath(rel)
  )
    fail('unsafe_path');
  return { prefix, rel };
}
