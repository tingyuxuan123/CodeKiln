import { isMemoryId, parseObjectRef } from '../contextEngine/refs';
import { assertNoSecrets } from './secretScan';
import {
  type Audience,
  type EntryDraft,
  type Kind,
  type ManualMemoryInput,
  MemoryError,
  type MemoryReceipt,
  type MemoryWriteRequest,
  type QuoteSource,
  type Scope,
} from './types';

const REQUEST_KEYS = new Set([
  'scope',
  'project_id',
  'op',
  'id',
  'expected_hash',
  'entry',
  'reason',
]);
const SCOPES: readonly Scope[] = ['global', 'project'];
const OPS = ['create', 'update', 'invalidate'] as const;
const KINDS: readonly Kind[] = ['note', 'user_rule', 'proposal', 'lesson', 'fact', 'procedure'];
const AUDIENCES: readonly Audience[] = ['main', 'worker', 'both'];
const BACKENDS = new Set(['grok', 'pi', 'generic_agent', 'claude_code', 'codex', 'antigravity']);
const ENTRY_KEYS = new Set([
  'kind',
  'title',
  'body',
  'sources',
  'quote',
  'quote_ref',
  'why_long_term',
  'applies',
  'audience',
  'backends',
  'evidence',
]);
const NOTE_FOREIGN_FIELDS = [
  'applies',
  'quote',
  'quote_ref',
  'why_long_term',
  'audience',
  'backends',
  'evidence',
] as const;
const KIND_BY_PREFIX: Record<string, Kind> = {
  n: 'note',
  u: 'user_rule',
  q: 'proposal',
  e: 'lesson',
  f: 'fact',
  p: 'procedure',
};

type Raw = Record<string, unknown>;

function invalid(message: string): never {
  throw new MemoryError('InvalidArguments', message);
}

function scopeDenied(message: string): never {
  throw new MemoryError('ScopeDenied', message);
}

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function has(obj: object, key: string): boolean {
  return Object.hasOwn(obj, key) && (obj as Raw)[key] !== undefined;
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function parseStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) invalid(`${field} must be an array of strings`);
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      invalid(`${field}[${index}] must be a non-empty string`);
    }
    if (hasControlChars(item)) invalid(`${field}[${index}] must not contain control characters`);
    return item;
  });
}

function parseId(value: unknown, field: string): string {
  if (typeof value !== 'string') invalid(`${field} must be a memory ID`);
  if (!isMemoryId(value)) invalid(`${field} must be a memory ID`);
  return value;
}

function kindFromId(id: string): Kind {
  return KIND_BY_PREFIX[id[0] ?? ''] ?? 'note';
}

function parseProjectId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    value === '.' ||
    value === '..' ||
    /[\s/\\]/.test(value) ||
    hasControlChars(value)
  ) {
    invalid('project_id must be a non-empty safe identifier');
  }
  return value;
}

function parseEntry(raw: unknown): EntryDraft {
  if (!isRecord(raw)) invalid('entry must be an object');
  for (const key of Object.keys(raw)) {
    assertNoSecrets(key);
    if (!ENTRY_KEYS.has(key)) invalid(`entry.${key} is not part of a memory entry draft`);
  }
  if (!has(raw, 'kind')) invalid('entry.kind is required');
  if (typeof raw.kind !== 'string' || !(KINDS as readonly string[]).includes(raw.kind)) {
    invalid('entry.kind must be one of note, user_rule, proposal, lesson, fact, procedure');
  }
  const kind = raw.kind as Kind;
  if (!has(raw, 'title') || typeof raw.title !== 'string') {
    invalid('entry.title is required and must be a string');
  }
  if (!has(raw, 'body') || typeof raw.body !== 'string') {
    invalid('entry.body is required and must be a string');
  }
  const entry: EntryDraft = { kind, title: raw.title, body: raw.body };
  if (has(raw, 'sources')) entry.sources = parseStringArray(raw.sources, 'entry.sources');
  for (const field of ['quote', 'quote_ref', 'why_long_term', 'applies'] as const) {
    if (!has(raw, field)) continue;
    if (typeof raw[field] !== 'string') invalid(`entry.${field} must be a string`);
    entry[field] = raw[field];
  }
  if (has(raw, 'audience')) {
    if (
      typeof raw.audience !== 'string' ||
      !(AUDIENCES as readonly string[]).includes(raw.audience)
    ) {
      invalid('entry.audience must be one of main, worker, both');
    }
    entry.audience = raw.audience as Audience;
  }
  if (has(raw, 'backends')) entry.backends = parseStringArray(raw.backends, 'entry.backends');
  if (has(raw, 'evidence')) entry.evidence = parseStringArray(raw.evidence, 'entry.evidence');
  return entry;
}

function validateBackends(backends: string[], field: string): void {
  for (const [index, backend] of backends.entries()) {
    if (!BACKENDS.has(backend)) invalid(`${field}[${index}] is not a known backend`);
  }
}

function validateTitle(entry: EntryDraft): void {
  if (entry.title.trim().length === 0) invalid('entry.title is required');
  const limit = entry.kind === 'note' ? 80 : 40;
  if (Array.from(entry.title).length > limit) {
    invalid(`entry.title exceeds ${limit} characters`);
  }
  if (hasControlChars(entry.title)) {
    invalid('entry.title must not contain control characters');
  }
  if (has(entry, 'applies')) {
    const applies = entry.applies ?? '';
    if (Array.from(applies).length > 80) invalid('entry.applies exceeds 80 characters');
    if (hasControlChars(applies)) {
      invalid('entry.applies must not contain control characters');
    }
  }
}

function validateNote(entry: EntryDraft, scope: Scope): void {
  if (scope !== 'project') scopeDenied('notes live in project scope only');
  for (const field of NOTE_FOREIGN_FIELDS) {
    if (has(entry, field)) {
      invalid(
        `entry.${field} does not apply to a note — a note carries only kind, title, body and optional sources`
      );
    }
  }
  validateTitle(entry);
}

/** Only for direct user input. Model writes must go through validateUserRule with real evidence. */
export function parseManualMemoryEntry(input: ManualMemoryInput): EntryDraft {
  const { kind, title, body, audience, applies } = input;
  if (kind !== 'user_rule' && kind !== 'note') invalid('expected user_rule or note');
  const entry = parseEntry({ kind, title, body, audience, applies });
  for (const field of Object.values(entry)) {
    if (typeof field !== 'string') continue;
    assertNoSecrets(field);
    if (/[\ud800-\udfff]/u.test(field)) invalid('Memory text must be well-formed Unicode');
  }
  entry.title = entry.title.trim();
  entry.body = entry.body.trim();
  if (!entry.body || entry.body.length > 65536) invalid('body must contain 1–65536 characters');
  if (kind === 'note') {
    validateNote(entry, input.scope);
  } else {
    entry.audience ??= 'both';
    if (entry.applies?.trim()) entry.applies = entry.applies.trim();
    else delete entry.applies;
    validateTitle(entry);
  }
  return entry;
}

function validateUserRule(entry: EntryDraft, reason: string | undefined, op: string): void {
  if (op !== 'create') scopeDenied('model cannot modify existing user rules');
  if (has(entry, 'evidence')) invalid('entry.evidence is only valid for proposals');
  if (!has(entry, 'quote') || entry.quote === '') {
    invalid('entry.quote is required for user_rule');
  }
  if (!has(entry, 'quote_ref') || entry.quote_ref === '') {
    invalid('entry.quote_ref is required for user_rule');
  }
  if (!has(entry, 'why_long_term') || (entry.why_long_term ?? '').trim().length === 0) {
    invalid('entry.why_long_term is required for user_rule');
  }
  if (!has(entry, 'audience')) invalid('entry.audience is required for user_rule');
  if (!has(entry, 'sources') || (entry.sources?.length ?? 0) === 0) {
    invalid('entry.sources must be a nonempty list of references for user_rule');
  }
  if (!reason || reason.trim().length === 0) invalid('reason is required for user_rule');
  validateTitle(entry);
  if (has(entry, 'backends')) validateBackends(entry.backends ?? [], 'entry.backends');
}

function validateProposal(entry: EntryDraft, reason: string | undefined, op: string): void {
  for (const key of ['quote', 'quote_ref', 'why_long_term'])
    if (has(entry, key)) invalid(`entry.${key} is only valid for user rules`);
  if (!has(entry, 'audience')) invalid('entry.audience is required for proposal');
  if (!has(entry, 'backends') || (entry.backends?.length ?? 0) === 0) {
    invalid('entry.backends must be a nonempty list for proposal');
  }
  validateBackends(entry.backends ?? [], 'entry.backends');
  if (!has(entry, 'evidence') || (entry.evidence?.length ?? 0) === 0) {
    invalid('entry.evidence must be a nonempty list of references for proposal');
  }
  if (!has(entry, 'sources') || (entry.sources?.length ?? 0) === 0) {
    invalid('entry.sources must be a nonempty list of references for proposal');
  }
  if (!reason || reason.trim().length === 0) invalid(`reason is required for proposal ${op}`);
  validateTitle(entry);
}

function denyArchivedOrLesson(kind: Kind): void {
  if (kind === 'lesson') scopeDenied('only user acceptance creates lessons');
  if (kind === 'fact' || kind === 'procedure') {
    scopeDenied('fact/procedure are archived and read-only; write a note instead');
  }
}

function kindOfId(id: string): Kind {
  return kindFromId(id);
}

function validateContract(request: MemoryWriteRequest): void {
  const entry = request.entry;
  const { op, scope, id, expected_hash, reason } = request;
  if (op === 'create') {
    if (id !== undefined) invalid('create does not accept id');
    if (expected_hash !== undefined) invalid('create does not accept expected_hash');
    if (!entry) invalid('entry is required for create');
    denyArchivedOrLesson(entry.kind);
  } else if (op === 'update') {
    if (!id) invalid('id is required for update');
    if (!expected_hash) invalid('expected_hash is required for update');
    if (!entry) invalid('entry is required for update');
    const idKind = kindOfId(id);
    denyArchivedOrLesson(idKind);
    if (idKind === 'user_rule') scopeDenied('model cannot modify existing user rules');
    denyArchivedOrLesson(entry.kind);
    if (entry.kind === 'user_rule') scopeDenied('model cannot modify existing user rules');
    if (entry.kind !== idKind) invalid('entry.kind does not match the id prefix');
  } else {
    if (entry) invalid('invalidate does not accept entry');
    if (!id) invalid('id is required for invalidate');
    if (!expected_hash) invalid('expected_hash is required for invalidate');
    const idKind = kindOfId(id);
    denyArchivedOrLesson(idKind);
    if (idKind === 'user_rule') scopeDenied('model cannot modify existing user rules');
    if (idKind === 'note' && scope !== 'project') {
      scopeDenied('notes live in project scope only');
    }
    if (idKind === 'proposal' && (!reason || reason.trim().length === 0)) {
      invalid('reason is required for proposal invalidate');
    }
    return;
  }
  if (!entry) return;
  if (entry.kind === 'note') validateNote(entry, scope);
  else if (entry.kind === 'user_rule') validateUserRule(entry, reason, op);
  else if (entry.kind === 'proposal') validateProposal(entry, reason, op);
}

export function parseMemoryWriteRequest(raw: unknown): MemoryWriteRequest {
  if (!isRecord(raw)) invalid('request must be an object');
  for (const key of Object.keys(raw)) {
    assertNoSecrets(key);
    if (!REQUEST_KEYS.has(key)) invalid(`${key} is not a valid request field`);
  }
  if (!has(raw, 'scope') || typeof raw.scope !== 'string') {
    invalid('scope is required and must be global or project');
  }
  if (!(SCOPES as readonly string[]).includes(raw.scope)) {
    invalid('scope is required and must be global or project');
  }
  const scope = raw.scope as Scope;
  if (!has(raw, 'op') || typeof raw.op !== 'string') {
    invalid('op is required and must be create, update or invalidate');
  }
  if (!(OPS as readonly string[]).includes(raw.op)) {
    invalid('op is required and must be create, update or invalidate');
  }
  const op = raw.op as MemoryWriteRequest['op'];

  const request: MemoryWriteRequest = { scope, op };
  if (has(raw, 'project_id')) {
    const projectId = parseProjectId(raw.project_id);
    if (scope === 'global') invalid('project_id must be omitted for global scope');
    request.project_id = projectId;
  }
  if (has(raw, 'id')) request.id = parseId(raw.id, 'id');
  if (has(raw, 'expected_hash')) {
    if (typeof raw.expected_hash !== 'string' || raw.expected_hash.trim().length === 0) {
      invalid('expected_hash must be a non-empty string');
    }
    request.expected_hash = raw.expected_hash;
  }
  if (has(raw, 'reason')) {
    if (typeof raw.reason !== 'string') invalid('reason must be a string');
    request.reason = raw.reason;
  }
  if (has(raw, 'entry')) request.entry = parseEntry(raw.entry);
  for (const field of [request.reason, ...Object.values(request.entry ?? {}).flat()]) {
    if (typeof field === 'string' && /[\ud800-\udfff]/u.test(field))
      invalid('Memory text must be well-formed Unicode');
  }
  validateContract(request);
  return request;
}

export function isMemoryReceipt(v: unknown): v is MemoryReceipt {
  if (
    !isRecord(v) ||
    !isMemoryId(v.id) ||
    typeof v.content_hash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.content_hash) ||
    typeof v.state !== 'string' ||
    !['created', 'updated', 'invalidated', 'unchanged'].includes(v.state) ||
    Object.keys(v).some(
      (k) => !['state', 'id', 'content_hash', 'ref', 'registration', 'proposal_created'].includes(k)
    )
  )
    return false;
  try {
    const ref = parseObjectRef(v.ref);
    if (ref.kind !== 'memory' || ref.id !== v.id) return false;
  } catch {
    return false;
  }
  if (v.proposal_created !== undefined && typeof v.proposal_created !== 'boolean') return false;
  const r = v.registration;
  return (
    r === undefined ||
    (isRecord(r) &&
      Object.keys(r).length === 3 &&
      r.ref === v.ref &&
      r.content_hash === v.content_hash &&
      (r.audience === 'main' || r.audience === 'worker' || r.audience === 'both'))
  );
}

export function validateWrite(request: MemoryWriteRequest, quoteSource?: QuoteSource): void {
  const parsed = parseMemoryWriteRequest(request);
  if (parsed.entry?.kind !== 'user_rule' || quoteSource === undefined) return;
  if (!isRecord(quoteSource)) invalid('quoteSource must be an object');
  if (quoteSource.isRealUserInput !== true) {
    invalid('entry.quote requires a real user input message');
  }
  if (typeof quoteSource.text !== 'string') {
    invalid('quoteSource.text must be a string');
  }
  const quote = parsed.entry.quote ?? '';
  if (!quoteSource.text.includes(quote)) {
    invalid('entry.quote is not an exact substring of the quoted user message');
  }
}
