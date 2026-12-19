import { parse, stringify } from 'smol-toml';
import { assertNoSecrets } from './secretScan';

import {
  type Audience,
  type Kind,
  type MemoryEntry,
  MemoryError,
  type Scope,
  type Status,
  type WikiPageHeader,
} from './types';

const KINDS: readonly Kind[] = ['note', 'user_rule', 'proposal', 'lesson', 'fact', 'procedure'];
const SCOPES: readonly Scope[] = ['global', 'project'];
const STATUSES: readonly Status[] = ['active', 'invalid'];
const AUDIENCES: readonly Audience[] = ['main', 'worker', 'both'];

const ENTRY_HEADER_KEYS = new Set([
  'id',
  'kind',
  'scope',
  'title',
  'status',
  'sources',
  'created_session',
  'created_at',
  'updated_at',
  'applies',
  'quote',
  'quote_ref',
  'why_long_term',
  'audience',
  'backends',
  'evidence',
  'reason',
  'accepted_as',
  'rejected',
]);
const ENTRY_OBJECT_KEYS = new Set([...ENTRY_HEADER_KEYS, 'body']);
const WIKI_HEADER_KEYS = new Set(['title', 'summary', 'listed', 'sources']);

type Raw = Record<string, unknown>;
type Fail = (message: string) => never;

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function has(obj: Raw, key: string): boolean {
  return Object.hasOwn(obj, key) && obj[key] !== undefined;
}

function makeFail(code: 'InvalidFile' | 'InvalidArguments'): Fail {
  return (message) => {
    throw new MemoryError(code, message);
  };
}

function splitFrontmatter(raw: string, fail: Fail): { headerText: string; body: string } {
  if (typeof raw !== 'string') fail('file content must be a string');
  const text = raw.startsWith('\ufeff') ? raw.slice(1) : raw;
  const firstNl = text.indexOf('\n');
  if (firstNl === -1) fail('missing +++ header');
  if (text.slice(0, firstNl).replace(/\r$/, '') !== '+++') {
    fail('file must begin with +++');
  }
  let pos = firstNl + 1;
  while (pos <= text.length) {
    const nl = text.indexOf('\n', pos);
    const end = nl === -1 ? text.length : nl;
    if (text.slice(pos, end).replace(/\r$/, '') === '+++') {
      return {
        headerText: text.slice(firstNl + 1, pos),
        body: nl === -1 ? '' : text.slice(nl + 1),
      };
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  fail('unclosed +++ header');
}

function parseTomlHeader(headerText: string, fail: Fail): Raw {
  let parsed: unknown;
  try {
    parsed = parse(headerText);
  } catch {
    fail('invalid TOML header');
  }
  if (!isRecord(parsed)) fail('frontmatter must be a TOML table');
  return parsed;
}

function assertKnownKeys(obj: Raw, allowed: Set<string>, fail: Fail): void {
  for (const key of Object.keys(obj)) {
    assertNoSecrets(key);
    if (!allowed.has(key)) fail(`unknown frontmatter field ${key}`);
  }
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
  fail: Fail
): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(`${label} is invalid`);
  }
  return value as T;
}

function requiredString(obj: Raw, key: string, fail: Fail, allowEmpty: boolean): string {
  if (!has(obj, key)) fail(`${key} is required`);
  const value = obj[key];
  if (typeof value !== 'string') fail(`${key} must be a string`);
  if (!allowEmpty && value.length === 0) fail(`${key} must not be empty`);
  return value;
}

function optionalString(obj: Raw, key: string, fail: Fail): string | undefined {
  if (!has(obj, key)) return undefined;
  const value = obj[key];
  if (typeof value !== 'string') fail(`${key} must be a string`);
  return value;
}

function stringArray(value: unknown, label: string, fail: Fail): string[] {
  if (!Array.isArray(value)) fail(`${label} must be an array of strings`);
  return value.map((item, index) => {
    if (typeof item !== 'string') fail(`${label}[${index}] must be a string`);
    return item;
  });
}

function normalizeEntryFields(obj: Raw, fail: Fail, decode: boolean): MemoryEntry {
  assertKnownKeys(obj, ENTRY_OBJECT_KEYS, fail);
  const id = requiredString(obj, 'id', fail, false);
  if (!has(obj, 'kind')) fail('kind is required');
  const kind = oneOf(obj.kind, KINDS, 'kind', fail);
  if (!has(obj, 'scope')) fail('scope is required');
  const scope = oneOf(obj.scope, SCOPES, 'scope', fail);
  const title = requiredString(obj, 'title', fail, true);
  if (!has(obj, 'status')) fail('status is required');
  const status = oneOf(obj.status, STATUSES, 'status', fail);
  if (!has(obj, 'sources')) fail('sources is required');
  const sources = stringArray(obj.sources, 'sources', fail);
  const created_session = requiredString(obj, 'created_session', fail, true);
  const created_at = requiredString(obj, 'created_at', fail, true);
  const updated_at = requiredString(obj, 'updated_at', fail, true);
  if (!has(obj, 'body') && decode) fail('body is required');

  const entry: MemoryEntry = {
    id,
    scope,
    kind,
    title,
    body: '',
    status,
    sources,
    created_session,
    created_at,
    updated_at,
  };

  if (has(obj, 'body')) {
    if (typeof obj.body !== 'string') fail('body must be a string');
    entry.body = obj.body;
  }

  const applies = optionalString(obj, 'applies', fail);
  if (applies !== undefined) entry.applies = applies;
  const quote = optionalString(obj, 'quote', fail);
  if (quote !== undefined) entry.quote = quote;
  const quote_ref = optionalString(obj, 'quote_ref', fail);
  if (quote_ref !== undefined) entry.quote_ref = quote_ref;
  const why_long_term = optionalString(obj, 'why_long_term', fail);
  if (why_long_term !== undefined) entry.why_long_term = why_long_term;
  const reason = optionalString(obj, 'reason', fail);
  if (reason !== undefined) entry.reason = reason;
  const accepted_as = optionalString(obj, 'accepted_as', fail);
  if (accepted_as !== undefined) entry.accepted_as = accepted_as;
  if (has(obj, 'audience')) {
    entry.audience = oneOf(obj.audience, AUDIENCES, 'audience', fail);
  }
  if (has(obj, 'backends')) {
    entry.backends = stringArray(obj.backends, 'backends', fail);
  }
  if (has(obj, 'evidence')) {
    entry.evidence = stringArray(obj.evidence, 'evidence', fail);
  }
  if (has(obj, 'rejected')) {
    if (typeof obj.rejected !== 'boolean') fail('rejected must be a boolean');
    entry.rejected = obj.rejected;
  }
  return entry;
}

function encodeEntryHeader(entry: MemoryEntry): Raw {
  const header: Raw = {
    id: entry.id,
    kind: entry.kind,
    scope: entry.scope,
    title: entry.title,
    status: entry.status,
    sources: [...entry.sources],
    created_session: entry.created_session,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
  };
  for (const key of [
    'applies',
    'quote',
    'quote_ref',
    'why_long_term',
    'audience',
    'backends',
    'evidence',
    'reason',
    'accepted_as',
    'rejected',
  ] as const) {
    const value = entry[key];
    if (value === undefined) continue;
    header[key] = Array.isArray(value) ? [...value] : value;
  }
  return header;
}

export function encodeEntry(entry: MemoryEntry): string {
  if (!isRecord(entry)) makeFail('InvalidArguments')('entry must be an object');
  const normalized = normalizeEntryFields(
    entry as unknown as Raw,
    makeFail('InvalidArguments'),
    false
  );
  return `+++\n${stringify(encodeEntryHeader(normalized))}+++\n${normalized.body}`;
}

export function decodeEntry(raw: string): MemoryEntry {
  const fail = makeFail('InvalidFile');
  if (typeof raw !== 'string') fail('file content must be a string');
  const { headerText, body } = splitFrontmatter(raw, fail);
  const header = parseTomlHeader(headerText, fail);
  assertKnownKeys(header, ENTRY_HEADER_KEYS, fail);
  return normalizeEntryFields({ ...header, body }, fail, true);
}

export function encodeWikiPage(header: WikiPageHeader, body: string): string {
  const fail = makeFail('InvalidArguments');
  if (!isRecord(header)) fail('wiki header must be an object');
  const raw = header as unknown as Raw;
  const title = requiredString(raw, 'title', fail, true);
  const summary = requiredString(raw, 'summary', fail, true);
  const listed = raw.listed;
  if (typeof listed !== 'boolean') fail('listed must be a boolean');
  if (!has(raw, 'sources')) fail('sources is required');
  const sources = stringArray(raw.sources, 'sources', fail);
  if (typeof body !== 'string') fail('body must be a string');
  const normalized: WikiPageHeader = { title, summary, listed: listed as boolean, sources };
  return `+++\n${stringify(normalized)}+++\n${body}`;
}

export function decodeWikiPage(raw: string): { header: WikiPageHeader; body: string } {
  const fail = makeFail('InvalidFile');
  if (typeof raw !== 'string') fail('file content must be a string');
  const { headerText, body } = splitFrontmatter(raw, fail);
  const parsed = parseTomlHeader(headerText, fail);
  assertKnownKeys(parsed, WIKI_HEADER_KEYS, fail);
  const title = requiredString(parsed, 'title', fail, true);
  let summary = '';
  if (has(parsed, 'summary')) {
    const value = parsed.summary;
    if (typeof value !== 'string') fail('summary must be a string');
    summary = value as string;
  }
  let listed = false;
  if (has(parsed, 'listed')) {
    const value = parsed.listed;
    if (typeof value !== 'boolean') fail('listed must be a boolean');
    listed = value as boolean;
  }
  let sources: string[] = [];
  if (has(parsed, 'sources')) {
    sources = stringArray(parsed.sources, 'sources', fail);
  }
  return { header: { title, summary, listed, sources }, body };
}
