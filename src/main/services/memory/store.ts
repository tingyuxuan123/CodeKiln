import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { isMemoryId, parseObjectRef } from '@shared/contextEngine/refs';
import { decodeEntry, encodeEntry } from '@shared/memory/frontmatter';
import { assertNoSecrets } from '@shared/memory/secretScan';
import {
  type EntryDraft,
  type Kind,
  type ManualMemoryInput,
  type MemoryEntry,
  MemoryError,
  type MemoryReceipt,
  type MemoryResident,
  type MemoryWriteRequest,
  type QuoteSource,
  type ResidentWiki,
  type Scope,
  type StoredEntry,
  type StoredPage,
} from '@shared/memory/types';
import {
  parseManualMemoryEntry,
  parseMemoryWriteRequest,
  validateWrite,
} from '@shared/memory/validate';
import { withMemoryLock } from './lock';
import { assertSafePath, ensureSafeDirectory, isProjectKey, scopeDirectory } from './paths';
import { WikiStore } from './wikiStore';

interface KindInfo {
  kind: Kind;
  dir: string;
  prefix: string;
}

const KIND_TABLE: readonly KindInfo[] = [
  { kind: 'note', dir: 'notes', prefix: 'n' },
  { kind: 'user_rule', dir: 'user-rules', prefix: 'u' },
  { kind: 'proposal', dir: 'proposals', prefix: 'q' },
  { kind: 'lesson', dir: 'lessons', prefix: 'e' },
  { kind: 'fact', dir: 'facts', prefix: 'f' },
  { kind: 'procedure', dir: 'procedures', prefix: 'p' },
];
const RESIDENT_KINDS = KIND_TABLE.filter(
  (info) => info.kind === 'user_rule' || info.kind === 'lesson'
);
const LESSON_INFO = KIND_TABLE.find((info) => info.kind === 'lesson')!;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;

export interface MemoryDecisionResult extends MemoryReceipt {
  accepted: boolean;
  proposal_ref: string;
  lesson_ref?: string;
}

function sha256(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function codeOf(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function missing(error: unknown): boolean {
  const code = codeOf(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function kindInfoOf(kind: Kind): KindInfo {
  const info = KIND_TABLE.find((item) => item.kind === kind);
  if (!info) throw new MemoryError('InvalidArguments', 'unknown memory kind');
  return info;
}

function kindInfoOfId(id: string): KindInfo | undefined {
  return KIND_TABLE.find((item) => id.startsWith(item.prefix));
}

function canonicalRef(scope: Scope, projectKey: string | undefined, id: string): string {
  return scope === 'global' ? `global:${id}` : `project:${projectKey}:${id}`;
}

function scopeName(scope: Scope, projectKey: string | undefined): string {
  return scope === 'global' ? 'global' : `project:${projectKey}`;
}

function scopedDirectory(userData: string, scope: Scope, projectKey?: string): string {
  if (scope !== 'global' && scope !== 'project')
    throw new MemoryError('InvalidArguments', 'scope must be global or project');
  if (scope === 'project' && !isProjectKey(projectKey))
    throw new MemoryError(
      'InvalidArguments',
      'project scope requires a 64-character lowercase hex projectKey'
    );
  return scopeDirectory(userData, scope, projectKey);
}

async function lstatMaybe(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (missing(error)) return undefined;
    throw new MemoryError(
      'Unavailable',
      `cannot inspect memory path (${codeOf(error) ?? 'error'})`
    );
  }
}

function decodeChecked(raw: string, id: string, kind: Kind, scope: Scope): MemoryEntry {
  const entry = decodeEntry(raw);
  if (entry.id !== id || entry.kind !== kind || entry.scope !== scope)
    throw new MemoryError('InvalidFile', 'memory entry identity does not match its file');
  return entry;
}

interface LoadedEntry {
  raw: string;
  entry: MemoryEntry;
  content_hash: string;
}

async function readEntryFile(
  userData: string,
  file: string,
  id: string,
  kind: Kind,
  scope: Scope
): Promise<LoadedEntry | undefined> {
  assertSafePath(userData, file);
  const before = await lstatMaybe(file);
  if (!before) return undefined;
  if (before.isSymbolicLink()) throw new MemoryError('ScopeDenied', 'symlinked memory entry');
  if (!before.isFile()) throw new MemoryError('InvalidFile', 'memory entry is not a regular file');
  if (before.size > MAX_ENTRY_BYTES)
    throw new MemoryError('InvalidFile', 'memory entry exceeds 4 MiB');
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (missing(error)) return undefined;
    if (codeOf(error) === 'ELOOP') throw new MemoryError('ScopeDenied', 'symlinked memory entry');
    throw new MemoryError('Unavailable', `cannot read memory entry (${codeOf(error) ?? 'error'})`);
  }
  try {
    const after = await handle.stat();
    if (
      !after.isFile() ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size
    )
      throw new MemoryError('InvalidFile', 'memory entry changed while reading');
    if (after.size > MAX_ENTRY_BYTES)
      throw new MemoryError('InvalidFile', 'memory entry exceeds 4 MiB');
    const bytes = await handle.readFile();
    if (bytes.byteLength > MAX_ENTRY_BYTES)
      throw new MemoryError('InvalidFile', 'memory entry exceeds 4 MiB');
    let raw: string;
    try {
      raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new MemoryError('InvalidFile', 'memory entry is not valid UTF-8');
    }
    assertNoSecrets(raw);
    const entry = decodeChecked(raw, id, kind, scope);
    return { raw, entry, content_hash: sha256(raw) };
  } finally {
    await handle.close();
  }
}

async function listDirectory(userData: string, dir: string): Promise<string[]> {
  assertSafePath(userData, dir);
  const info = await lstatMaybe(dir);
  if (!info) return [];
  if (info.isSymbolicLink()) throw new MemoryError('ScopeDenied', 'symlinked memory directory');
  if (!info.isDirectory())
    throw new MemoryError('InvalidFile', 'memory kind path is not a directory');
  try {
    return (await readdir(dir)).filter((name) => name.endsWith('.md'));
  } catch (error) {
    if (missing(error)) return [];
    throw new MemoryError(
      'Unavailable',
      `cannot list memory directory (${codeOf(error) ?? 'error'})`
    );
  }
}

function numericId(name: string): number {
  return Number(name.slice(1));
}

function byNumericId(a: string, b: string): number {
  return numericId(a) - numericId(b);
}

async function allocateId(userData: string, scopeDir: string, info: KindInfo): Promise<string> {
  const dir = path.join(scopeDir, info.dir);
  await ensureSafeDirectory(userData, dir);
  const names = await listDirectory(userData, dir);
  let max = 0;
  const taken = new Set<string>();
  for (const name of names) {
    const stem = name.slice(0, -3);
    taken.add(stem);
    if (!isMemoryId(stem) || !stem.startsWith(info.prefix)) continue;
    const value = Number(stem.slice(1));
    if (Number.isSafeInteger(value) && value > max) max = value;
  }
  let next = max + 1;
  let id = `${info.prefix}${String(next).padStart(4, '0')}`;
  while (taken.has(id)) {
    next += 1;
    id = `${info.prefix}${String(next).padStart(4, '0')}`;
  }
  return id;
}

async function atomicWrite(
  userData: string,
  target: string,
  raw: string,
  assertCurrent?: () => void
): Promise<void> {
  const dir = path.dirname(target);
  await ensureSafeDirectory(userData, dir);
  assertSafePath(userData, target);
  const existing = await lstatMaybe(target);
  if (existing?.isSymbolicLink()) throw new MemoryError('ScopeDenied', 'symlinked memory entry');
  if (existing && !existing.isFile())
    throw new MemoryError('InvalidFile', 'memory entry target is not a regular file');
  const temporary = path.join(dir, `.${randomUUID()}.tmp`);
  let authFailure = false;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(raw, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    const beforeRename = await lstatMaybe(target);
    if (beforeRename?.isSymbolicLink())
      throw new MemoryError('ScopeDenied', 'symlinked memory entry');
    if (beforeRename && !beforeRename.isFile())
      throw new MemoryError('InvalidFile', 'memory entry target is not a regular file');
    if (assertCurrent) {
      try {
        assertCurrent();
      } catch (error) {
        authFailure = true;
        throw error;
      }
    }
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    if (authFailure || error instanceof MemoryError) throw error;
    throw new MemoryError('Unavailable', `cannot write memory entry (${codeOf(error) ?? 'error'})`);
  }
  try {
    const dirHandle = await open(dir, constants.O_RDONLY);
    try {
      await dirHandle.sync().catch(() => {});
    } finally {
      await dirHandle.close();
    }
  } catch {
    // Directory fsync is best-effort (not supported on every platform).
  }
}

function copyOptional(target: MemoryEntry, source: MemoryEntry): void {
  const optional = [
    'applies',
    'quote',
    'quote_ref',
    'why_long_term',
    'audience',
    'backends',
    'evidence',
    'reason',
  ] as const;
  for (const field of optional) {
    const value = source[field];
    if (value === undefined) continue;
    (target as unknown as Record<string, unknown>)[field] = Array.isArray(value)
      ? [...value]
      : value;
  }
}

interface BaseFields {
  id: string;
  scope: Scope;
  status: MemoryEntry['status'];
  created_session: string;
  created_at: string;
  updated_at: string;
  reason?: string;
  accepted_as?: string;
  rejected?: boolean;
}

function entryFromDraft(draft: EntryDraft, base: BaseFields): MemoryEntry {
  const entry: MemoryEntry = {
    id: base.id,
    scope: base.scope,
    kind: draft.kind,
    title: draft.title,
    body: draft.body,
    status: base.status,
    sources: [...(draft.sources ?? [])],
    created_session: base.created_session,
    created_at: base.created_at,
    updated_at: base.updated_at,
  };
  const optional = [
    'applies',
    'quote',
    'quote_ref',
    'why_long_term',
    'audience',
    'backends',
    'evidence',
  ] as const;
  for (const field of optional) {
    const value = draft[field];
    if (value === undefined) continue;
    (entry as unknown as Record<string, unknown>)[field] = Array.isArray(value)
      ? [...value]
      : value;
  }
  if (base.reason !== undefined) entry.reason = base.reason;
  else if (base.reason === undefined && 'reason' in entry) delete entry.reason;
  if (base.accepted_as !== undefined) entry.accepted_as = base.accepted_as;
  if (base.rejected !== undefined) entry.rejected = base.rejected;
  return entry;
}

function scanDraftFields(draft: EntryDraft | undefined, reason?: string): void {
  const parts: string[] = [];
  if (draft) {
    parts.push(draft.title, draft.body);
    for (const value of [draft.quote, draft.quote_ref, draft.why_long_term, draft.applies]) {
      if (value !== undefined) parts.push(value);
    }
    for (const value of [draft.sources, draft.backends, draft.evidence]) {
      if (value) parts.push(...value);
    }
  }
  if (reason !== undefined) parts.push(reason);
  assertNoSecrets(parts.join('\n'));
}

function readWithHint(ref: string): string {
  return JSON.stringify({
    tool: 'read_context',
    arguments: { scope: 'memory', target: { kind: 'object', ref } },
  });
}

function conflictChanged(id: string, ref: string): MemoryError {
  return new MemoryError(
    'Conflict',
    `nothing was written; ${id} changed on disk (entry_changed). Use read_with to review the latest entry, then pass its snapshot_revision as expected_hash when retrying memory_write with id "${id}".`,
    readWithHint(ref)
  );
}

function copyFieldsToLesson(proposal: MemoryEntry, id: string, proposalRef: string, now: string) {
  const sources = proposal.sources.includes(proposalRef)
    ? [...proposal.sources]
    : [...proposal.sources, proposalRef];
  const lesson: MemoryEntry = {
    id,
    scope: proposal.scope,
    kind: 'lesson',
    title: proposal.title,
    body: proposal.body,
    status: 'active',
    sources,
    created_session: proposal.created_session || 'user',
    created_at: now,
    updated_at: now,
  };
  copyOptional(lesson, proposal);
  return lesson;
}

export class MemoryService extends WikiStore {
  async createManual(input: ManualMemoryInput & { projectKey?: string }): Promise<MemoryReceipt> {
    const { scope, projectKey } = input;
    if (scope === 'global' && projectKey !== undefined)
      throw new MemoryError('InvalidArguments', 'global writes take no projectKey');
    const directory = scopedDirectory(this.userData, scope, projectKey);
    const draft = parseManualMemoryEntry(input);
    await ensureSafeDirectory(this.userData, directory);
    return withMemoryLock(directory, () =>
      this.createLocked(directory, scope, projectKey, draft, 'user')
    );
  }

  /** Both callers validate their own draft and hold the scope lock before allocating an ID. */
  private async createLocked(
    directory: string,
    scope: Scope,
    projectKey: string | undefined,
    draft: EntryDraft,
    createdSession: string,
    reason?: string,
    assertCurrent?: () => void
  ): Promise<MemoryReceipt> {
    const info = kindInfoOf(draft.kind);
    const id = await allocateId(this.userData, directory, info);
    const now = new Date().toISOString();
    const entry = entryFromDraft(draft, {
      id,
      scope,
      status: 'active',
      created_session: createdSession,
      created_at: now,
      updated_at: now,
      reason,
    });
    const raw = encodeEntry(entry);
    assertNoSecrets(raw);
    await atomicWrite(
      this.userData,
      path.join(directory, info.dir, `${id}.md`),
      raw,
      assertCurrent
    );
    const ref = canonicalRef(scope, projectKey, id);
    const content_hash = sha256(raw);
    const receipt: MemoryReceipt = { state: 'created', id, ref, content_hash };
    if (entry.kind === 'user_rule' && entry.audience !== undefined) {
      receipt.registration = { audience: entry.audience, ref, content_hash };
    }
    if (entry.kind === 'proposal') receipt.proposal_created = true;
    return receipt;
  }

  async write(
    request: MemoryWriteRequest & { created_session: string },
    resolveSource: (ref: string) => Promise<QuoteSource | undefined>,
    assertCurrent?: () => void
  ): Promise<MemoryReceipt> {
    if (!request || typeof request !== 'object' || Array.isArray(request))
      throw new MemoryError('InvalidArguments', 'request must be an object');
    if (
      !Object.hasOwn(request, 'created_session') ||
      typeof request.created_session !== 'string' ||
      request.created_session.trim().length === 0
    )
      throw new MemoryError('InvalidArguments', 'created_session is required');
    const createdSession = request.created_session;
    const { created_session: _ignored, ...rawRequest } = request;
    const req = parseMemoryWriteRequest(rawRequest);
    let projectKey: string | undefined;
    if (req.scope === 'project') {
      if (!isProjectKey(req.project_id))
        throw new MemoryError(
          'InvalidArguments',
          'project writes require a 64-character lowercase hex project_id'
        );
      projectKey = req.project_id;
    } else if (req.project_id !== undefined) {
      throw new MemoryError('InvalidArguments', 'global writes take no project_id');
    }
    const directory = scopedDirectory(this.userData, req.scope, projectKey);
    await ensureSafeDirectory(this.userData, directory);
    return withMemoryLock(directory, async () => {
      const resolved = new Map<string, QuoteSource | undefined>();
      const resolve = async (ref: string) => {
        if (resolved.has(ref)) return resolved.get(ref);
        let value: QuoteSource | undefined;
        try {
          value = await resolveSource(ref);
        } catch (error) {
          if (error instanceof MemoryError) throw error;
          throw new MemoryError('Unavailable', 'source resolver failed');
        }
        resolved.set(ref, value);
        return value;
      };

      let existing: LoadedEntry | undefined;
      let existingRef: string | undefined;
      if (req.op === 'update' || req.op === 'invalidate') {
        const id = req.id as string;
        const info = kindInfoOfId(id);
        if (!info) throw new MemoryError('InvalidArguments', 'invalid memory ID');
        existingRef = canonicalRef(req.scope, projectKey, id);
        const file = path.join(directory, info.dir, `${id}.md`);
        existing = await readEntryFile(this.userData, file, id, info.kind, req.scope);
        if (!existing) throw new MemoryError('UnknownRef', `no memory entry ${id}`);
        if (existing.entry.kind === 'user_rule' || existing.entry.kind === 'lesson')
          throw new MemoryError(
            'ScopeDenied',
            'model cannot modify existing user rules or lessons'
          );
        if (existing.entry.kind === 'fact' || existing.entry.kind === 'procedure')
          throw new MemoryError('ScopeDenied', 'fact/procedure are archived and read-only');
        if (existing.entry.kind === 'note' && req.scope !== 'project')
          throw new MemoryError('ScopeDenied', 'notes live in project scope only');
        if (existing.content_hash !== req.expected_hash) throw conflictChanged(id, existingRef);
      }

      let quoteSource: QuoteSource | undefined;
      if (req.entry?.kind === 'user_rule' && req.entry.quote_ref !== undefined) {
        quoteSource = await resolve(req.entry.quote_ref);
        if (!quoteSource)
          throw new MemoryError('UnknownRef', 'quote_ref does not resolve to a user input');
      }
      validateWrite(req, quoteSource);

      if (req.entry) {
        for (const field of ['sources', 'evidence'] as const) {
          const references = req.entry[field];
          if (!references) continue;
          for (const [index, reference] of references.entries()) {
            if (!(await resolve(reference)))
              throw new MemoryError('UnknownRef', `entry.${field}[${index}] does not resolve`);
          }
        }
        if (req.entry.kind === 'user_rule' && req.entry.quote_ref !== undefined) {
          if (!(await resolve(req.entry.quote_ref)))
            throw new MemoryError('UnknownRef', 'entry.quote_ref does not resolve');
        }
      }

      scanDraftFields(req.entry, req.reason);
      if (req.op === 'create' && req.entry) {
        return this.createLocked(
          directory,
          req.scope,
          projectKey,
          req.entry,
          createdSession,
          req.reason,
          assertCurrent
        );
      }
      const now = new Date().toISOString();
      let entry: MemoryEntry;
      let id: string;
      let state: MemoryReceipt['state'];
      let raw: string;
      let file: string;

      if (req.op === 'update') {
        const current = existing as LoadedEntry;
        const draft = req.entry as EntryDraft;
        if (draft.kind !== current.entry.kind)
          throw new MemoryError('InvalidArguments', 'cannot change entry kind');
        id = current.entry.id;
        const info = kindInfoOf(current.entry.kind);
        entry = entryFromDraft(draft, {
          id,
          scope: req.scope,
          status: current.entry.status,
          created_session: current.entry.created_session,
          created_at: current.entry.created_at,
          updated_at: now,
          reason: req.reason !== undefined ? req.reason : current.entry.reason,
          accepted_as: current.entry.accepted_as,
          rejected: current.entry.rejected,
        });
        const comparable = { ...entry, updated_at: current.entry.updated_at };
        if (encodeEntry(comparable) === encodeEntry(current.entry)) {
          return {
            state: 'unchanged',
            id,
            ref: canonicalRef(req.scope, projectKey, id),
            content_hash: current.content_hash,
          };
        }
        raw = encodeEntry(entry);
        assertNoSecrets(raw);
        file = path.join(directory, info.dir, `${id}.md`);
        await atomicWrite(this.userData, file, raw, assertCurrent);
        state = 'updated';
      } else {
        const current = existing as LoadedEntry;
        id = current.entry.id;
        const info = kindInfoOf(current.entry.kind);
        entry = { ...current.entry, status: 'invalid', updated_at: now };
        if (req.reason !== undefined) entry.reason = req.reason;
        const comparable = { ...entry, updated_at: current.entry.updated_at };
        if (encodeEntry(comparable) === encodeEntry(current.entry)) {
          return {
            state: 'unchanged',
            id,
            ref: existingRef as string,
            content_hash: current.content_hash,
          };
        }
        raw = encodeEntry(entry);
        assertNoSecrets(raw);
        file = path.join(directory, info.dir, `${id}.md`);
        await atomicWrite(this.userData, file, raw, assertCurrent);
        state = 'invalidated';
      }

      return { state, id, ref: canonicalRef(req.scope, projectKey, id), content_hash: sha256(raw) };
    });
  }

  async revoke(scope: Scope, projectKey: string | undefined, id: string): Promise<MemoryReceipt> {
    if (typeof id !== 'string' || !isMemoryId(id))
      throw new MemoryError('InvalidArguments', 'invalid memory ID');
    const info = kindInfoOfId(id);
    if (!info || (info.kind !== 'user_rule' && info.kind !== 'lesson'))
      throw new MemoryError('InvalidArguments', 'revoke requires user_rule or lesson');
    const directory = scopedDirectory(this.userData, scope, projectKey);
    await ensureSafeDirectory(this.userData, directory);
    return withMemoryLock(directory, async () => {
      const file = path.join(directory, info.dir, `${id}.md`);
      const current = await readEntryFile(this.userData, file, id, info.kind, scope);
      if (!current) throw new MemoryError('UnknownRef', `no memory entry ${id}`);
      const ref = canonicalRef(scope, projectKey, id);
      if (current.entry.status === 'invalid')
        return { state: 'unchanged', id, ref, content_hash: current.content_hash };
      const updated: MemoryEntry = {
        ...current.entry,
        status: 'invalid',
        updated_at: new Date().toISOString(),
      };
      const raw = encodeEntry(updated);
      assertNoSecrets(raw);
      await atomicWrite(this.userData, file, raw);
      return { state: 'invalidated', id, ref, content_hash: sha256(raw) };
    });
  }

  async decide(
    scope: Scope,
    projectKey: string | undefined,
    id: string,
    accept: boolean
  ): Promise<MemoryDecisionResult> {
    if (typeof id !== 'string' || !isMemoryId(id))
      throw new MemoryError('InvalidArguments', 'invalid memory ID');
    const info = kindInfoOfId(id);
    if (info?.kind !== 'proposal')
      throw new MemoryError('InvalidArguments', 'accept/reject requires a proposal ID');
    const directory = scopedDirectory(this.userData, scope, projectKey);
    await ensureSafeDirectory(this.userData, directory);
    return withMemoryLock(directory, async () => {
      const proposalFile = path.join(directory, info.dir, `${id}.md`);
      const current = await readEntryFile(this.userData, proposalFile, id, 'proposal', scope);
      if (!current) throw new MemoryError('UnknownRef', `no memory entry ${id}`);
      const proposal = current.entry;
      const proposalRef = canonicalRef(scope, projectKey, id);
      const lesson = await this.findLesson(directory, scope, projectKey, proposal, proposalRef);
      const now = new Date().toISOString();

      if (!accept) {
        if (proposal.accepted_as || lesson)
          throw new MemoryError('Conflict', 'proposal already accepted');
        if (proposal.rejected) {
          return {
            state: 'unchanged',
            id,
            ref: proposalRef,
            proposal_ref: proposalRef,
            content_hash: current.content_hash,
            accepted: false,
          };
        }
        if (proposal.status !== 'active')
          throw new MemoryError('Conflict', 'proposal is no longer active');
        const updated: MemoryEntry = {
          ...proposal,
          status: 'invalid',
          rejected: true,
          updated_at: now,
        };
        const raw = encodeEntry(updated);
        assertNoSecrets(raw);
        await atomicWrite(this.userData, proposalFile, raw);
        return {
          state: 'invalidated',
          id,
          ref: proposalRef,
          proposal_ref: proposalRef,
          content_hash: sha256(raw),
          accepted: false,
        };
      }

      if (proposal.rejected)
        throw new MemoryError('Conflict', 'proposal was rejected and cannot be accepted');
      let lessonEntry = lesson?.entry;
      if (!lessonEntry) {
        if (proposal.status !== 'active')
          throw new MemoryError('Conflict', 'proposal is no longer active');
        const lessonId = await allocateId(this.userData, directory, LESSON_INFO);
        lessonEntry = copyFieldsToLesson(proposal, lessonId, proposalRef, now);
        const lessonRaw = encodeEntry(lessonEntry);
        assertNoSecrets(lessonRaw);
        const lessonFile = path.join(directory, LESSON_INFO.dir, `${lessonId}.md`);
        await atomicWrite(this.userData, lessonFile, lessonRaw);
      }
      const lessonRef = canonicalRef(scope, projectKey, lessonEntry.id);
      if (proposal.status === 'invalid' && proposal.accepted_as === lessonRef) {
        return {
          state: 'unchanged',
          id,
          ref: proposalRef,
          proposal_ref: proposalRef,
          lesson_ref: lessonRef,
          content_hash: current.content_hash,
          accepted: true,
        };
      }
      const updated: MemoryEntry = {
        ...proposal,
        status: 'invalid',
        accepted_as: lessonRef,
        updated_at: now,
      };
      const raw = encodeEntry(updated);
      assertNoSecrets(raw);
      await atomicWrite(this.userData, proposalFile, raw);
      return {
        state: 'invalidated',
        id,
        ref: proposalRef,
        proposal_ref: proposalRef,
        lesson_ref: lessonRef,
        content_hash: sha256(raw),
        accepted: true,
      };
    });
  }

  private async findLesson(
    directory: string,
    scope: Scope,
    projectKey: string | undefined,
    proposal: MemoryEntry,
    proposalRef: string
  ): Promise<StoredEntry | undefined> {
    const dir = path.join(directory, LESSON_INFO.dir);
    const names = await listDirectory(this.userData, dir);
    const matches: StoredEntry[] = [];
    for (const name of names.sort(byNumericId)) {
      const id = name.slice(0, -3);
      if (!isMemoryId(id) || !id.startsWith(LESSON_INFO.prefix)) continue;
      let loaded: LoadedEntry | undefined;
      try {
        loaded = await readEntryFile(this.userData, path.join(dir, name), id, 'lesson', scope);
      } catch (error) {
        const ref = canonicalRef(scope, projectKey, id);
        if (proposal.accepted_as === ref) throw error;
        continue;
      }
      if (!loaded) continue;
      const ref = canonicalRef(scope, projectKey, id);
      if (loaded.entry.sources.includes(proposalRef) || proposal.accepted_as === ref) {
        matches.push({
          entry: loaded.entry,
          ref,
          content_hash: loaded.content_hash,
          raw: loaded.raw,
        });
      }
    }
    if (matches.length > 1)
      throw new MemoryError('Conflict', 'multiple lessons reference the proposal');
    return matches[0];
  }

  async list(scope: Scope, projectKey?: string): Promise<StoredEntry[]> {
    const directory = scopedDirectory(this.userData, scope, projectKey);
    const entries: StoredEntry[] = [];
    for (const info of KIND_TABLE) {
      const dir = path.join(directory, info.dir);
      const names = await listDirectory(this.userData, dir);
      for (const name of names.sort(byNumericId)) {
        const id = name.slice(0, -3);
        if (!isMemoryId(id) || !id.startsWith(info.prefix)) continue;
        try {
          const loaded = await readEntryFile(
            this.userData,
            path.join(dir, name),
            id,
            info.kind,
            scope
          );
          if (!loaded) continue;
          entries.push({
            entry: loaded.entry,
            ref: canonicalRef(scope, projectKey, id),
            content_hash: loaded.content_hash,
            raw: loaded.raw,
          });
        } catch {
          // Bad or replaced individual files are skipped; preciseRead reports them.
        }
      }
    }
    return entries;
  }

  async scanResident(projectKey: string): Promise<MemoryResident> {
    if (!isProjectKey(projectKey))
      throw new MemoryError(
        'InvalidArguments',
        'scanResident requires a 64-character lowercase hex projectKey'
      );
    const rules: StoredEntry[] = [];
    const wikis: ResidentWiki[] = [];
    const warnings: string[] = [];
    const failedRuleRefs: string[] = [];
    const scopes: [Scope, string | undefined][] = [
      ['global', undefined],
      ['project', projectKey],
    ];
    for (const [scope, key] of scopes) {
      const directory = scopedDirectory(this.userData, scope, key);
      for (const info of RESIDENT_KINDS) {
        const dir = path.join(directory, info.dir);
        const names = await listDirectory(this.userData, dir);
        for (const name of names.sort(byNumericId)) {
          const id = name.slice(0, -3);
          if (!isMemoryId(id) || !id.startsWith(info.prefix)) continue;
          const ref = canonicalRef(scope, key, id);
          try {
            const loaded = await readEntryFile(
              this.userData,
              path.join(dir, name),
              id,
              info.kind,
              scope
            );
            if (!loaded) continue;
            if (loaded.entry.status !== 'active') continue;
            rules.push({
              entry: loaded.entry,
              ref,
              content_hash: loaded.content_hash,
              raw: loaded.raw,
            });
          } catch (error) {
            const message = error instanceof MemoryError ? error.message : 'unreadable rule file';
            warnings.push(`${ref}: ${message}`);
            failedRuleRefs.push(ref);
          }
        }
      }
      try {
        const wiki = await this.readWikiVersion(scope, key);
        if (wiki) wikis.push(wiki);
      } catch (error) {
        const message = error instanceof MemoryError ? error.message : 'unreadable wiki version';
        warnings.push(`wiki ${scopeName(scope, key)}: ${message}`);
      }
    }
    return { rules, wikis, warnings, failedRuleRefs };
  }

  async preciseRead(ref: string): Promise<StoredEntry | StoredPage> {
    if (typeof ref !== 'string' || ref.length === 0)
      throw new MemoryError('InvalidArguments', 'Invalid object reference');
    let parsed: ReturnType<typeof parseObjectRef>;
    try {
      parsed = parseObjectRef(ref);
    } catch {
      throw new MemoryError('InvalidArguments', 'Invalid memory or wiki reference');
    }
    if (parsed.kind === 'wiki') {
      if (parsed.projectKey !== undefined && !isProjectKey(parsed.projectKey))
        throw new MemoryError(
          'InvalidArguments',
          'project scope requires a 64-character lowercase hex projectKey'
        );
      const canonical = `${
        parsed.projectKey !== undefined ? `project:${parsed.projectKey}` : 'global'
      }:wiki/${parsed.slug}`;
      return this.readWikiPage(canonical);
    }
    if (parsed.kind !== 'memory')
      throw new MemoryError('InvalidArguments', 'Expected a memory or wiki reference');
    if (parsed.projectKey !== undefined && !isProjectKey(parsed.projectKey))
      throw new MemoryError(
        'InvalidArguments',
        'project scope requires a 64-character lowercase hex projectKey'
      );
    const scope: Scope = parsed.projectKey !== undefined ? 'project' : 'global';
    if (!isMemoryId(parsed.id))
      throw new MemoryError('InvalidArguments', 'Invalid memory reference');
    const info = kindInfoOfId(parsed.id);
    if (!info) throw new MemoryError('InvalidArguments', 'Invalid memory reference');
    const directory = scopedDirectory(this.userData, scope, parsed.projectKey);
    const file = path.join(directory, info.dir, `${parsed.id}.md`);
    const loaded = await readEntryFile(this.userData, file, parsed.id, info.kind, scope);
    if (!loaded) throw new MemoryError('UnknownRef', `no memory entry ${parsed.id}`);
    return {
      entry: loaded.entry,
      ref: canonicalRef(scope, parsed.projectKey, parsed.id),
      content_hash: loaded.content_hash,
      raw: loaded.raw,
    };
  }
}
