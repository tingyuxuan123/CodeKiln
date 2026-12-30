import { randomUUID } from 'node:crypto';
import { readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  buildDefaultPublishMessage,
  designSyncChange,
  isDesignSyncManifest,
  isSyncableDesignRelPath,
  parsePorcelainForDesign,
} from '@shared/design/gitSync';
import { DESIGN_IGNORE_LINES, mergeIgnoreLines } from '@shared/design/ignore';
import { createRedactor } from '@shared/log/redact';
import type {
  DesignGitSyncRequest,
  DesignGitSyncResult,
  DesignGitSyncStatus,
} from '@shared/types/design';
import { MAX_LIST_FILES } from './errors';
import { readBounded } from './files';
import { pullDesign } from './gitSyncPull';
import { fail, Git, inspectPath, lines, pathsInput, type Refs, SyncError } from './gitSyncRepo';
import { designDirectory, resolveDesignRoot } from './roots';
import { contained } from './security';

const redact = createRedactor();
const privateEntries = new Set(DESIGN_IGNORE_LINES.map((line) => line.replace(/\/$/, '')));
async function checkBundle(dir: string) {
  let count = 0;
  async function visit(current: string) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || ++count > MAX_LIST_FILES) fail('unsafe_path');
      if (entry.isDirectory() && !privateEntries.has(entry.name) && entry.name !== '.git')
        await visit(path.join(current, entry.name));
    }
  }
  await visit(dir);
}
async function ensureIgnore(dir: string) {
  const file = path.join(dir, '.gitignore');
  const existing = (await inspectPath(dir, '.gitignore'))
    ? (await readBounded(file)).toString()
    : null;
  const merged = mergeIgnoreLines(existing);
  if (merged === null) return;
  if (existing === null) return writeFile(file, merged, { flag: 'wx' });
  const temp = path.join(dir, `.ignore-${randomUUID()}`);
  await writeFile(temp, merged, { flag: 'wx' });
  try {
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

async function localState(git: Git, prefix: string) {
  const titles = new Map<string, string>();
  if (await inspectPath(git.cwd, `${prefix}design.json`)) {
    const text = (await readBounded(path.join(git.cwd, prefix, 'design.json'))).toString();
    try {
      const doc: unknown = JSON.parse(text);
      if (isDesignSyncManifest(doc)) {
        for (const frame of doc.frames)
          if (frame.title) titles.set(`frames/${frame.id}.tsx`, frame.title);
      }
    } catch {
      /* A partial external write must not hide repository status. */
    }
  }
  const stdout = await git.run([
    'status',
    '--porcelain=v1',
    '--no-renames',
    '-z',
    '-uall',
    '--',
    prefix || '.',
  ]);
  return { titles, changes: parsePorcelainForDesign(stdout, prefix, titles) };
}

async function status(git: Git, refs: Refs, prefix?: string): Promise<DesignGitSyncStatus> {
  const { branch, ahead: aheadCount, behind: behindCount, tip, offline } = refs;
  const { changes, titles }: Awaited<ReturnType<typeof localState>> =
    prefix === undefined ? { changes: [], titles: new Map() } : await localState(git, prefix);
  if (aheadCount && prefix !== undefined) {
    const seen = new Set(changes.map((c) => c.rel));
    const base = behindCount ? await git.run(['merge-base', refs.head, tip]) : tip;
    for (const delta of await git.changes(base, refs.head)) {
      const rel = delta.name.slice(prefix.length);
      if (delta.name.startsWith(prefix) && isSyncableDesignRelPath(rel) && !seen.has(rel))
        changes.push(
          designSyncChange(
            rel,
            !delta.before ? 'added' : !delta.after ? 'deleted' : 'modified',
            titles
          )
        );
    }
  }
  const ahead = !!(aheadCount || changes.length);
  const [author, subject, timestamp] = (
    await git.run(['log', '-1', '--format=%an%x00%s%x00%ct', tip, '--', prefix || '.'])
  ).split('\0');
  return {
    state: offline
      ? 'offline'
      : behindCount
        ? ahead
          ? 'diverged'
          : 'behind'
        : ahead
          ? 'ahead'
          : 'synced',
    reason: offline,
    branch,
    aheadCount,
    behindCount,
    localChanges: changes,
    checkedAt: Date.now(),
    ...(timestamp
      ? {
          remoteHead: {
            author: redact(author).slice(0, 200),
            subject: redact(subject).slice(0, 500),
            timestamp: Number(timestamp) * 1000,
          },
        }
      : {}),
  };
}

async function publish(
  git: Git,
  refs: Refs,
  prefix: string,
  message?: string
): Promise<DesignGitSyncResult> {
  if (refs.behind) fail('behind');
  const dir = path.join(git.cwd, prefix);
  await checkBundle(dir);
  const owns = (name: string) =>
    name.startsWith(prefix) && isSyncableDesignRelPath(name.slice(prefix.length));
  // Pushing a ref also exposes older unpushed commits, even if a later commit removed the file.
  if (refs.ahead) {
    const history = await git.run([
      'log',
      '--format=',
      '-z',
      '--name-only',
      '--no-renames',
      '--cc',
      `${refs.tip}..${refs.head}`,
    ]);
    if (
      lines(history).some((name) => !owns(name)) ||
      (await git.changes(refs.tip, refs.head)).some((d) => !owns(d.name))
    )
      fail('project_conflict');
  }
  await ensureIgnore(dir);
  const { changes } = await localState(git, prefix);
  if (!changes.length && !refs.ahead) fail('nothing_to_publish');
  let next = refs.head;
  if (changes.length) {
    const names = changes.map((change) => prefix + change.rel);
    if (names.length > MAX_LIST_FILES) fail('unsafe_path');
    for (const name of names) await inspectPath(git.cwd, name);
    const note =
      message?.trim() || buildDefaultPublishMessage(path.basename(dir, '.vetd'), changes);
    next = await git.commit(refs.head, note, async (index) => {
      await git.run(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        index,
        input: pathsInput(names),
      });
      const tree = await git.run(['write-tree'], { index });
      const staged = await git.changes(refs.head, tree);
      if (!staged.length) fail('nothing_to_publish');
      const expected = new Set(names);
      if (staged.some((d) => !owns(d.name) || !expected.has(d.name))) fail('unsafe_path');
    });
    await git.advance(refs, next, async () => {});
  }
  // Pin both ends. Neither push.default nor a concurrently switched branch can expand this push.
  await git.run([
    'push',
    '--no-follow-tags',
    '--recurse-submodules=no',
    '--',
    refs.remote,
    `${next}:${refs.target}`,
  ]);
  return { ok: true, updated: changes };
}

async function location(req: DesignGitSyncRequest) {
  const root = (await resolveDesignRoot(req.root)).path;
  const rel = req.op === 'pullProject' ? undefined : req.designRel;
  const dir = rel === undefined ? root : await designDirectory(req.root, rel);
  if (path.relative(path.resolve(root, rel ?? ''), dir) !== '') fail('unsafe_path');
  return { root, dir, rel };
}

export class DesignGitSyncService {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly jobs = new Map<AbortController, number>();

  async request(owner: number, req: DesignGitSyncRequest): Promise<DesignGitSyncResult> {
    const controller = new AbortController();
    const { signal } = controller;
    this.jobs.set(controller, owner);
    try {
      const { root, dir, rel } = await location(req);
      const top = await realpath(
        await new Git(dir, signal).run(['rev-parse', '--show-toplevel'], { fallback: 'not_repo' })
      );
      // Git discovers ancestor repositories too. A session rooted below one has no authority there.
      if (!contained(root, top) || !contained(top, dir)) fail('not_repo');
      const key = process.platform === 'linux' ? top : top.normalize().toLowerCase();
      const previous = this.queues.get(key);
      const turn = Promise.withResolvers<void>();
      this.queues.set(key, turn.promise);
      try {
        await previous;
        const git = new Git(top, signal);
        const refs = await git.refs(req.op !== 'status' || !!req.fetch);
        const relative = path.relative(top, dir).split(path.sep).join('/');
        const prefix = relative ? `${relative}/` : '';
        if (req.op === 'status')
          return {
            ok: true,
            status: await status(git, refs, rel === undefined ? undefined : prefix),
          };
        if (refs.offline) fail(refs.offline);
        await git.requireIdle();
        if ((await location(req)).dir !== dir) fail('stale_preview');
        if (req.op === 'publish') return await publish(git, refs, prefix, req.message);
        return await pullDesign(git, refs, req.op === 'pullProject' ? undefined : prefix, req);
      } finally {
        turn.resolve();
        if (this.queues.get(key) === turn.promise) this.queues.delete(key);
      }
    } catch (e) {
      const error = signal.aborted ? 'cancelled' : e instanceof SyncError ? e.code : 'git_error';
      if (
        req.op === 'status' &&
        (error === 'no_git' ||
          error === 'not_repo' ||
          error === 'no_remote' ||
          error === 'detached_head')
      )
        return {
          ok: true,
          status: {
            state: 'unavailable',
            reason: error,
            aheadCount: 0,
            behindCount: 0,
            localChanges: [],
            checkedAt: Date.now(),
          },
        };
      return { ok: false, error };
    } finally {
      this.jobs.delete(controller);
    }
  }

  releaseOwner(owner: number) {
    for (const [controller, id] of this.jobs) if (id === owner) controller.abort();
  }
  dispose() {
    for (const controller of this.jobs.keys()) controller.abort();
  }
}
