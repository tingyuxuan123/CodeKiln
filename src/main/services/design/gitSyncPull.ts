import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  classifyDesignSyncChanges,
  type DesignSyncManifest,
  designSyncChange,
  isDesignSyncManifest,
  isDesignSyncText,
  mergeDesignManifestThreeWay,
  normalizeTextForSync,
} from '@shared/design/gitSync';
import type {
  DesignGitConflictChoice,
  DesignGitPullPreview,
  DesignGitSyncRequest,
  DesignGitSyncResult,
} from '@shared/types/design';
import { readBounded } from './files';
import {
  bundlePath,
  type Delta,
  fail,
  type Git,
  inspectPath,
  lines,
  type Refs,
} from './gitSyncRepo';

type Pull = Extract<DesignGitSyncRequest, { op: 'previewPull' | 'applyPull' | 'pullProject' }>;
type Choices = Record<string, DesignGitConflictChoice>;
type FileData = Buffer | undefined;
interface Entry extends Delta {
  rel: string;
  active: boolean;
  base: FileData;
  local: FileData;
  remote: FileData;
  desired: FileData;
}
const same = (a: FileData, b: FileData) => a === b || (!!a && !!b && a.equals(b));
function hash(rel: string, bytes: Buffer) {
  return createHash('sha256')
    .update(isDesignSyncText(rel) ? normalizeTextForSync(bytes.toString()) : bytes)
    .digest('hex');
}
function manifest(bytes: Buffer): DesignSyncManifest {
  try {
    const data: unknown = JSON.parse(bytes.toString());
    if (isDesignSyncManifest(data)) return data;
  } catch {
    /* Never install a partial manifest. */
  }
  return fail('unsafe_path');
}
async function current(git: Git, name: string) {
  return (await inspectPath(git.cwd, name)) ? readBounded(path.join(git.cwd, name)) : undefined;
}

const frameMap = (doc: DesignSyncManifest) => new Map(doc.frames.map((frame) => [frame.id, frame]));

/** A deleted board needs both halves restored even if the remote edited only one of them. */
function missingCounterparts(entries: Entry[]) {
  const active = new Map(entries.filter((e) => e.active).map((e) => [e.rel, e]));
  const doc = active.get('design.json');
  const missing = new Set<string>();
  if (!doc) {
    for (const e of active.values()) {
      if (e.rel.startsWith('frames/') && !e.local && e.base && e.remote) missing.add('design.json');
    }
  } else if (doc.base && doc.local && doc.remote) {
    const before = frameMap(manifest(doc.base));
    const local = frameMap(manifest(doc.local));
    for (const frame of manifest(doc.remote).frames) {
      const rel = `frames/${frame.id}.tsx`;
      if (
        !active.has(rel) &&
        !local.has(frame.id) &&
        before.has(frame.id) &&
        !isDeepStrictEqual(before.get(frame.id), frame)
      )
        missing.add(rel);
    }
  }
  return missing;
}

async function load(git: Git, refs: Refs, prefix?: string) {
  const base = refs.ahead
    ? await git.run(['merge-base', refs.head, refs.tip], { fallback: 'project_conflict' })
    : refs.head;
  const changes = await git.changes(base, refs.tip);
  const rootIsBundle = /\.vetd$/.test(path.basename(git.cwd));
  const staged = new Set(
    lines(await git.run(['diff', '--cached', '--name-only', '-z', '--no-renames', 'HEAD']))
  );
  const entries: Entry[] = [];
  let total = 0;
  async function include(deltas: Delta[]) {
    const ids = new Set<string>();
    const files = deltas.map((delta) => {
      const { prefix: bundle, rel } = bundlePath(delta.name, rootIsBundle);
      if (staged.has(delta.name)) fail('project_conflict');
      if (delta.before) ids.add(delta.before);
      if (delta.after) ids.add(delta.after);
      return { ...delta, rel, active: prefix === bundle };
    });
    const blobs = await git.blobs(ids);
    for (const file of files) {
      const local = await current(git, file.name);
      total += local?.length ?? 0;
      if (total > 128 * 1024 * 1024) fail('unsafe_path');
      const before = file.before ? blobs.get(file.before) : undefined;
      const remote = file.after ? blobs.get(file.after) : undefined;
      if (remote && isDesignSyncText(file.rel) && /^<{7}(?: |$)/m.test(remote.toString()))
        fail('unsafe_path');
      if (remote && file.rel === 'design.json') manifest(remote);
      if (
        !file.active &&
        !same(before, local) &&
        !(local && before && hash(file.rel, local) === hash(file.rel, before))
      )
        fail('project_conflict');
      entries.push({ ...file, base: before, local, remote, desired: remote });
    }
  }
  await include(changes);
  if (prefix === undefined) return entries;
  const missing = missingCounterparts(entries);
  if (missing.size) {
    const listing = await git.run([
      'ls-tree',
      '-z',
      '-r',
      refs.tip,
      '--',
      `${prefix}design.json`,
      `${prefix}frames/`,
    ]);
    const extra: Delta[] = [];
    for (const record of lines(listing)) {
      const tab = record.indexOf('\t');
      const name = record.slice(tab + 1);
      if (!name.startsWith(prefix) || !missing.delete(name.slice(prefix.length))) continue;
      const [mode, type, oid] = record.slice(0, tab).split(' ');
      if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) fail('unsafe_path');
      // Absent from the remote diff means this exact blob was also in the common ancestor.
      extra.push({ name, mode, before: oid, after: oid });
    }
    if (missing.size) fail('unsafe_path');
    await include(extra);
  }
  return entries;
}

async function planPull(git: Git, refs: Refs, entries: Entry[], prefix: string, choices: Choices) {
  const fingerprint = createHash('sha256').update(
    JSON.stringify([git.cwd, prefix, refs.branch, refs.head, refs.tip])
  );
  const base = new Map<string, string>();
  const local = new Map<string, string>();
  const remote = new Map<string, string>();
  const titles = new Map<string, string>();
  for (const entry of entries) {
    const { name, rel } = entry;
    fingerprint.update(JSON.stringify([name, entry.local?.length ?? null]));
    if (entry.local) fingerprint.update(entry.local);
    if (!entry.active) continue;
    for (const [key, map] of [
      ['base', base],
      ['local', local],
      ['remote', remote],
    ] as const) {
      const bytes = entry[key];
      if (bytes) map.set(rel, hash(rel, bytes));
    }
  }
  const doc = entries.find((e) => e.active && e.rel === 'design.json');
  const localDoc = doc ? doc.local : await current(git, `${prefix}design.json`);
  const ours = localDoc && manifest(localDoc);
  const theirs = doc?.remote && manifest(doc.remote);
  for (const data of [ours, theirs]) {
    for (const frame of data?.frames ?? [])
      if (frame.title) titles.set(`frames/${frame.id}.tsx`, frame.title);
  }
  const { incoming, conflicts } = classifyDesignSyncChanges(base, local, remote, titles);
  const unresolved = new Set(conflicts.map((c) => c.rel));
  const updated = new Set<string>();
  for (const e of entries) {
    if (!e.active) continue;
    if (
      remote.get(e.rel) === base.get(e.rel) ||
      remote.get(e.rel) === local.get(e.rel) ||
      choices[e.rel] === 'local'
    )
      e.desired = e.local;
  }
  if (doc?.base && ours && theirs) {
    const ancestor = manifest(doc.base);
    const meta = mergeDesignManifestThreeWay(ancestor, ours, theirs);
    if (!meta.conflictedRootFields.length) unresolved.delete('design.json');
    for (const id of meta.conflictedFrameIds) unresolved.add(`frames/${id}.tsx`);
    // A deletion takes both the source and its frame entry. Respect the same decision even
    // when only one of the two had a textual conflict (e.g. move vs remote delete).
    const merged = mergeDesignManifestThreeWay(ancestor, ours, theirs, choices).merged;
    const paired = new Map<string, DesignSyncManifest>();
    for (const e of entries) {
      if (!e.active || !e.rel.startsWith('frames/') || (e.local && e.remote)) continue;
      const choice = choices[e.rel];
      if (!choice) continue;
      e.desired = choice === 'local' ? e.local : e.remote;
      paired.set(e.rel.slice(7, -4), choice === 'local' ? ours : theirs);
    }
    if (paired.size) {
      merged.frames = merged.frames.filter((frame) => !paired.has(frame.id));
      for (const source of [ours, theirs]) {
        source.frames.forEach((frame, index) => {
          if (paired.get(frame.id) === source) merged.frames.splice(index, 0, frame);
        });
      }
    }
    // A geometry edit changes design.json alone. Report its board just once, and only
    // count it in the success toast if the chosen layout differs from the local one.
    const listed = new Set(incoming.map((change) => change.rel));
    const before = frameMap(ancestor);
    const here = frameMap(ours);
    const there = frameMap(theirs);
    const applied = frameMap(merged);
    for (const id of new Set([...before.keys(), ...there.keys()])) {
      const rel = `frames/${id}.tsx`;
      if (!isDeepStrictEqual(here.get(id), applied.get(id))) updated.add(rel);
      if (
        listed.has(rel) ||
        isDeepStrictEqual(before.get(id), there.get(id)) ||
        isDeepStrictEqual(here.get(id), there.get(id))
      )
        continue;
      const status = !before.has(id) ? 'added' : !there.has(id) ? 'deleted' : 'modified';
      incoming.push(designSyncChange(rel, status, titles));
    }
    doc.desired = isDeepStrictEqual(merged, theirs)
      ? doc.remote
      : isDeepStrictEqual(merged, ours)
        ? doc.local
        : Buffer.from(`${JSON.stringify(merged, null, 2)}\n`);
  }
  const dirty =
    refs.ahead ||
    (refs.behind &&
      (await git.run(['status', '--porcelain=v1', '-z', '-uall', '--', prefix || '.'])));
  const manual =
    !!dirty ||
    entries.some(
      (e) => !same(e.desired, e.remote) || (!same(e.local, e.base) && (!e.base || !e.local))
    );
  const preview: DesignGitPullPreview = {
    mode: !refs.behind
      ? 'up_to_date'
      : unresolved.size
        ? 'conflict'
        : manual
          ? 'auto_merge'
          : 'fast_forward',
    incoming,
    conflicts: [...unresolved].map((rel) => designSyncChange(rel, 'conflict', titles)),
    previewId: fingerprint.digest('hex'),
  };
  for (const e of entries) if (e.active && !same(e.local, e.desired)) updated.add(e.rel);
  return { preview, updated: incoming.filter((change) => updated.has(change.rel)) };
}

async function replace(git: Git, e: Entry, before: FileData, after: FileData) {
  const target = path.join(git.cwd, e.name);
  if (!same(await current(git, e.name), before)) fail('stale_preview');
  if (!after) return rm(target);
  await mkdir(path.dirname(target), { recursive: true });
  if (!before) return writeFile(target, after, { flag: 'wx' });
  const temp = path.join(path.dirname(target), `.sync-${randomUUID()}`);
  await writeFile(temp, after, { flag: 'wx' });
  try {
    if (!same(await current(git, e.name), before)) fail('stale_preview');
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

async function applyMerged(git: Git, refs: Refs, entries: Entry[]) {
  // With no local commits we fast-forward the index/ref and keep edits unstaged. Divergence
  // needs a two-parent tree. Only the chosen incoming paths participate in that tree.
  const next = !refs.ahead
    ? refs.tip
    : await git.commit(
        refs.head,
        '同步设计更新',
        async (index) => {
          const updates: string[] = [];
          for (const e of entries) {
            const oid = !e.desired
              ? null
              : same(e.desired, e.remote)
                ? e.after
                : await git.run(['hash-object', '-w', '--stdin'], { input: e.desired });
            const mode = e.mode === '000000' ? '100644' : e.mode;
            updates.push(
              `${oid ? `${mode} ${oid}` : `0 ${'0'.repeat(refs.head.length)}`}\t${e.name}`
            );
          }
          if (updates.length)
            await git.run(['update-index', '-z', '--index-info'], {
              index,
              input: `${updates.join('\0')}\0`,
            });
        },
        refs.tip
      );
  const written: Entry[] = [];
  try {
    await git.advance(refs, next, async () => {
      for (const e of entries) {
        git.signal.throwIfAborted();
        if (same(e.local, e.desired)) continue;
        await replace(git, e, e.local, e.desired);
        written.push(e);
      }
    });
  } catch (error) {
    for (const e of written.reverse()) await replace(git, e, e.desired, e.local);
    throw error;
  }
}

export async function pullDesign(
  git: Git,
  refs: Refs,
  prefix: string | undefined,
  req: Pull
): Promise<DesignGitSyncResult> {
  if (req.op === 'pullProject' && refs.ahead && refs.behind) fail('project_conflict');
  const entries = refs.behind ? await load(git, refs, prefix) : [];
  let plan: Awaited<ReturnType<typeof planPull>> | undefined;
  if (req.op !== 'pullProject' && prefix !== undefined) {
    const choices = req.op === 'applyPull' ? (req.resolutions ?? {}) : {};
    plan = await planPull(git, refs, entries, prefix, choices);
    const { preview } = plan;
    if (req.op === 'previewPull') return { ok: true, preview };
    if (req.previewId !== preview.previewId) fail('stale_preview');
    const needed = new Set(preview.conflicts.map((c) => c.rel));
    if (Object.keys(choices).some((key) => !needed.has(key))) fail('invalid_request');
    for (const rel of needed) if (!Object.hasOwn(choices, rel)) fail('conflict');
  }
  if (!refs.behind) return { ok: true, updated: [] };
  if (!plan || plan.preview.mode === 'fast_forward') {
    await git.verifyHead(refs);
    await git.run(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', refs.tip], {
      fallback: 'project_conflict',
    });
  } else {
    await applyMerged(git, refs, entries);
  }
  return { ok: true, updated: plan?.updated ?? [] };
}
