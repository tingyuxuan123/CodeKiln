import { createHash } from 'node:crypto';
import { createContext, Script } from 'node:vm';
import {
  availableLocalResultTokens,
  type BlockRef,
  type BudgetConfig,
  type CompressionBlock,
  isBlockRef,
  isMessageRef,
  parseObjectRef,
  splitResultBudget,
} from '@shared/contextEngine';
import type { LedgerMessage, SessionContextSnapshot } from './ledger';

export type RemoteQueryBridge = (
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<unknown>;

export interface ResultLimits {
  tokens: number;
  bytes: number;
}

export const RESULT_LIMITS = {
  search: { tokens: 4000, bytes: 16384 },
  outline: { tokens: 4000, bytes: 16384 },
  read: { tokens: 8000, bytes: 32768 },
  delivery: { tokens: 32768, bytes: 131072 },
} as const satisfies Record<string, ResultLimits>;

const QUERY_TOOLS = new Set([
  'context_status',
  'context_outline',
  'search_context',
  'read_context',
  'read_delivery',
]);
const SCOPES = ['session', 'project_sessions', 'tasks', 'memory'] as const;
type Scope = (typeof SCOPES)[number];
const VISIBILITIES = ['visible', 'covered', 'archived', 'omitted'] as const;
type Visibility = (typeof VISIBILITIES)[number];
type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function invalid(message: string): never {
  throw new Error(`InvalidArguments: ${message}`);
}
function expectKeys(obj: Plain, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) invalid(`${where} has unknown field ${key}`);
  }
}
function optString(
  obj: Plain,
  key: string,
  where: string,
  maxLength = 512,
  trim = true
): string | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') invalid(`${where}.${key} must be a string`);
  if (value.length > maxLength) invalid(`${where}.${key} exceeds ${maxLength} characters`);
  if (!trim) return value.length ? value : undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}
function requiredString(obj: Plain, key: string, where: string, maxLength = 256): string {
  const value = optString(obj, key, where, maxLength);
  if (value === undefined) invalid(`${where}.${key} is required`);
  return value;
}
function optInt(
  obj: Plain,
  key: string,
  where: string,
  min: number,
  max?: number
): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    invalid(`${where}.${key} must be an integer`);
  }
  if (value < min) invalid(`${where}.${key} must be at least ${min}`);
  if (max !== undefined && value > max) invalid(`${where}.${key} must be at most ${max}`);
  return value;
}
function optBool(obj: Plain, key: string, where: string): boolean | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') invalid(`${where}.${key} must be a boolean`);
  return value;
}
function optEnum<T extends string>(
  obj: Plain,
  key: string,
  where: string,
  values: readonly T[]
): T | undefined {
  const value = optString(obj, key, where, 64);
  if (value === undefined) return undefined;
  if (!values.includes(value as T)) invalid(`${where}.${key} must be one of ${values.join(', ')}`);
  return value as T;
}
function stringArray(
  obj: Plain,
  key: string,
  where: string,
  options: {
    maxItems?: number;
    maxLength?: number;
    enums?: readonly string[];
    dropAllBlank?: boolean;
  } = {}
): string[] | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) invalid(`${where}.${key} must be an array of strings`);
  const maxItems = options.maxItems ?? 32;
  if (value.length > maxItems) invalid(`${where}.${key} exceeds ${maxItems} items`);
  const maxLength = options.maxLength ?? 64;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') invalid(`${where}.${key} must be an array of strings`);
    if (item.length > maxLength) invalid(`${where}.${key} entries exceed ${maxLength} characters`);
    const trimmed = item.trim();
    if (options.enums && !options.enums.includes(trimmed)) {
      invalid(`${where}.${key} must use ${options.enums.join(', ')}`);
    }
    out.push(trimmed);
  }
  if (!out.length || (options.dropAllBlank && out.every((item) => !item))) return undefined;
  if (out.includes('')) invalid(`${where}.${key} entries must be non-empty`);
  return out;
}
function readRange(
  obj: Plain,
  key: string,
  where: string
): { start_ref: string; end_ref: string } | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (!isPlain(value)) invalid(`${where}.${key} must be an object`);
  const path = `${where}.${key}`;
  expectKeys(value, ['start_ref', 'end_ref'], path);
  const start_ref = optString(value, 'start_ref', path, 64);
  const end_ref = optString(value, 'end_ref', path, 64);
  if (!start_ref && !end_ref && value.start_ref !== undefined && value.end_ref !== undefined) {
    return undefined;
  }
  if (!start_ref || !end_ref) invalid(`${path} requires start_ref and end_ref`);
  if (!isMessageRef(start_ref) || !isMessageRef(end_ref)) {
    invalid(`${path} requires canonical message references`);
  }
  if (refSeq(start_ref) > refSeq(end_ref)) invalid(`${path} is a reversed range`);
  return { start_ref, end_ref };
}

export interface SearchArgs {
  scope?: Scope;
  project_id?: string;
  terms?: string[];
  match?: 'all' | 'any';
  regex?: string;
  filters?: {
    range?: { start_ref: string; end_ref: string };
    record_types?: string[];
    tool_names?: string[];
    call_ids?: string[];
    block_ids?: string[];
    visibility?: Visibility[];
    origins?: string[];
    time_from?: number;
    time_to?: number;
  };
  case_sensitive?: boolean;
  sort?: 'relevance' | 'oldest' | 'newest';
  cursor?: string;
  limit?: number;
}

export function normalizeSearchArgs(value: unknown): SearchArgs {
  if (!isPlain(value)) invalid('search_context arguments must be an object');
  expectKeys(
    value,
    [
      'scope',
      'project_id',
      'terms',
      'match',
      'regex',
      'filters',
      'case_sensitive',
      'sort',
      'cursor',
      'limit',
    ],
    'search'
  );
  const out: SearchArgs = {};
  const scope = optEnum(value, 'scope', 'search', SCOPES);
  if (scope) out.scope = scope;
  const project_id = optString(value, 'project_id', 'search', 128);
  if (project_id) out.project_id = project_id;
  const terms = stringArray(value, 'terms', 'search', {
    dropAllBlank: true,
    maxItems: 32,
    maxLength: 512,
  });
  if (terms) out.terms = terms;
  const match = optEnum(value, 'match', 'search', ['all', 'any'] as const);
  if (match) out.match = match;
  if (value.regex !== undefined && value.regex !== null) {
    if (typeof value.regex !== 'string') invalid('search.regex must be a string');
    if (Buffer.byteLength(value.regex, 'utf8') > 4096) invalid('search.regex exceeds 4 KiB');
    if (value.regex.trim().length) {
      assertSafeRegex(value.regex);
      out.regex = value.regex;
    }
  }
  if (out.terms && out.regex) {
    invalid(
      'Both terms and regex were provided; provide only one. Omit regex to search by keywords, e.g. {"scope":"memory","terms":["example"]}.'
    );
  }
  if (!out.terms && !out.regex) {
    invalid('Provide either terms or regex, e.g. {"terms":["example"]}.');
  }
  if (value.filters !== undefined && value.filters !== null) {
    if (!isPlain(value.filters)) invalid('search.filters must be an object');
    const raw = value.filters;
    expectKeys(
      raw,
      [
        'range',
        'record_types',
        'tool_names',
        'call_ids',
        'block_ids',
        'visibility',
        'origins',
        'time_from',
        'time_to',
      ],
      'search.filters'
    );
    const filters: NonNullable<SearchArgs['filters']> = {};
    const range = readRange(raw, 'range', 'search.filters');
    if (range) filters.range = range;
    const record_types = stringArray(raw, 'record_types', 'search.filters');
    if (record_types) filters.record_types = record_types;
    const tool_names = stringArray(raw, 'tool_names', 'search.filters');
    if (tool_names) filters.tool_names = tool_names;
    const call_ids = stringArray(raw, 'call_ids', 'search.filters');
    if (call_ids) filters.call_ids = call_ids;
    const block_ids = stringArray(raw, 'block_ids', 'search.filters');
    if (block_ids) filters.block_ids = block_ids;
    const visibility = stringArray(raw, 'visibility', 'search.filters', {
      maxItems: 4,
      enums: VISIBILITIES,
    });
    if (visibility) filters.visibility = visibility as Visibility[];
    const origins = stringArray(raw, 'origins', 'search.filters');
    if (origins) filters.origins = origins;
    const time_from = optInt(raw, 'time_from', 'search.filters', 0);
    if (time_from !== undefined) filters.time_from = time_from;
    const time_to = optInt(raw, 'time_to', 'search.filters', 0);
    if (time_to !== undefined) filters.time_to = time_to;
    if (
      filters.time_from !== undefined &&
      filters.time_to !== undefined &&
      filters.time_from > filters.time_to
    ) {
      invalid('search.filters.time_from must not exceed time_to');
    }
    if (Object.keys(filters).length) out.filters = filters;
  }
  const case_sensitive = optBool(value, 'case_sensitive', 'search');
  if (case_sensitive !== undefined) out.case_sensitive = case_sensitive;
  const sort = optEnum(value, 'sort', 'search', ['relevance', 'oldest', 'newest'] as const);
  if (sort) out.sort = sort;
  const cursor = optString(value, 'cursor', 'search', 4096);
  if (cursor) out.cursor = cursor;
  const limit = optInt(value, 'limit', 'search', 1, 100);
  if (limit !== undefined) out.limit = limit;
  return out;
}

export interface OutlineArgs {
  scope?: Scope;
  project_id?: string;
  selector?: {
    range?: { start_ref: string; end_ref: string };
    block_id?: string;
    user_turn_id?: string;
  };
  group_by?: 'none' | 'user_turn';
  cursor?: string;
  limit?: number;
}

export function normalizeOutlineArgs(value: unknown): OutlineArgs {
  if (!isPlain(value)) invalid('context_outline arguments must be an object');
  expectKeys(value, ['scope', 'project_id', 'selector', 'group_by', 'cursor', 'limit'], 'outline');
  const out: OutlineArgs = {};
  const scope = optEnum(value, 'scope', 'outline', SCOPES);
  if (scope) out.scope = scope;
  const project_id = optString(value, 'project_id', 'outline', 128);
  if (project_id) out.project_id = project_id;
  if (value.selector !== undefined && value.selector !== null) {
    if (!isPlain(value.selector)) invalid('outline.selector must be an object');
    const raw = value.selector;
    expectKeys(raw, ['range', 'block_id', 'user_turn_id'], 'outline.selector');
    const selector: NonNullable<OutlineArgs['selector']> = {};
    const range = readRange(raw, 'range', 'outline.selector');
    if (range) selector.range = range;
    const block_id = optString(raw, 'block_id', 'outline.selector', 64);
    if (block_id) selector.block_id = block_id;
    const user_turn_id = optString(raw, 'user_turn_id', 'outline.selector', 256);
    if (user_turn_id) selector.user_turn_id = user_turn_id;
    const localCount =
      Number(!!selector.range) + Number(!!selector.block_id) + Number(!!selector.user_turn_id);
    if (localCount > 1) {
      invalid('outline.selector accepts at most one of range, block_id, user_turn_id');
    }
    if (Object.keys(selector).length) out.selector = selector;
  }
  const group_by = optEnum(value, 'group_by', 'outline', ['none', 'user_turn'] as const);
  if (group_by) out.group_by = group_by;
  const cursor = optString(value, 'cursor', 'outline', 4096);
  if (cursor) out.cursor = cursor;
  const limit = optInt(value, 'limit', 'outline', 1, 200);
  if (limit !== undefined) out.limit = limit;
  return out;
}

export type ReadTarget =
  | { kind: 'message'; ref: string }
  | { kind: 'object'; ref: string }
  | { kind: 'range'; start_ref: string; end_ref: string }
  | { kind: 'block'; block_id: string }
  | { kind: 'call_pair'; call_id: string };

export interface ReadArgs {
  scope?: Scope;
  project_id?: string;
  target: ReadTarget;
  view?: 'text' | 'raw';
  part?: number;
  pointer?: string;
  lines?: { start?: number; count?: number };
  cursor?: string;
}

function normalizeTarget(value: unknown): ReadTarget {
  if (!isPlain(value)) invalid('read.target must be an object');
  expectKeys(value, ['kind', 'ref', 'start_ref', 'end_ref', 'block_id', 'call_id'], 'read.target');
  const kind = optEnum(value, 'kind', 'read.target', [
    'message',
    'object',
    'range',
    'block',
    'call_pair',
  ] as const);
  if (!kind) invalid('read.target.kind is required');
  const fields: Record<string, string | undefined> = {
    ref: optString(value, 'ref', 'read.target', 512),
    start_ref: optString(value, 'start_ref', 'read.target', 512),
    end_ref: optString(value, 'end_ref', 'read.target', 512),
    block_id: optString(value, 'block_id', 'read.target', 64),
    call_id: optString(value, 'call_id', 'read.target', 256),
  };
  const allowed: Record<typeof kind, readonly string[]> = {
    message: ['ref'],
    object: ['ref'],
    range: ['start_ref', 'end_ref'],
    block: ['block_id'],
    call_pair: ['call_id'],
  };
  const foreign = Object.keys(fields).find(
    (key) => fields[key] !== undefined && !allowed[kind].includes(key)
  );
  if (foreign) invalid(`target.kind=${kind} does not take ${foreign}`);
  if (kind === 'message' || kind === 'object') {
    if (!fields.ref) invalid(`target.kind=${kind} requires ref`);
    return { kind, ref: fields.ref };
  }
  if (kind === 'range') {
    if (!fields.start_ref || !fields.end_ref)
      invalid('target.kind=range requires start_ref and end_ref');
    return { kind, start_ref: fields.start_ref, end_ref: fields.end_ref };
  }
  if (kind === 'block') {
    if (!fields.block_id) invalid('target.kind=block requires block_id');
    return { kind, block_id: fields.block_id };
  }
  if (!fields.call_id) invalid('target.kind=call_pair requires call_id');
  return { kind: 'call_pair', call_id: fields.call_id };
}

export function normalizeReadArgs(value: unknown): ReadArgs {
  if (!isPlain(value)) invalid('read_context arguments must be an object');
  expectKeys(
    value,
    ['scope', 'project_id', 'target', 'view', 'part', 'pointer', 'lines', 'cursor'],
    'read'
  );
  const out: ReadArgs = { target: normalizeTarget(value.target) };
  const scope = optEnum(value, 'scope', 'read', SCOPES);
  if (scope) out.scope = scope;
  const project_id = optString(value, 'project_id', 'read', 128);
  if (project_id) out.project_id = project_id;
  const view = optEnum(value, 'view', 'read', ['text', 'raw'] as const);
  if (view) out.view = view;
  const part = optInt(value, 'part', 'read', 0);
  if (part !== undefined) out.part = part;
  const pointer = optString(value, 'pointer', 'read', 1024, false);
  if (pointer !== undefined) out.pointer = pointer;
  if (value.lines !== undefined && value.lines !== null) {
    if (!isPlain(value.lines)) invalid('read.lines must be an object');
    const raw = value.lines;
    expectKeys(raw, ['start', 'count'], 'read.lines');
    const lines: NonNullable<ReadArgs['lines']> = {};
    const start = optInt(raw, 'start', 'read.lines', 1);
    if (start !== undefined) lines.start = start;
    const count = optInt(raw, 'count', 'read.lines', 1);
    if (count !== undefined) lines.count = count;
    if (Object.keys(lines).length) out.lines = lines;
  }
  const cursor = optString(value, 'cursor', 'read', 4096);
  if (cursor) out.cursor = cursor;
  return out;
}

export interface DeliveryArgs {
  task_id: string;
  project_id?: string;
  field?: 'summary' | 'final_message' | 'delivery';
  cursor?: string;
}

export function normalizeDeliveryArgs(value: unknown): DeliveryArgs {
  if (!isPlain(value)) invalid('read_delivery arguments must be an object');
  expectKeys(value, ['task_id', 'project_id', 'field', 'cursor'], 'delivery');
  const out: DeliveryArgs = { task_id: requiredString(value, 'task_id', 'delivery', 128) };
  const project_id = optString(value, 'project_id', 'delivery', 128);
  if (project_id) out.project_id = project_id;
  const field = optEnum(value, 'field', 'delivery', [
    'summary',
    'final_message',
    'delivery',
  ] as const);
  if (field) out.field = field;
  const cursor = optString(value, 'cursor', 'delivery', 4096);
  if (cursor) out.cursor = cursor;
  return out;
}

function refSeq(ref: string): number {
  return isMessageRef(ref) ? Number(ref.slice(1)) : Number.MAX_SAFE_INTEGER;
}
function argsWithoutCursor(args: object): Plain {
  const copy: Plain = { ...(args as Plain) };
  delete copy.cursor;
  return copy;
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const obj = value as Plain;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(obj[key])}`)
    .join(',')}}`;
}
function digest(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}
function querySignature(tool: string, args: object): string {
  return digest({ tool, args: argsWithoutCursor(args) });
}
function encodeCursor(revision: string, query: string, pos: number, offset: number): string {
  return Buffer.from(JSON.stringify({ v: 1, revision, query, pos, offset })).toString('base64url');
}
function cursorStart(
  value: string | undefined,
  revision: string,
  query: string,
  allowOffset: boolean
): { pos: number; offset: number } {
  if (!value) return { pos: 0, offset: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    invalid('invalid cursor');
  }
  if (
    !isPlain(parsed) ||
    parsed.v !== 1 ||
    typeof parsed.revision !== 'string' ||
    typeof parsed.query !== 'string' ||
    typeof parsed.pos !== 'number' ||
    !Number.isSafeInteger(parsed.pos) ||
    parsed.pos < 0 ||
    typeof parsed.offset !== 'number' ||
    !Number.isSafeInteger(parsed.offset) ||
    parsed.offset < 0
  ) {
    invalid('invalid cursor');
  }
  if (parsed.revision !== revision || parsed.query !== query) {
    throw new Error('CursorExpired: source, query, sort or renderer changed');
  }
  if (!allowOffset && parsed.offset !== 0) invalid('invalid cursor');
  return { pos: parsed.pos, offset: parsed.offset };
}
function measure(value: unknown): { tokens: number; bytes: number } {
  const json = JSON.stringify(value);
  const text = json === undefined ? 'null' : json;
  const bytes = new TextEncoder().encode(text).length;
  return { tokens: Math.ceil(bytes / 3), bytes };
}
function fits(value: unknown, limits: ResultLimits): boolean {
  const measured = measure(value);
  return measured.tokens <= limits.tokens && measured.bytes <= limits.bytes;
}

function assertSafeRegex(pattern: string): void {
  if (/(?:[^\\][+*]){3}/.test(pattern)) invalid('regex has ambiguous adjacent repetitions');
  if (!pattern.length) invalid('regex must not be empty');
  type Group = { hasQuantifier: boolean; hasAlternation: boolean };
  const groups: Group[] = [];
  const mark = () => {
    for (const group of groups) group.hasQuantifier = true;
  };
  let i = 0;
  const quantifierAt = (index: number): number => {
    const char = pattern[index];
    if (char === '*' || char === '+' || char === '?') {
      return pattern[index + 1] === '?' ? 2 : 1;
    }
    if (char === '{') {
      const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(index));
      if (!match) return 0;
      const min = Number(match[1]);
      const max = match[2] === undefined ? min : match[2] === '' ? Infinity : Number(match[2]);
      if (min > 1000 || max > 1000) invalid('regex repetition bound exceeds 1000');
      const base = match[0].length;
      return pattern[index + base] === '?' ? base + 1 : base;
    }
    return 0;
  };
  while (i < pattern.length) {
    const char = pattern[i];
    if (char === '\\') {
      const next = pattern[i + 1];
      if (!next) invalid('regex is invalid');
      if (/[1-9]/.test(next) || (next === 'k' && pattern[i + 2] === '<')) {
        invalid('regex backreferences are not allowed');
      }
      i += 2;
      continue;
    }
    if (char === '[') {
      let j = i + 1;
      if (pattern[j] === '^') j += 1;
      if (pattern[j] === ']') j += 1;
      let closed = false;
      while (j < pattern.length) {
        if (pattern[j] === '\\') j += 2;
        else if (pattern[j] === ']') {
          closed = true;
          j += 1;
          break;
        } else j += 1;
      }
      if (!closed) invalid('regex is invalid');
      i = j;
      continue;
    }
    if (char === '(') {
      if (pattern[i + 1] === '?') {
        const kind = pattern[i + 2];
        if (kind === '=' || kind === '!') invalid('regex lookaround is not allowed');
        if (kind === '<') {
          const look = pattern[i + 3];
          if (look === '=' || look === '!') invalid('regex lookaround is not allowed');
          const close = pattern.indexOf('>', i + 3);
          if (close < 0) invalid('regex is invalid');
          groups.push({ hasAlternation: false, hasQuantifier: false });
          i = close + 1;
          continue;
        }
        if (kind === ':') {
          groups.push({ hasAlternation: false, hasQuantifier: false });
          i += 3;
          continue;
        }
        invalid('regex is invalid');
      }
      groups.push({ hasAlternation: false, hasQuantifier: false });
      i += 1;
      continue;
    }
    if (char === '|') {
      for (const group of groups) group.hasAlternation = true;
      i += 1;
      continue;
    }
    if (char === ')') {
      const group = groups.pop();
      if (!group) invalid('regex is invalid');
      const quantifierLength = quantifierAt(i + 1);
      if (quantifierLength > 0 && (group.hasQuantifier || group.hasAlternation)) {
        invalid('regex nests quantifiers or quantifies an alternation');
      }
      i += 1;
      continue;
    }
    const quantifierLength = quantifierAt(i);
    if (quantifierLength > 0) {
      mark();
      i += quantifierLength;
      continue;
    }
    i += 1;
  }
  try {
    new RegExp(pattern);
  } catch {
    invalid('regex is invalid');
  }
}

const SENSITIVE_KEY =
  /^(?:.*(?:api[-_]?key|secret|password|passwd|authorization|cookie|credential|private[-_]?key|signature)|(?:access|refresh|auth|bearer)?[-_]?token|token|x-api-key)$/i;

function sanitizeJson(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return undefined;
  if (depth >= 8) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => sanitizeJson(item, depth + 1) ?? null);
  const out: Plain = {};
  for (const [key, item] of Object.entries(value as Plain)) {
    if (SENSITIVE_KEY.test(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    const clean = sanitizeJson(item, depth + 1);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

function sanitizeContentBlock(block: unknown, committedCalls: Set<string>): unknown {
  if (!isPlain(block)) return { type: 'opaque', omitted: true };
  if (block.type === 'text') {
    return typeof block.text === 'string' ? { type: 'text', text: block.text } : { type: 'text' };
  }
  if (block.type === 'thinking') {
    return {
      type: 'thinking',
      ...(typeof block.thinking === 'string' ? { thinking: block.thinking } : {}),
    };
  }
  if (block.type === 'toolCall') {
    const id = typeof block.id === 'string' ? block.id : undefined;
    const name = typeof block.name === 'string' ? block.name : undefined;
    const args =
      id && committedCalls.has(id)
        ? { input_omitted: true }
        : (sanitizeJson(block.arguments ?? {}) as Plain);
    return {
      type: 'toolCall',
      ...(id ? { id } : {}),
      ...(name ? { name } : {}),
      arguments: args,
    };
  }
  if (block.type === 'image') {
    return {
      type: 'image',
      ...(typeof block.mimeType === 'string' ? { mimeType: block.mimeType } : {}),
      data_omitted: true,
    };
  }
  if (block.type === 'redacted_thinking' || block.type === 'redactedThinking') {
    return { type: 'redactedThinking' };
  }
  return { type: 'opaque', omitted: true };
}

function sanitizeMessageContent(message: Plain, committedCalls: Set<string>): unknown {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return [];
  return content.map((block) => sanitizeContentBlock(block, committedCalls));
}

function sanitizeMessage(message: Plain, committedCalls: Set<string>): Plain {
  const role = typeof message.role === 'string' ? message.role : 'unknown';
  const out: Plain = { role, content: sanitizeMessageContent(message, committedCalls) };
  if (typeof message.timestamp === 'number') out.timestamp = message.timestamp;
  if (role === 'toolResult') {
    if (typeof message.toolCallId === 'string') out.toolCallId = message.toolCallId;
    if (typeof message.toolName === 'string') out.toolName = message.toolName;
    if (typeof message.isError === 'boolean') out.isError = message.isError;
    if (message.details !== undefined) out.details = sanitizeJson(message.details) ?? {};
  }
  return out;
}

interface MessagePart {
  text: string;
  raw: unknown;
  decoded?: unknown;
  toolName?: string;
  callId?: string;
  unreadable?: boolean;
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? 'null';
}
function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function buildMessageParts(
  entry: LedgerMessage,
  callTools: Map<string, string>,
  committedCalls: Set<string>
): MessagePart[] {
  const rawMessage = entry.message as unknown as Plain;
  const content = rawMessage.content;
  const parts: MessagePart[] = [];
  if (typeof content === 'string') {
    parts.push({ raw: content, text: content });
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isPlain(block)) {
        parts.push({
          raw: { type: 'opaque', omitted: true },
          text: '[opaque content omitted]',
          unreadable: true,
        });
        continue;
      }
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push({ raw: block.text, text: block.text });
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        parts.push({
          raw: { type: 'thinking', thinking: block.thinking },
          text: block.thinking,
        });
      } else if (block.type === 'toolCall') {
        const id = typeof block.id === 'string' ? block.id : undefined;
        const name = typeof block.name === 'string' ? block.name : undefined;
        const args =
          id && committedCalls.has(id)
            ? { input_omitted: true }
            : (sanitizeJson(block.arguments ?? {}) as Plain);
        parts.push({
          ...(id ? { callId: id } : {}),
          decoded: args,
          ...(name ? { toolName: name } : {}),
          raw: sanitizeContentBlock(block, committedCalls),
          text: `${name ?? 'tool'}\n${prettyJson(args)}`,
        });
      } else if (block.type === 'image') {
        const mime = typeof block.mimeType === 'string' ? block.mimeType : undefined;
        parts.push({
          raw: sanitizeContentBlock(block, committedCalls),
          text: `[image${mime ? ` ${mime}` : ''}]`,
          unreadable: true,
        });
      } else {
        parts.push({
          raw: { type: 'opaque', omitted: true },
          text: '[opaque content omitted]',
          unreadable: true,
        });
      }
    }
  }
  if (entry.role === 'toolResult') {
    const callId =
      entry.resultId ??
      (typeof rawMessage.toolCallId === 'string' ? rawMessage.toolCallId : undefined);
    const fallbackName = typeof rawMessage.toolName === 'string' ? rawMessage.toolName : undefined;
    const name = (callId ? callTools.get(callId) : undefined) ?? fallbackName;
    for (const part of parts) {
      if (callId) part.callId = callId;
      if (name) part.toolName = name;
      if (!part.unreadable && part.decoded === undefined && typeof part.raw === 'string') {
        const parsed = tryParseJson(part.raw);
        if (parsed !== undefined) part.decoded = sanitizeJson(parsed);
      }
    }
  }
  return parts;
}

interface SessionRecord {
  ref: string;
  seq: number;
  kind: 'message' | 'summary';
  message?: LedgerMessage;
  block?: CompressionBlock;
  recordType: string;
  origin: string;
  visibility: Visibility;
  coveredBy?: BlockRef;
  toolName?: string;
  callId?: string;
  timestamp?: number;
  userTurnId?: string;
  toolNames: string[];
  callIds: string[];
  taskIds: string[];
  parts: MessagePart[];
  raw: unknown;
  isQueryOutput: boolean;
}

function sanitizeBlock(block: CompressionBlock): Plain {
  return {
    id: block.id,
    start_ref: block.start_ref,
    end_ref: block.end_ref,
    topic: block.topic,
    summary: block.summary,
    supersedes: [...block.supersedes],
  };
}

function allBlocksOf(snapshot: SessionContextSnapshot): CompressionBlock[] {
  const seen = new Set<string>();
  const blocks: CompressionBlock[] = [];
  for (const block of [...snapshot.allBlocks, ...snapshot.blocks]) {
    if (seen.has(block.id)) continue;
    seen.add(block.id);
    blocks.push(block);
  }
  return blocks;
}

function recordTypeOf(entry: LedgerMessage, parts: MessagePart[]): string {
  if (entry.origin === 'runtime_continuation') return 'runtime_continuation';
  if (entry.role === 'user') return 'user_input';
  if (entry.role === 'assistant') {
    return parts.some((part) => part.toolName !== undefined) ? 'tool_call' : 'model_text';
  }
  if (entry.role === 'toolResult') return 'tool_result';
  if (entry.role === 'system') return 'system';
  return 'model_text';
}

function uniqueStrings(values: (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => !!value))];
}

function buildRecords(snapshot: SessionContextSnapshot): SessionRecord[] {
  const callTools = new Map<string, string>();
  for (const entry of snapshot.messages) {
    const raw = entry.message as unknown as Plain;
    if (raw.role === 'assistant' && Array.isArray(raw.content)) {
      for (const block of raw.content) {
        if (
          isPlain(block) &&
          block.type === 'toolCall' &&
          typeof block.id === 'string' &&
          typeof block.name === 'string'
        ) {
          callTools.set(block.id, block.name);
        }
      }
    }
  }
  const activeById = new Map(snapshot.blocks.map((item) => [item.id, item]));
  const coveredBy = (ref: string): BlockRef | undefined => {
    const seq = refSeq(ref);
    for (const block of snapshot.blocks) {
      const start = refSeq(block.start_ref);
      const end = refSeq(block.end_ref);
      if (seq >= start && seq <= end) return block.id;
    }
    return undefined;
  };
  const messageRecords: SessionRecord[] = snapshot.messages.map((entry) => {
    const parts = buildMessageParts(entry, callTools, snapshot.committedCalls);
    const cover = entry.archived ? undefined : coveredBy(entry.ref);
    const committed = (entry.callIds ?? []).some((id) => snapshot.committedCalls.has(id));
    const visibility: Visibility = entry.archived
      ? 'archived'
      : cover
        ? 'covered'
        : committed
          ? 'omitted'
          : 'visible';
    const toolNames = uniqueStrings(parts.map((part) => part.toolName));
    if (
      entry.role === 'toolResult' &&
      toolNames.length === 0 &&
      typeof (entry.message as unknown as Plain).toolName === 'string'
    ) {
      toolNames.push((entry.message as unknown as Plain).toolName as string);
    }
    const callIds = uniqueStrings([
      ...parts.map((part) => part.callId),
      ...(entry.callIds ?? []),
      entry.resultId,
    ]);
    const rawMessage = entry.message as unknown as Plain;
    const resultTools =
      entry.role === 'toolResult'
        ? uniqueStrings([
            ...parts.map((part) => part.toolName),
            typeof rawMessage.toolName === 'string' ? rawMessage.toolName : undefined,
          ])
        : [];
    return {
      callId: callIds.length === 1 ? callIds[0] : undefined,
      callIds,
      coveredBy: entry.archived ? coveredBy(entry.ref) : cover,
      isQueryOutput:
        entry.role === 'toolResult' && resultTools.some((name) => QUERY_TOOLS.has(name)),
      kind: 'message',
      message: entry,
      origin: entry.origin || entry.role,
      parts,
      raw: sanitizeMessage(rawMessage, snapshot.committedCalls),
      recordType: recordTypeOf(entry, parts),
      ref: entry.ref,
      seq: refSeq(entry.ref),
      taskIds: entry.taskIds ?? [],
      timestamp: entry.timestamp,
      toolName: toolNames.length === 1 ? toolNames[0] : undefined,
      toolNames,
      userTurnId: entry.userTurnId,
      visibility,
    };
  });
  const messageByRef = new Map(snapshot.messages.map((entry) => [entry.ref, entry]));
  const blockRecords: (SessionRecord & { startSeq: number })[] = allBlocksOf(snapshot)
    .map((block) => {
      const startMessage = messageByRef.get(block.start_ref);
      const clean = sanitizeBlock(block);
      return {
        block,
        callIds: [],
        isQueryOutput: false,
        kind: 'summary' as const,
        origin: 'model_output',
        parts: [{ decoded: clean, raw: clean, text: `${block.topic}\n${block.summary}` }],
        raw: clean,
        recordType: 'summary',
        ref: block.id,
        seq: refSeq(block.start_ref),
        startSeq: refSeq(block.start_ref),
        taskIds: [],
        timestamp: startMessage?.timestamp,
        toolNames: [],
        userTurnId: startMessage?.userTurnId,
        visibility: (activeById.has(block.id) ? 'visible' : 'archived') as Visibility,
      };
    })
    .sort((a, b) => a.startSeq - b.startSeq || a.ref.localeCompare(b.ref));
  const records: SessionRecord[] = [];
  let blockIndex = 0;
  for (const record of messageRecords) {
    while (blockIndex < blockRecords.length && blockRecords[blockIndex].startSeq <= record.seq) {
      records.push(blockRecords[blockIndex]);
      blockIndex += 1;
    }
    records.push(record);
  }
  while (blockIndex < blockRecords.length) {
    records.push(blockRecords[blockIndex]);
    blockIndex += 1;
  }
  return records;
}

function countLines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) count += 1;
  return count;
}
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function paginate<T>(
  base: Plain,
  items: T[],
  start: number,
  limit: number,
  limits: ResultLimits,
  encodeNext: (next: number) => string,
  label: string
): { page: Plain; next_cursor: string | null } {
  let count = 0;
  while (count < limit && start + count < items.length) {
    const candidateCount = count + 1;
    const nextPos = start + candidateCount;
    const candidate = {
      ...base,
      items: items.slice(start, nextPos),
      next_cursor: nextPos < items.length ? encodeNext(nextPos) : null,
    };
    if (!fits(candidate, limits)) break;
    count = candidateCount;
  }
  if (count === 0 && start < items.length) throw new Error(`BudgetExceeded: ${label}`);
  let nextPos = start + count;
  let page: Plain = {
    ...base,
    items: items.slice(start, nextPos),
    next_cursor: nextPos < items.length ? encodeNext(nextPos) : null,
  };
  while (!fits(page, limits)) {
    if (count === 0) throw new Error(`BudgetExceeded: ${label}`);
    count -= 1;
    nextPos = start + count;
    page = {
      ...base,
      items: items.slice(start, nextPos),
      next_cursor: nextPos < items.length ? encodeNext(nextPos) : null,
    };
  }
  return { page, next_cursor: page.next_cursor as string | null };
}

function assertSessionScope(scope: Scope | undefined, tool: string): void {
  if (scope && scope !== 'session') {
    throw new Error(`Unsupported: ${tool} scope=${scope} requires remote query bridge`);
  }
}

export interface SearchIdentity {
  ref: string;
  record_type: string;
  origin: string;
  visibility: Visibility;
  covered_by?: string;
  tool_name?: string;
  call_id?: string;
  timestamp?: number;
}
export interface SearchSnippet {
  part: number;
  text: string;
  line_start: number;
  line_end: number;
  partial: boolean;
  tool_name?: string;
  call_id?: string;
}
export interface SearchResult {
  snapshot_revision: string;
  total: number;
  items: Array<{
    identity: SearchIdentity;
    matched_terms: number;
    match_count: number;
    snippets: SearchSnippet[];
  }>;
  next_cursor: string | null;
}

// Compile a constant script only. Both the expression and the records are data;
// a timeout interrupts native RegExp backtracking inside exec, not just between matches.
const scanPattern = new Script(`{
  const re = compiled ??= new RegExp(pattern, flags);
  const results = [];
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i], ranges = [];
    re.lastIndex = 0;
    let m;
    while (ranges.length < 500 && (m = re.exec(text))) {
      ranges.push([m.index, m.index + m[0].length]);
      if (!m[0].length) re.lastIndex++;
    }
    results.push(ranges);
  }
  results;
}`);

type Ranges = Array<[number, number]>;
interface SearchMatcher {
  find(text: string): Ranges;
  batch?: (texts: string[]) => Ranges[];
}

/** One matcher per term or one private VM per regex query. Never share a VM across requests. */
export function createSearchMatchers(args: SearchArgs): SearchMatcher[] {
  const flags = args.case_sensitive ? 'g' : 'gi';
  if (args.terms) {
    return args.terms.map((term) => {
      const pattern = new RegExp(escapeRegExp(term), flags);
      return {
        find(text: string) {
          const ranges: Ranges = [];
          pattern.lastIndex = 0;
          while (ranges.length < 500) {
            const match = pattern.exec(text);
            if (!match) break;
            ranges.push([match.index, match.index + match[0].length]);
            if (!match[0].length) pattern.lastIndex++;
          }
          return ranges;
        },
      };
    });
  }
  const context = createContext({ pattern: args.regex, flags, compiled: null });
  const batch = (texts: string[]): Ranges[] => {
    context.texts = texts;
    try {
      return scanPattern.runInContext(context, { timeout: 50 });
    } catch {
      invalid('regex search exceeded its time budget');
    } finally {
      context.texts = undefined;
    }
  };
  return [{ find: (text) => batch([text])[0], batch }];
}

export function searchContext(
  snapshot: SessionContextSnapshot,
  rawArgs: unknown,
  limits: ResultLimits | 'aggregate' = RESULT_LIMITS.search
): SearchResult {
  return prepareContextSearch(rawArgs)(snapshot, limits);
}

export function prepareContextSearch(rawArgs: unknown) {
  const args = normalizeSearchArgs(rawArgs);
  assertSessionScope(args.scope, 'search_context');
  const patterns = createSearchMatchers(args);
  return (snapshot: SessionContextSnapshot, limits: ResultLimits | 'aggregate') =>
    searchSnapshot(snapshot, args, patterns, limits);
}

interface SearchText {
  index: number;
  text: string;
  toolName?: string;
  callId?: string;
  matches?: Ranges;
}

function* searchInputs(
  records: SessionRecord[],
  filters: NonNullable<SearchArgs['filters']>,
  batch: SearchMatcher['batch'],
  deadline: number
) {
  // Each timed VM call starts a watchdog. Group small parts, but never join their contents:
  // anchors, offsets and the 500-match cap all belong to a single part.
  const pending: Array<{ record: SessionRecord; texts: SearchText[] }> = [];
  let count = 0;
  let chars = 0;
  function* flush() {
    if (!batch || !pending.length) return;
    if (performance.now() > deadline) invalid('regex search exceeded its time budget');
    const parts = pending.flatMap((item) => item.texts);
    const results = batch(parts.map((part) => part.text));
    for (const [i, part] of parts.entries()) part.matches = results[i];
    yield* pending;
    pending.length = count = chars = 0;
  }
  for (const record of records) {
    if (record.isQueryOutput) continue;
    if (filters.range) {
      const start = refSeq(filters.range.start_ref);
      const end = refSeq(filters.range.end_ref);
      if (record.seq < start || record.seq > end) continue;
    }
    if (filters.record_types && !filters.record_types.includes(record.recordType)) continue;
    if (filters.origins && !filters.origins.includes(record.origin)) continue;
    if (
      filters.visibility &&
      !filters.visibility.includes(record.visibility) &&
      !(record.coveredBy && filters.visibility.includes('covered'))
    )
      continue;
    if (
      filters.block_ids &&
      !filters.block_ids.some((id) => record.ref === id || record.coveredBy === id)
    ) {
      continue;
    }
    if (
      filters.time_from !== undefined &&
      (record.timestamp === undefined || record.timestamp < filters.time_from)
    ) {
      continue;
    }
    if (
      filters.time_to !== undefined &&
      (record.timestamp === undefined || record.timestamp > filters.time_to)
    ) {
      continue;
    }
    const toolFilter = !!(filters.tool_names || filters.call_ids);
    let selected = record.parts.map((part, index) => ({ index, part }));
    if (toolFilter) {
      selected = selected.filter(
        ({ part }) =>
          (part.toolName !== undefined || part.callId !== undefined) &&
          (!filters.tool_names ||
            (part.toolName !== undefined && filters.tool_names.includes(part.toolName))) &&
          (!filters.call_ids ||
            (part.callId !== undefined && filters.call_ids.includes(part.callId)))
      );
      if (!selected.length) continue;
    }
    const texts: SearchText[] = [];
    for (const { index, part } of selected) {
      if (!part.unreadable && part.text.length) {
        texts.push({ callId: part.callId, index, text: part.text, toolName: part.toolName });
      }
      if (part.toolName && !part.text.includes(part.toolName)) {
        texts.push({ callId: part.callId, index, text: part.toolName, toolName: part.toolName });
      }
    }
    if (!texts.length) continue;
    if (!batch) {
      yield { record, texts };
      continue;
    }
    const size = texts.reduce((sum, part) => sum + part.text.length, 0);
    if (count + texts.length > 32 || chars + size > 64 * 1024) yield* flush();
    if (texts.length > 32 || size > 64 * 1024) {
      yield { record, texts };
      continue;
    }
    pending.push({ record, texts });
    count += texts.length;
    chars += size;
  }
  yield* flush();
}

function searchSnapshot(
  snapshot: SessionContextSnapshot,
  args: SearchArgs,
  patterns: SearchMatcher[],
  limits: ResultLimits | 'aggregate'
): SearchResult {
  const deadline = performance.now() + 1000;
  const matchAll = (args.match ?? 'all') === 'all';
  const hits: Array<{
    identity: SearchIdentity;
    matched: number;
    count: number;
    snippets: SearchSnippet[];
    timestamp: number;
  }> = [];
  const inputs = searchInputs(
    buildRecords(snapshot),
    args.filters ?? {},
    patterns[0].batch,
    deadline
  );
  for (const { record, texts } of inputs) {
    const matchedTerms = new Set<number>();
    let matchCount = 0;
    const snippets: SearchSnippet[] = [];
    for (const { index, text, toolName, callId, matches: prepared } of texts) {
      const ranges: Ranges = [];
      for (const [patternIndex, matcher] of patterns.entries()) {
        if (args.regex && !prepared && performance.now() > deadline)
          invalid('regex search exceeded its time budget');
        const matches = prepared ?? matcher.find(text);
        if (matches.length) matchedTerms.add(patternIndex);
        matchCount += matches.length;
        ranges.push(...matches);
      }
      if (!ranges.length) continue;
      ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const windows: Array<[number, number]> = [];
      for (const [start, end] of ranges) {
        const left = Math.max(0, start - 80);
        const right = Math.max(left + 1, Math.min(text.length, end + 80, left + 360));
        const last = windows.at(-1);
        if (last && left <= last[1]) last[1] = Math.max(last[1], right);
        else windows.push([left, right]);
      }
      for (const [left, right] of windows) {
        if (snippets.length >= 3) break;
        const snippetText = text.slice(left, right);
        const lineStart = countLines(text.slice(0, left)) + 1;
        const lineEnd =
          lineStart + Math.max(0, countLines(snippetText) - (snippetText.endsWith('\n') ? 1 : 0));
        snippets.push({
          ...(callId ? { call_id: callId } : {}),
          line_end: lineEnd,
          line_start: lineStart,
          partial: left > 0 || right < text.length || right === left + 360,
          part: index,
          text: snippetText,
          ...(toolName ? { tool_name: toolName } : {}),
        });
      }
    }
    if (!matchedTerms.size) continue;
    if (matchAll && matchedTerms.size !== patterns.length) continue;
    const identity: SearchIdentity = {
      origin: record.origin,
      record_type: record.recordType,
      ref: record.ref,
      visibility: record.visibility,
    };
    if (record.coveredBy) identity.covered_by = record.coveredBy;
    if (record.toolName) identity.tool_name = record.toolName;
    if (record.callId) identity.call_id = record.callId;
    if (record.timestamp !== undefined) identity.timestamp = record.timestamp;
    hits.push({
      count: matchCount,
      identity,
      matched: matchedTerms.size,
      snippets,
      timestamp: record.timestamp ?? 0,
    });
  }
  const sort = args.sort ?? 'relevance';
  hits.sort((a, b) => {
    if (sort === 'oldest' || sort === 'newest') {
      const diff = sort === 'oldest' ? a.timestamp - b.timestamp : b.timestamp - a.timestamp;
      return diff || a.identity.ref.localeCompare(b.identity.ref);
    }
    return (
      b.matched - a.matched ||
      b.count - a.count ||
      b.timestamp - a.timestamp ||
      a.identity.ref.localeCompare(b.identity.ref)
    );
  });
  const signature = querySignature('search_context', args);
  const start = cursorStart(args.cursor, snapshot.revision, signature, false);
  if (start.pos > hits.length) throw new Error('CursorExpired: search position');
  const items = hits.map((hit) => ({
    identity: hit.identity,
    match_count: hit.count,
    matched_terms: hit.matched,
    snippets: hit.snippets,
  }));
  // Main applies the outer cursor after merging registered sessions. Do not drop
  // records by applying a second, unrelated, per-session byte budget first.
  if (limits === 'aggregate')
    return { items, next_cursor: null, snapshot_revision: snapshot.revision, total: items.length };
  const base = {
    items: [] as unknown[],
    next_cursor: null,
    snapshot_revision: snapshot.revision,
    total: hits.length,
  };
  const { page } = paginate(
    base,
    items,
    start.pos,
    args.limit ?? 20,
    limits,
    (next) => encodeCursor(snapshot.revision, signature, next, 0),
    'one search identity/snippet cannot fit page'
  );
  return page as unknown as SearchResult;
}

export interface OutlineItem {
  ref: string;
  record_type: string;
  origin: string;
  visibility: Visibility;
  covered_by?: string;
  tool_name?: string;
  call_id?: string;
  timestamp?: number;
  user_turn_id?: string | null;
  preview: string;
}
export interface OutlineResult {
  snapshot_revision: string;
  total: number;
  items: OutlineItem[];
  next_cursor: string | null;
}

export function outlineContext(
  snapshot: SessionContextSnapshot,
  rawArgs: unknown,
  limits: ResultLimits | 'aggregate' = RESULT_LIMITS.outline
): OutlineResult {
  const args = normalizeOutlineArgs(rawArgs);
  assertSessionScope(args.scope, 'context_outline');
  let records = buildRecords(snapshot);
  const selector = args.selector;
  if (selector) {
    if (selector.range) {
      const start = refSeq(selector.range.start_ref);
      const end = refSeq(selector.range.end_ref);
      records = records.filter((record) => record.seq >= start && record.seq <= end);
    } else if (selector.block_id) {
      if (!isBlockRef(selector.block_id)) invalid('outline.selector.block_id must be a block ref');
      const id = selector.block_id;
      records = records.filter((record) => record.ref === id || record.coveredBy === id);
      if (!records.length) throw new Error('UnknownRef: outline block');
    } else if (selector.user_turn_id) {
      const wanted = selector.user_turn_id;
      let turn: string | undefined;
      for (const entry of snapshot.messages) {
        if (
          entry.userTurnId === wanted ||
          entry.entryId === wanted ||
          (entry.ref === wanted && (entry.realUser ?? entry.role === 'user'))
        ) {
          turn = entry.userTurnId ?? entry.ref;
          break;
        }
      }
      if (!turn) throw new Error('UnknownRef: real user turn');
      records = records.filter((record) => record.userTurnId === turn);
      if (!records.length) throw new Error('UnknownRef: real user turn');
    }
  }
  const items: OutlineItem[] = records.map((record) => {
    const preview = record.parts
      .filter((part) => !part.unreadable)
      .map((part) => part.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    const item: OutlineItem = {
      origin: record.origin,
      preview,
      record_type: record.recordType,
      ref: record.ref,
      visibility: record.visibility,
    };
    if (record.coveredBy) item.covered_by = record.coveredBy;
    if (record.toolName) item.tool_name = record.toolName;
    if (record.callId) item.call_id = record.callId;
    if (record.timestamp !== undefined) item.timestamp = record.timestamp;
    if (args.group_by === 'user_turn') item.user_turn_id = record.userTurnId ?? null;
    return item;
  });
  const signature = querySignature('context_outline', args);
  if (limits === 'aggregate')
    return { items, next_cursor: null, snapshot_revision: snapshot.revision, total: items.length };
  const start = cursorStart(args.cursor, snapshot.revision, signature, false);
  if (start.pos > items.length) throw new Error('CursorExpired: outline position');
  const base = {
    items: [] as unknown[],
    next_cursor: null,
    snapshot_revision: snapshot.revision,
    total: items.length,
  };
  const { page } = paginate(
    base,
    items,
    start.pos,
    args.limit ?? 50,
    limits,
    (next) => encodeCursor(snapshot.revision, signature, next, 0),
    'one outline identity cannot fit page'
  );
  return page as unknown as OutlineResult;
}

interface ReadSelection {
  record: SessionRecord;
  partIndex: number;
  part: MessagePart;
  pointer?: string;
  lineStart: number;
  text: string;
}

function resolvePointer(root: unknown, pointer: string): unknown {
  if (pointer !== '' && !pointer.startsWith('/')) {
    throw new Error('InvalidPointer: RFC6901 pointer must start with /');
  }
  if (pointer === '') return root;
  let current = root;
  for (const rawToken of pointer.slice(1).split('/')) {
    if (/~(?![01])/.test(rawToken)) throw new Error('InvalidPointer: invalid pointer escape');
    const token = rawToken.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(token))
        throw new Error('InvalidPointer: RFC6901 pointer not found');
      const index = Number(token);
      if (index >= current.length) throw new Error('InvalidPointer: RFC6901 pointer not found');
      current = current[index];
    } else if (isPlain(current)) {
      if (!Object.hasOwn(current, token))
        throw new Error('InvalidPointer: RFC6901 pointer not found');
      current = current[token];
    } else {
      throw new Error('InvalidPointer: RFC6901 pointer not found');
    }
  }
  return current;
}

function sliceLines(text: string, startLine: number, count: number): string {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  if (startLine > starts.length) invalid('line start exceeds selected part');
  const from = starts[startLine - 1];
  const endLineIndex = startLine - 1 + count;
  const to = endLineIndex < starts.length ? starts[endLineIndex] : text.length;
  return text.slice(from, to);
}

function buildReadSelections(snapshot: SessionContextSnapshot, args: ReadArgs): ReadSelection[] {
  const records = buildRecords(snapshot);
  const messageByRef = new Map(
    records.filter((record) => record.kind === 'message').map((record) => [record.ref, record])
  );
  const blockByRef = new Map(
    records.filter((record) => record.kind === 'summary').map((record) => [record.ref, record])
  );
  const target = args.target;
  let selectedRecords: SessionRecord[] = [];
  if (target.kind === 'message' || target.kind === 'object') {
    if (target.kind === 'object') {
      let ref: ReturnType<typeof parseObjectRef>;
      try {
        ref = parseObjectRef(target.ref);
      } catch {
        invalid('InvalidObjectRef: invalid object reference');
      }
      if (ref.kind !== 'message') {
        throw new Error(`Unsupported: object reference ${ref.kind} requires remote query bridge`);
      }
      if (ref.sessionId) {
        throw new Error('Unsupported: session-qualified reference requires remote query bridge');
      }
    } else if (!isMessageRef(target.ref)) {
      invalid('target.ref must be a session message reference');
    }
    const record = messageByRef.get(target.ref);
    if (!record) throw new Error('UnknownRef: message not found');
    selectedRecords = [record];
  } else if (target.kind === 'block') {
    if (!isBlockRef(target.block_id)) invalid('target.block_id must be a block reference');
    const record = blockByRef.get(target.block_id);
    if (!record) throw new Error('UnknownRef: compression block not found');
    selectedRecords = [record];
  } else if (target.kind === 'range') {
    if (!isMessageRef(target.start_ref) || !isMessageRef(target.end_ref)) {
      invalid('range requires canonical message references');
    }
    const startIndex = snapshot.messages.findIndex((entry) => entry.ref === target.start_ref);
    const endIndex = snapshot.messages.findIndex((entry) => entry.ref === target.end_ref);
    if (startIndex < 0) throw new Error('UnknownRef: range start');
    if (endIndex < 0) throw new Error('UnknownRef: range end');
    if (startIndex > endIndex) invalid('reversed range');
    selectedRecords = snapshot.messages
      .slice(startIndex, endIndex + 1)
      .map((entry) => messageByRef.get(entry.ref)!);
  } else {
    const matched = records.filter(
      (record) => record.kind === 'message' && record.callIds.includes(target.call_id)
    );
    if (!matched.length) throw new Error('UnknownRef: call pair not found');
    selectedRecords = matched;
  }
  const view = args.view ?? 'text';
  const startLine = args.lines?.start ?? 1;
  const count = args.lines?.count ?? 200;
  const selections: ReadSelection[] = [];
  for (const record of selectedRecords) {
    for (let index = 0; index < record.parts.length; index += 1) {
      if (args.part !== undefined && args.part !== index) continue;
      const part = record.parts[index];
      let text: string;
      if (args.pointer !== undefined) {
        if (part.decoded === undefined) {
          throw new Error('InvalidPointer: selected part has no JSON structure');
        }
        const selected = resolvePointer(part.decoded, args.pointer);
        text = view === 'text' && typeof selected === 'string' ? selected : prettyJson(selected);
      } else if (view === 'raw') {
        text = typeof part.raw === 'string' ? part.raw : prettyJson(part.raw);
      } else {
        text = part.text;
      }
      const windowed = sliceLines(text, startLine, count);
      selections.push({
        lineStart: startLine,
        part,
        partIndex: index,
        ...(args.pointer !== undefined ? { pointer: args.pointer } : {}),
        record,
        text: windowed,
      });
    }
  }
  if (!selections.length) {
    if (args.part !== undefined) invalid('part index out of bounds');
    throw new Error('UnknownRef: no readable parts');
  }
  return selections;
}

interface ReadPart {
  ref: string;
  record_type: string;
  part: number;
  pointer?: string;
  line_start: number;
  line_end: number;
  text: string;
  partial_line: boolean;
  tool_name?: string;
  call_id?: string;
}
export interface ReadResult {
  snapshot_revision: string;
  parts: ReadPart[];
  next_cursor: string | null;
}

function makeReadPart(selection: ReadSelection, startOffset: number, endOffset: number): ReadPart {
  const text = selection.text.slice(startOffset, endOffset);
  const before = selection.text.slice(0, startOffset);
  const lineStart = selection.lineStart + countLines(before);
  const lineEnd = lineStart + Math.max(0, countLines(text) - (text.endsWith('\n') ? 1 : 0));
  const partialLine =
    (startOffset > 0 && !before.endsWith('\n')) ||
    (endOffset < selection.text.length && !text.endsWith('\n'));
  return {
    ...(selection.part.callId ? { call_id: selection.part.callId } : {}),
    line_end: lineEnd,
    line_start: lineStart,
    partial_line: partialLine,
    part: selection.partIndex,
    ...(selection.pointer !== undefined ? { pointer: selection.pointer } : {}),
    record_type: selection.record.recordType,
    ref: selection.record.ref,
    text,
    ...(selection.part.toolName ? { tool_name: selection.part.toolName } : {}),
  };
}

export function readContext(
  snapshot: SessionContextSnapshot,
  rawArgs: unknown,
  limits: ResultLimits = RESULT_LIMITS.read
): ReadResult {
  const args = normalizeReadArgs(rawArgs);
  assertSessionScope(args.scope, 'read_context');
  const selections = buildReadSelections(snapshot, args);
  const signature = querySignature('read_context', args);
  const start = cursorStart(args.cursor, snapshot.revision, signature, true);
  if (start.pos > selections.length) throw new Error('CursorExpired: read position');
  const output = (parts: ReadPart[], pos: number, offset: number): ReadResult => ({
    next_cursor:
      pos < selections.length ? encodeCursor(snapshot.revision, signature, pos, offset) : null,
    parts,
    snapshot_revision: snapshot.revision,
  });
  let pos = start.pos;
  let offset = start.offset;
  if (pos < selections.length) {
    const currentText = selections[pos].text;
    if (
      offset > currentText.length ||
      (offset < currentText.length &&
        offset > 0 &&
        currentText.charCodeAt(offset) >= 0xdc00 &&
        currentText.charCodeAt(offset) <= 0xdfff)
    ) {
      throw new Error('CursorExpired: invalid read position');
    }
  } else if (offset !== 0) {
    throw new Error('CursorExpired: invalid read position');
  }
  const parts: ReadPart[] = [];
  while (pos < selections.length) {
    const selection = selections[pos];
    const remainingLength = selection.text.length - offset;
    if (remainingLength === 0) {
      const part = makeReadPart(selection, offset, offset);
      const candidate = output([...parts, part], pos + 1, 0);
      if (!fits(candidate, limits)) {
        if (!parts.length) throw new Error('BudgetExceeded: result cannot fit');
        break;
      }
      parts.push(part);
      pos += 1;
      offset = 0;
      continue;
    }
    const fullPart = makeReadPart(selection, offset, selection.text.length);
    if (fits(output([...parts, fullPart], pos + 1, 0), limits)) {
      parts.push(fullPart);
      pos += 1;
      offset = 0;
      continue;
    }
    if (parts.length > 0) break;
    const remaining = selection.text.slice(offset);
    const boundaries = [0];
    for (let index = 0; index < remaining.length; ) {
      const code = remaining.codePointAt(index)!;
      index += code > 0xffff ? 2 : 1;
      boundaries.push(index);
    }
    let low = 0;
    let high = boundaries.length - 2;
    let best = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const endOffset = offset + boundaries[middle];
      const part = makeReadPart(selection, offset, endOffset);
      if (fits(output([part], pos, endOffset), limits)) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (best < 0) throw new Error('BudgetExceeded: result cannot fit one character');
    const endOffset = offset + boundaries[best];
    parts.push(makeReadPart(selection, offset, endOffset));
    if (endOffset >= selection.text.length) {
      pos += 1;
      offset = 0;
    } else {
      offset = endOffset;
    }
    break;
  }
  const final = output(parts, pos, offset);
  if (!fits(final, limits)) throw new Error('BudgetExceeded: result exceeds limit');
  return final;
}

export interface DeliveryResult {
  snapshot_revision: string;
  ref: string;
  record_type: 'tool_result';
  task_id: string;
  field: 'summary' | 'final_message' | 'delivery';
  text: string;
  total_bytes: number;
  total_chars: number;
  content_ref: string;
  next_cursor: string | null;
}

function messageText(message: Plain): string {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (block): block is Plain =>
        isPlain(block) && block.type === 'text' && typeof block.text === 'string'
    )
    .map((block) => block.text as string)
    .join('');
}

export function readDelivery(
  snapshot: SessionContextSnapshot,
  rawArgs: unknown,
  limits: ResultLimits = RESULT_LIMITS.delivery
): DeliveryResult {
  const args = normalizeDeliveryArgs(rawArgs);
  if (args.project_id) {
    throw new Error('Unsupported: project delivery query requires remote query bridge');
  }
  const field = args.field ?? 'summary';
  const candidates = snapshot.messages.filter((entry) => entry.taskIds?.includes(args.task_id));
  const target =
    [...candidates].reverse().find((entry) => entry.role === 'toolResult') ?? candidates.at(-1);
  if (!target) throw new Error('UnknownRef: saved task delivery');
  const rawMessage = target.message as unknown as Plain;
  const details = isPlain(rawMessage.details) ? rawMessage.details : undefined;
  const detailValue = details?.[field];
  const text = typeof detailValue === 'string' ? detailValue : messageText(rawMessage);
  const bytes = new TextEncoder().encode(text).length;
  const contentRef = createHash('sha256').update(text, 'utf8').digest('hex');
  const signature = querySignature('read_delivery', args);
  const start = cursorStart(args.cursor, snapshot.revision, signature, true);
  if (start.pos !== 0) throw new Error('CursorExpired: invalid delivery position');
  const offset = start.offset;
  if (
    offset > text.length ||
    (offset < text.length &&
      offset > 0 &&
      text.charCodeAt(offset) >= 0xdc00 &&
      text.charCodeAt(offset) <= 0xdfff)
  ) {
    throw new Error('CursorExpired: invalid delivery position');
  }
  const metadata = {
    content_ref: contentRef,
    field,
    record_type: 'tool_result' as const,
    ref: target.ref,
    snapshot_revision: snapshot.revision,
    task_id: args.task_id,
    total_bytes: bytes,
    total_chars: [...text].length,
  };
  const output = (end: number): DeliveryResult => ({
    ...metadata,
    next_cursor: end < text.length ? encodeCursor(snapshot.revision, signature, 0, end) : null,
    text: text.slice(offset, end),
  });
  if (fits(output(text.length), limits)) return output(text.length);
  const remaining = text.slice(offset);
  const boundaries = [0];
  for (let index = 0; index < remaining.length; ) {
    const code = remaining.codePointAt(index)!;
    index += code > 0xffff ? 2 : 1;
    boundaries.push(index);
  }
  let low = 0;
  let high = boundaries.length - 2;
  let best = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (fits(output(offset + boundaries[middle]), limits)) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (best < 0) throw new Error('BudgetExceeded: delivery result cannot fit one character');
  const result = output(offset + boundaries[best]);
  if (!fits(result, limits)) throw new Error('BudgetExceeded: delivery result exceeds limit');
  return result;
}

export function countUnansweredToolCalls(snapshot: SessionContextSnapshot): number {
  const calls = new Set<string>();
  const results = new Set<string>();
  for (const entry of snapshot.messages) {
    for (const id of entry.callIds ?? []) calls.add(id);
    if (entry.resultId) results.add(entry.resultId);
  }
  let count = 0;
  for (const id of calls) if (!results.has(id)) count += 1;
  return count;
}

export function resultTokenBudget(
  snapshot: SessionContextSnapshot,
  config: BudgetConfig,
  baseLocalTokens: number,
  hardTokens: number
): number {
  const available = availableLocalResultTokens(snapshot.budget, config, baseLocalTokens);
  return Math.min(hardTokens, splitResultBudget(available, countUnansweredToolCalls(snapshot)));
}
