import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { parseObjectRef } from '@shared/contextEngine/refs';
import { decodeWikiPage } from '@shared/memory/frontmatter';
import { assertNoSecrets } from '@shared/memory/secretScan';
import {
  MemoryError,
  type PublishToml,
  type ResidentWiki,
  type ReviewedHead,
  type Scope,
  type StoredPage,
} from '@shared/memory/types';
import {
  computeStaleSources,
  computeWikiContentVersion,
  validWikiSlug,
} from '@shared/memory/wikiHash';
import { parse, stringify } from 'smol-toml';
import { withMemoryLock } from './lock';
import { scopeDirectory } from './paths';

export interface WikiCommit {
  scope: Scope;
  projectKey?: string;
  base?: number;
  origin: string;
  runId: string;
  summary: string;
  manifestRevision: number;
  pages: Record<string, string>;
  consumed: Record<string, string>;
  reviewedHead?: ReviewedHead;
}
const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');
const missing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';
function broken(): never {
  throw new MemoryError('InvalidFile', 'Invalid or unreadable wiki version');
}
function validatedPage(raw: string, projectKey?: string) {
  const page = decodeWikiPage(raw);
  const { title, summary, sources } = page.header;
  if (
    !title.trim() ||
    [...title].length > 80 ||
    [...summary].length > 80 ||
    /[\ud800-\udfff]/u.test(raw)
  )
    broken();
  for (const source of sources) {
    let ref: ReturnType<typeof parseObjectRef>;
    try {
      ref = parseObjectRef(source);
    } catch {
      broken();
    }
    if (ref.kind === 'message') {
      if (!ref.sessionId) broken();
    } else if (
      (ref.projectKey && ref.projectKey !== projectKey) ||
      ((ref.kind === 'event' || ref.kind === 'delivery') && !ref.projectKey)
    )
      broken();
  }
  return page;
}
function name(version: number) {
  if (!Number.isSafeInteger(version) || version < 1) broken();
  return `v${String(version).padStart(4, '0')}`;
}
function versionNumber(text: string) {
  const n = Number(text.trim().slice(1));
  if (name(n) !== text.trim()) broken();
  return n;
}

/** Paths are derived by Main; never follow a replaced directory or leaf. */
async function checkDirectory(root: string, dir: string, create = false) {
  const rel = relative(root, dir);
  if (!rel || rel.startsWith('..') || rel.includes(':')) broken();
  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    if (create)
      await mkdir(current, { mode: 0o700 }).catch((error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      });
    const st = await lstat(current);
    if (!st.isDirectory() || st.isSymbolicLink()) broken();
  }
}
async function safeRead(file: string) {
  const before = await lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.size > 4 * 1024 * 1024) broken();
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size)
      broken();
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await handle.readFile()
    );
  } finally {
    await handle.close();
  }
}
export async function writeSynced(file: string, raw: string) {
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(raw, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
function parseMeta(raw: string, version: number): PublishToml {
  const m = parse(raw);
  if (
    Object.keys(m).some(
      (k) =>
        ![
          'version',
          'base',
          'origin',
          'content_version',
          'run_id',
          'manifest_revision',
          'summary',
          'reviewed_head',
          'published_at',
        ].includes(k)
    ) ||
    m.version !== version ||
    (m.base !== undefined &&
      (typeof m.base !== 'number' ||
        !Number.isSafeInteger(m.base) ||
        m.base < 1 ||
        m.base >= version)) ||
    typeof m.content_version !== 'string' ||
    !/^([\da-f]{64})?$/.test(m.content_version) ||
    typeof m.origin !== 'string' ||
    typeof m.run_id !== 'string' ||
    typeof m.summary !== 'string' ||
    typeof m.published_at !== 'string' ||
    typeof m.manifest_revision !== 'number' ||
    !Number.isSafeInteger(m.manifest_revision)
  )
    broken();
  const head = m.reviewed_head;
  if (
    head !== undefined &&
    (!head ||
      typeof head !== 'object' ||
      !('ref' in head) ||
      !('oid' in head) ||
      typeof head.ref !== 'string' ||
      typeof head.oid !== 'string' ||
      Object.keys(head).length !== 2)
  )
    broken();
  return {
    version,
    base: m.base,
    content_version: m.content_version,
    origin: m.origin,
    run_id: m.run_id,
    summary: m.summary,
    published_at: m.published_at,
    manifest_revision: m.manifest_revision,
    ...(head && typeof head.ref === 'string' && typeof head.oid === 'string'
      ? { reviewed_head: { ref: head.ref, oid: head.oid } }
      : {}),
  };
}

export class WikiStore {
  private readonly wikiCache = new Map<string, { stamp: string; value: ResidentWiki }>();
  constructor(protected readonly userData: string) {}
  private directory(scope: Scope, key?: string) {
    if (scope === 'project' && (!key || !/^[a-f0-9]{64}$/.test(key)))
      throw new MemoryError('ScopeDenied', 'Invalid project identity');
    return join(scopeDirectory(this.userData, scope, key), 'wiki');
  }
  private async current(dir: string) {
    try {
      await checkDirectory(this.userData, dir);
      return versionNumber(await safeRead(join(dir, 'CURRENT')));
    } catch (error) {
      if (missing(error)) return;
      broken();
    }
  }
  async readWikiMeta(scope: Scope, key?: string, version?: number) {
    const dir = this.directory(scope, key);
    const n = version ?? (await this.current(dir));
    if (!n) return;
    const folder = join(dir, 'versions', name(n));
    try {
      await checkDirectory(this.userData, folder);
      return parseMeta(await safeRead(join(folder, 'publish.toml')), n);
    } catch {
      broken();
    }
  }
  async readWikiVersion(
    scope: Scope,
    key?: string,
    version?: number,
    fresh = false
  ): Promise<ResidentWiki | undefined> {
    const root = this.directory(scope, key);
    const n = version ?? (await this.current(root));
    if (n === undefined) return;
    const dir = join(root, 'versions', name(n));
    try {
      await checkDirectory(this.userData, join(dir, 'pages'));
      const files = (await readdir(join(dir, 'pages'))).sort();
      if (files.some((f) => !f.endsWith('.md') || !validWikiSlug(f.slice(0, -3)))) broken();
      const stamp = (
        await Promise.all(
          ['publish.toml', 'consumed.toml', ...files.map((f) => join('pages', f))].map(
            async (f) => {
              const stat = await lstat(join(dir, f));
              if (!stat.isFile() || stat.isSymbolicLink()) broken();
              return `${f}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
            }
          )
        )
      ).join('|');
      const cached = this.wikiCache.get(dir);
      if (!fresh && cached?.stamp === stamp) return structuredClone(cached.value);
      const meta = parseMeta(await safeRead(join(dir, 'publish.toml')), n);
      const consumed: Record<string, string> = {};
      for (const [id, hash] of Object.entries(parse(await safeRead(join(dir, 'consumed.toml'))))) {
        if (!/^n\d{4,}$/.test(id) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))
          broken();
        consumed[id] = hash;
      }
      const rawPages: Record<string, string> = {};
      const pages: StoredPage[] = [];
      for (const file of files) {
        const slug = file.slice(0, -3),
          raw = await safeRead(join(dir, 'pages', file));
        assertNoSecrets(raw);
        const { header, body } = validatedPage(raw, key);
        const ref = `${scope === 'global' ? 'global' : `project:${key}`}:wiki/${slug}`;
        rawPages[slug] = raw;
        pages.push({ ref, slug, header, body, raw, content_hash: digest(raw), staleSources: [] });
      }
      if ((await computeWikiContentVersion(rawPages)) !== meta.content_version) broken();
      const value: ResidentWiki = { scope, projectKey: key, meta, pages, consumed };
      if (this.wikiCache.size >= 24) this.wikiCache.clear();
      this.wikiCache.set(dir, { stamp, value });
      return structuredClone(value);
    } catch {
      broken();
    }
  }
  async readWikiPage(ref: string, version?: number): Promise<StoredPage> {
    const r = parseObjectRef(ref);
    if (r.kind !== 'wiki') throw new MemoryError('InvalidArguments', 'Expected a wiki page');
    const scope = r.projectKey ? 'project' : 'global';
    const wiki = await this.readWikiVersion(scope, r.projectKey, version, true);
    const page = wiki?.pages.find((p) => p.slug === r.slug);
    if (!page || !wiki) throw new MemoryError('UnknownRef', 'Unknown wiki page');
    const expected: Record<string, string> = {},
      current: Record<string, string | undefined> = {};
    for (const source of page.header.sources) {
      const note = parseObjectRef(source);
      if (
        note.kind !== 'memory' ||
        !note.id.startsWith('n') ||
        !note.projectKey ||
        note.projectKey !== r.projectKey ||
        !wiki.consumed[note.id]
      )
        continue;
      expected[source] = wiki.consumed[note.id];
      const dir = join(scopeDirectory(this.userData, 'project', note.projectKey), 'notes');
      try {
        await checkDirectory(this.userData, dir);
        const raw = await safeRead(join(dir, `${note.id}.md`));
        current[source] = /^status\s*=\s*["']invalid["']/m.test(raw.split(/\r?\n\+\+\+/)[0])
          ? 'invalidated'
          : digest(raw);
      } catch (error) {
        current[source] = missing(error) ? undefined : 'unreadable';
      }
    }
    return { ...page, staleSources: computeStaleSources(expected, current) };
  }
  /** Only CURRENT confers visibility. An interrupted directory rename is never a publication. */
  async commitWikiVersion(
    input: WikiCommit,
    underLock?: () => Promise<void>
  ): Promise<PublishToml> {
    const { scope, projectKey: key, pages, consumed } = input;
    const root = this.directory(scope, key);
    assertNoSecrets(input.summary);
    for (const [slug, text] of Object.entries(pages)) {
      if (!validWikiSlug(slug) || Buffer.byteLength(text) > 4 * 1024 * 1024) broken();
      assertNoSecrets(text);
      validatedPage(text, key);
    }
    for (const [id, hash] of Object.entries(consumed))
      if (!/^n\d{4,}$/.test(id) || !/^[a-f0-9]{64}$/.test(hash)) broken();
    const content_version = await computeWikiContentVersion(pages);
    await checkDirectory(this.userData, join(root, 'versions'), true);
    return withMemoryLock(dirname(root), async () => {
      if ((await this.current(root)) !== input.base)
        throw new MemoryError('Conflict', 'wiki_base_changed');
      await underLock?.();
      const versions = join(root, 'versions');
      await checkDirectory(this.userData, versions);
      let version = (input.base ?? 0) + 1;
      const taken = new Set(await readdir(versions));
      while (taken.has(name(version))) version++;
      const staging = join(versions, `.publish-${randomUUID()}`),
        pointer = join(root, `.CURRENT-${randomUUID()}`);
      const meta: PublishToml = {
        version,
        content_version,
        origin: input.origin,
        run_id: input.runId,
        summary: input.summary,
        published_at: new Date().toISOString(),
        manifest_revision: input.manifestRevision,
        ...(input.base ? { base: input.base } : {}),
        ...(input.reviewedHead ? { reviewed_head: input.reviewedHead } : {}),
      };
      const metadata = stringify(meta);
      parseMeta(metadata, version);
      try {
        await mkdir(staging, { mode: 0o700 });
        await mkdir(join(staging, 'pages'), { mode: 0o700 });
        for (const [slug, raw] of Object.entries(pages))
          await writeSynced(join(staging, 'pages', `${slug}.md`), raw);
        await writeSynced(join(staging, 'publish.toml'), metadata);
        await writeSynced(join(staging, 'consumed.toml'), stringify(consumed));
        await rename(staging, join(versions, name(version)));
        await writeSynced(pointer, `${name(version)}\n`);
        await rename(pointer, join(root, 'CURRENT'));
        return meta;
      } finally {
        await rm(pointer, { force: true });
        await rm(staging, { recursive: true, force: true, maxRetries: 3 });
      }
    });
  }
  /** Walk the CURRENT -> base version chain and return metadata if `runId` committed. */
  async wikiRunCommitted(
    scope: Scope,
    projectKey: string | undefined,
    runId: string
  ): Promise<PublishToml | undefined> {
    let meta = await this.readWikiMeta(scope, projectKey);
    const seen = new Set<number>();
    while (meta) {
      if (seen.has(meta.version)) broken();
      seen.add(meta.version);
      if (meta.run_id === runId) return meta;
      meta = meta.base ? await this.readWikiMeta(scope, projectKey, meta.base) : undefined;
    }
    return undefined;
  }
  async publishWikiDream(input: WikiCommit, verify: () => Promise<void>) {
    const existing = await this.wikiRunCommitted(input.scope, input.projectKey, input.runId);
    if (existing)
      return {
        state: 'already_committed' as const,
        version: existing.version,
        content_version: existing.content_version,
      };
    const saved = await this.commitWikiVersion(input, verify);
    return {
      state: 'published' as const,
      version: saved.version,
      content_version: saved.content_version,
    };
  }
}
