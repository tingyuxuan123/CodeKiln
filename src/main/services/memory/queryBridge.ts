import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { isMessageRef, parseObjectRef } from '@shared/contextEngine';
import {
  MemoryError,
  type MemoryResident,
  type QuoteSource,
  type Scope,
  type StoredEntry,
  type StoredPage,
} from '@shared/memory/types';
import {
  readContextSnapshot,
  type SessionContextSnapshot,
} from '../../../agent/contextEngine/ledger';
import {
  createSearchMatchers,
  type DeliveryArgs,
  type DeliveryResult,
  normalizeDeliveryArgs,
  normalizeOutlineArgs,
  normalizeReadArgs,
  normalizeSearchArgs,
  type OutlineArgs,
  outlineContext,
  prepareContextSearch,
  type ReadArgs,
  readContext,
  readDelivery,
  type SearchArgs,
} from '../../../agent/contextEngine/queryEngine';
import { parsePiHistoryBranch } from '../childHistory';
import type { SourceAuthorityRegistry } from '../sourceAuthorityRegistry';

export interface MemoryQueryMemory {
  list(scope: Scope, projectKey?: string): Promise<StoredEntry[]>;
  preciseRead(ref: string): Promise<StoredEntry | StoredPage>;
  scanResident(projectKey: string): Promise<MemoryResident>;
}

export interface MemoryQueryBridgeOptions {
  registry: Pick<SourceAuthorityRegistry, 'project' | 'conversation' | 'projection'>;
  memory: MemoryQueryMemory;
  sessionRoot: string;
  projectKey: string;
  conversationId: string;
  projectId: string;
  /** True only for Main-owned read-only dream sessions querying their source project. */
  readOnlyProjectSession?: boolean;
  signal?: AbortSignal;
}

interface ScannedJournal {
  snapshot?: SessionContextSnapshot;
  taskIds: Set<string>;
}

// Each RPC gets a fresh bridge. Only overlap reads within one authority registry and discard
// the promise before consumers run, so a later query always reopens the journal.
const projectReads = new WeakMap<
  MemoryQueryBridgeOptions['registry'],
  { key: string; pending: Promise<ScannedJournal | undefined> }
>();

const MAX_SESSION_BYTES = 64 * 1024 * 1024;
const MAX_TASK_LOG_BYTES = 16 * 1024 * 1024;
const TOOLS = new Set(['context_outline', 'search_context', 'read_context', 'read_delivery']);
type RemoteScope = 'memory' | 'project_sessions' | 'tasks';
const REMOTE_SCOPES = new Set<RemoteScope>(['memory', 'project_sessions', 'tasks']);
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function fail(code: ConstructorParameters<typeof MemoryError>[0], message: string): never {
  throw new MemoryError(code, `${code}: ${message}`);
}

function asError(error: unknown): MemoryError {
  if (error instanceof MemoryError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith('UnknownRef')) {
    return new MemoryError('UnknownRef', 'UnknownRef: referenced item was not found');
  }
  if (message.startsWith('InvalidPointer')) {
    return new MemoryError('InvalidArguments', 'InvalidArguments: invalid pointer');
  }
  if (message.startsWith('CursorExpired')) {
    return new MemoryError('InvalidArguments', 'InvalidArguments: CursorExpired: stale cursor');
  }
  if (message.startsWith('InvalidArguments')) {
    return new MemoryError('InvalidArguments', 'InvalidArguments: invalid arguments');
  }
  if (message.startsWith('BudgetExceeded')) {
    return new MemoryError('Conflict', 'Conflict: result exceeds budget');
  }
  if (message.startsWith('InvalidFile')) {
    return new MemoryError('InvalidFile', 'InvalidFile: file is invalid');
  }
  if (message.startsWith('ScopeDenied')) {
    return new MemoryError('ScopeDenied', 'ScopeDenied: access denied');
  }
  if (message.startsWith('SecretDetected')) {
    return new MemoryError('SecretDetected', 'SecretDetected: content rejected');
  }
  return new MemoryError('Unavailable', 'Unavailable: memory query failed');
}

function normalizeArgs<T>(normalizer: (value: unknown) => T, value: unknown): T {
  try {
    return normalizer(value);
  } catch (error) {
    if (error instanceof MemoryError) throw error;
    throw asError(error);
  }
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(obj[key])}`)
    .join(',')}}`;
}

function digest(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function within(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function countLines(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) count += 1;
  }
  return count;
}

function messageText(message: unknown): string {
  if (!isPlain(message)) return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (block): block is { type: 'text'; text: string } =>
        isPlain(block) && block.type === 'text' && typeof block.text === 'string'
    )
    .map((block) => block.text)
    .join('');
}

function detailStrings(message: unknown): string[] {
  if (!isPlain(message) || !isPlain(message.details)) return [];
  const details = message.details;
  return ['summary', 'final_message', 'delivery']
    .map((key) => details[key])
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
}

function encodeCursor(revision: string, signature: string, pos: number): string {
  return Buffer.from(JSON.stringify({ v: 1, revision, signature, pos })).toString('base64url');
}

function querySignature(tool: string, args: object): string {
  const copy = { ...(args as Record<string, unknown>) };
  delete copy.cursor;
  return digest({ tool, args: copy });
}

function decodeCursor(cursor: string, signature: string): { pos: number; revision: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    fail('InvalidArguments', 'CursorExpired: invalid cursor');
  }
  if (
    !isPlain(parsed) ||
    parsed.v !== 1 ||
    typeof parsed.revision !== 'string' ||
    parsed.signature !== signature ||
    typeof parsed.pos !== 'number' ||
    !Number.isSafeInteger(parsed.pos) ||
    parsed.pos < 0
  ) {
    fail('InvalidArguments', 'CursorExpired: stale or invalid cursor');
  }
  return { pos: parsed.pos, revision: parsed.revision };
}

interface SearchSnippet {
  part: number;
  text: string;
  line_start: number;
  line_end: number;
  partial: boolean;
}

interface SearchMatch {
  matched_terms: number;
  match_count: number;
  snippets: SearchSnippet[];
}

function matchSearchText(
  text: string,
  args: SearchArgs,
  patterns: ReturnType<typeof createSearchMatchers>
): SearchMatch | null {
  const matched = new Set<number>();
  const ranges: Array<[number, number]> = [];
  let matchCount = 0;
  patterns.forEach((pattern, index) => {
    const found = pattern.find(text);
    if (!found.length) return;
    matched.add(index);
    matchCount += found.length;
    ranges.push(...found);
  });
  if (!ranges.length) return null;
  if ((args.match ?? 'all') === 'all' && matched.size < patterns.length) return null;
  ranges.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const windows: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const left = Math.max(0, start - 80);
    const right = Math.max(left + 1, Math.min(text.length, end + 80, left + 360));
    const last = windows.at(-1);
    if (last && left <= last[1]) last[1] = Math.max(last[1], right);
    else windows.push([left, right]);
  }
  const snippets: SearchSnippet[] = [];
  for (const [left, right] of windows) {
    if (snippets.length >= 3) break;
    const snippet = text.slice(left, right);
    const lineStart = countLines(text.slice(0, left)) + 1;
    const lineEnd = lineStart + Math.max(0, countLines(snippet) - (snippet.endsWith('\n') ? 1 : 0));
    snippets.push({
      line_end: lineEnd,
      line_start: lineStart,
      partial: left > 0 || right < text.length || right === left + 360,
      part: 0,
      text: snippet,
    });
  }
  return { match_count: matchCount, matched_terms: matched.size, snippets };
}

function pageWindow(args: { cursor?: string; limit?: number }, tool: string, defaultLimit: number) {
  const signature = querySignature(tool, args);
  const cursor = args.cursor ? decodeCursor(args.cursor, signature) : undefined;
  const start = cursor?.pos ?? 0;
  const end = start + (args.limit ?? defaultLimit);
  return {
    start,
    end,
    // Project scans only know their aggregate revision once the last session has been read.
    finish(revision: string, total: number) {
      if (cursor && cursor.revision !== revision)
        fail('InvalidArguments', 'CursorExpired: stale or invalid cursor');
      if (start > total) fail('InvalidArguments', 'CursorExpired: cursor position');
      return end < total ? encodeCursor(revision, signature, end) : null;
    },
  };
}

function paginate<T>(
  items: T[],
  args: { cursor?: string; limit?: number },
  tool: string,
  revision: string,
  defaultLimit: number
): { page: T[]; next_cursor: string | null } {
  const window = pageWindow(args, tool, defaultLimit);
  const next_cursor = window.finish(revision, items.length);
  return { next_cursor, page: items.slice(window.start, window.end) };
}

function lineWindow(
  text: string,
  lines: { start?: number; count?: number } | undefined
): { text: string; line_start: number; line_end: number; partial: boolean } {
  if (!lines) {
    return {
      line_end: 1 + countLines(text),
      line_start: 1,
      partial: false,
      text,
    };
  }
  const start = lines.start ?? 1;
  const count = lines.count ?? 200;
  const all = text.split('\n');
  if (start > all.length) fail('InvalidArguments', 'lines.start exceeds selected part');
  const selected = all.slice(start - 1, start - 1 + count).join('\n');
  return {
    line_end: start + Math.max(0, countLines(selected) - (selected.endsWith('\n') ? 1 : 0)),
    line_start: start,
    partial: start - 1 > 0 || start - 1 + count < all.length,
    text: selected,
  };
}

function acceptsSimpleFilters(
  record: {
    record_type: string;
    origin: string;
    visibility: string;
    tool_name?: string;
    call_id?: string;
    timestamp?: number;
  },
  args: SearchArgs
): boolean {
  const filters = args.filters;
  if (!filters) return true;
  if (filters.record_types && !filters.record_types.includes(record.record_type)) return false;
  if (filters.origins && !filters.origins.includes(record.origin)) return false;
  if (
    filters.visibility &&
    !(filters.visibility as readonly string[]).includes(record.visibility)
  ) {
    return false;
  }
  if (filters.tool_names) {
    if (!record.tool_name || !filters.tool_names.includes(record.tool_name)) return false;
  }
  if (filters.call_ids) {
    if (!record.call_id || !filters.call_ids.includes(record.call_id)) return false;
  }
  if (filters.block_ids || filters.range) return false;
  if (filters.time_from !== undefined) {
    if (record.timestamp === undefined || record.timestamp < filters.time_from) return false;
  }
  if (filters.time_to !== undefined) {
    if (record.timestamp === undefined || record.timestamp > filters.time_to) return false;
  }
  return true;
}

interface MemoryRecord {
  ref: string;
  record_type: string;
  origin: Scope;
  text: string;
  preview: string;
}

interface TaskRecord {
  runId: string;
  ref: string;
  record_type: string;
  origin: string;
  visibility: string;
  text: string;
  tool_name?: string;
  call_id?: string;
  timestamp?: number;
}

function addAuthoritativeTaskIds(entries: readonly unknown[], into: Set<string>): void {
  for (const raw of entries) {
    if (!isPlain(raw)) continue;
    if (raw.type === 'message') {
      const message = isPlain(raw.message) ? raw.message : undefined;
      if (!message) continue;
      if (message.role !== 'toolResult') continue;
      const details = isPlain(message.details) ? message.details : undefined;
      if (!details) continue;
      if (typeof details.backgroundTaskId === 'string' && TASK_ID.test(details.backgroundTaskId)) {
        into.add(details.backgroundTaskId);
      }
      if (typeof details.runId === 'string' && TASK_ID.test(details.runId)) {
        into.add(details.runId);
      }
      if (Array.isArray(details.taskIds)) {
        for (const id of details.taskIds) {
          if (typeof id === 'string' && TASK_ID.test(id)) into.add(id);
        }
      }
      if (
        typeof message.toolName === 'string' &&
        /task[-_]?start$/i.test(message.toolName) &&
        typeof details.taskId === 'string' &&
        TASK_ID.test(details.taskId)
      ) {
        into.add(details.taskId);
      }
      continue;
    }
    if (raw.type !== 'custom' && raw.type !== 'custom_message') continue;
    const customType = raw.customType;
    if (typeof customType !== 'string' || !/task[-_]?start$/i.test(customType)) continue;
    const data = isPlain(raw.data) ? raw.data : undefined;
    if (!data) continue;
    for (const key of ['taskId', 'backgroundTaskId', 'runId']) {
      const id = data[key];
      if (typeof id === 'string' && TASK_ID.test(id)) into.add(id);
    }
    const task = isPlain(data.task) ? data.task : undefined;
    if (task && typeof task.taskId === 'string' && TASK_ID.test(task.taskId)) {
      into.add(task.taskId);
    }
  }
}

export class MemoryQueryBridge {
  private readonly registry: MemoryQueryBridgeOptions['registry'];
  private readonly memory: MemoryQueryMemory;
  private readonly sessionRoot: string;
  private readonly signal?: AbortSignal;
  private readonly projectKey: string;
  private readonly conversationId: string;
  private readonly projectId: string;

  constructor(options: MemoryQueryBridgeOptions) {
    if (typeof options.sessionRoot !== 'string' || !options.sessionRoot.trim()) {
      fail('InvalidArguments', 'sessionRoot is required');
    }
    if (typeof options.projectId !== 'string' || !options.projectId.trim()) {
      fail('InvalidArguments', 'projectId is required');
    }
    if (typeof options.conversationId !== 'string' || !options.conversationId.trim()) {
      fail('InvalidArguments', 'conversationId is required');
    }
    if (typeof options.projectKey !== 'string' || !/^[0-9a-f]{64}$/.test(options.projectKey)) {
      fail('InvalidArguments', 'projectKey must be 64 lowercase hex characters');
    }
    const project = options.registry.project(options.projectId);
    if (!project || project.state === 'removed') {
      fail('ScopeDenied', 'project authority is unavailable');
    }
    if (!options.readOnlyProjectSession) {
      const conversation = options.registry.conversation(options.conversationId);
      if (
        !conversation ||
        conversation.projectId !== options.projectId ||
        conversation.superAssistant
      ) {
        fail('ScopeDenied', 'conversation is not bound to this project');
      }
    }
    this.registry = options.registry;
    this.memory = options.memory;
    this.sessionRoot = path.resolve(options.sessionRoot);
    this.signal = options.signal;
    this.projectKey = options.projectKey;
    this.conversationId = options.conversationId;
    this.projectId = options.projectId;
  }

  async query(tool: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      this.signal?.throwIfAborted();
      if (typeof tool !== 'string' || !TOOLS.has(tool)) {
        fail('InvalidArguments', 'unknown query tool');
      }
      if (!isPlain(args)) fail('InvalidArguments', 'query arguments must be an object');
      if (tool === 'search_context') return await this.handleSearch(args);
      if (tool === 'context_outline') return await this.handleOutline(args);
      if (tool === 'read_context') return await this.handleRead(args);
      return await this.handleDelivery(args);
    } catch (error) {
      throw asError(error);
    }
  }

  async resolveSource(ref: string): Promise<QuoteSource | undefined> {
    try {
      if (typeof ref !== 'string' || !ref.length) return undefined;
      const parsed = parseObjectRef(ref);
      if (parsed.kind === 'message') {
        const sessionId = parsed.sessionId ?? this.conversationId;
        const snapshot = await this.loadSnapshotQuiet(sessionId);
        if (!snapshot) return undefined;
        const row = snapshot.messages.find((entry) => entry.ref === parsed.ref);
        if (!row) return undefined;
        return {
          isRealUserInput: row.role === 'user',
          text: messageText(row.message),
        };
      }
      if (parsed.kind === 'memory' || parsed.kind === 'wiki') {
        if (parsed.projectKey !== undefined && parsed.projectKey !== this.projectKey) {
          return undefined;
        }
        const stored = await this.memory.preciseRead(ref);
        return { isRealUserInput: false, text: storedText(stored) };
      }
      if (parsed.kind === 'delivery' || parsed.kind === 'event') {
        if (parsed.projectKey !== undefined && parsed.projectKey !== this.projectKey) {
          return undefined;
        }
        const text =
          parsed.kind === 'delivery'
            ? await this.taskDeliveryText(parsed.runId)
            : await this.taskEventText(parsed.runId, parsed.sequence);
        if (text === undefined) return undefined;
        return { isRealUserInput: false, text };
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private assertProjectArgument(args: { project_id?: string }): void {
    if (args.project_id !== undefined && args.project_id !== this.projectId) {
      fail('ScopeDenied', 'project_id does not match this conversation project');
    }
  }

  private assertRemoteScope(
    scope: string | undefined,
    allowed?: readonly RemoteScope[]
  ): RemoteScope {
    if (!scope || !REMOTE_SCOPES.has(scope as RemoteScope)) {
      fail('InvalidArguments', 'remote query requires memory, project_sessions or tasks scope');
    }
    const resolved = scope as RemoteScope;
    if (allowed && !allowed.includes(resolved)) {
      fail('InvalidArguments', `tool does not support scope ${scope}`);
    }
    return resolved;
  }

  private async handleSearch(rawArgs: Record<string, unknown>): Promise<unknown> {
    const args = normalizeArgs(normalizeSearchArgs, rawArgs);
    this.assertProjectArgument(args);
    const scope = this.assertRemoteScope(args.scope);
    if (scope === 'memory') return this.searchMemory(args);
    if (scope === 'tasks') return this.searchTasks(args);
    return this.searchProjectSessions(args);
  }

  private async handleOutline(rawArgs: Record<string, unknown>): Promise<unknown> {
    const args = normalizeArgs(normalizeOutlineArgs, rawArgs);
    this.assertProjectArgument(args);
    const scope = this.assertRemoteScope(args.scope);
    if (scope === 'memory') return this.outlineMemory(args);
    if (scope === 'tasks') return this.outlineTasks(args);
    return this.outlineProjectSessions(args);
  }

  private async handleRead(rawArgs: Record<string, unknown>): Promise<unknown> {
    const args = normalizeArgs(normalizeReadArgs, rawArgs);
    this.assertProjectArgument(args);
    let scope = args.scope;
    if (!scope && (args.target.kind === 'object' || args.target.kind === 'message')) {
      try {
        const parsed = parseObjectRef(args.target.ref);
        if (parsed.kind === 'memory' || parsed.kind === 'wiki') scope = 'memory';
        else if (parsed.kind === 'delivery' || parsed.kind === 'event') scope = 'tasks';
        else if (parsed.kind === 'message') scope = 'project_sessions';
      } catch {
        fail('InvalidArguments', 'InvalidObjectRef: invalid object reference');
      }
    }
    const resolved = this.assertRemoteScope(scope ?? undefined);
    if (resolved === 'memory') return this.readMemory(args);
    if (resolved === 'tasks') return this.readTask(args);
    return this.readProjectSession(args);
  }

  private async handleDelivery(rawArgs: Record<string, unknown>): Promise<unknown> {
    const rawScope = rawArgs.scope;
    if (rawScope !== undefined && rawScope !== null && rawScope !== 'tasks') {
      fail('InvalidArguments', 'read_delivery only supports tasks scope');
    }
    const { scope: _scope, ...rest } = rawArgs;
    const args = normalizeArgs(normalizeDeliveryArgs, rest);
    this.assertProjectArgument(args);
    if (!TASK_ID.test(args.task_id)) fail('InvalidArguments', 'invalid task_id');
    return this.readDeliveryTask(args);
  }

  private async listMemoryEntries(): Promise<StoredEntry[]> {
    const [globalEntries, projectEntries] = await Promise.all([
      this.memory.list('global'),
      this.memory.list('project', this.projectKey),
    ]);
    const out: StoredEntry[] = [];
    const seen = new Set<string>();
    for (const [scope, entries] of [
      ['global', globalEntries],
      ['project', projectEntries],
    ] as const) {
      for (const stored of entries) {
        let parsed: ReturnType<typeof parseObjectRef>;
        try {
          parsed = parseObjectRef(stored.ref);
        } catch {
          continue;
        }
        if (parsed.kind !== 'memory') continue;
        if (scope === 'global' && parsed.projectKey !== undefined) continue;
        if (scope === 'project' && parsed.projectKey !== this.projectKey) continue;
        if (seen.has(stored.ref)) continue;
        seen.add(stored.ref);
        out.push(stored);
      }
    }
    return out;
  }

  private async listMemoryWikiPages(): Promise<
    Array<{
      scope: Scope;
      ref: string;
      header: StoredPage['header'];
      text: string;
      preview: string;
      page: StoredPage;
    }>
  > {
    let resident: MemoryResident;
    try {
      resident = await this.memory.scanResident(this.projectKey);
    } catch {
      return [];
    }
    const out: Array<{
      scope: Scope;
      ref: string;
      header: StoredPage['header'];
      text: string;
      preview: string;
      page: StoredPage;
    }> = [];
    const seen = new Set<string>();
    for (const wiki of resident.wikis ?? []) {
      if (wiki.scope === 'project' && wiki.projectKey && wiki.projectKey !== this.projectKey)
        continue;
      for (const page of wiki.pages ?? []) {
        let ref = typeof page.ref === 'string' ? page.ref : '';
        if (!ref) {
          ref =
            wiki.scope === 'global'
              ? `global:wiki/${page.slug}`
              : `project:${wiki.projectKey ?? this.projectKey}:wiki/${page.slug}`;
        }
        let parsed: ReturnType<typeof parseObjectRef>;
        try {
          parsed = parseObjectRef(ref);
        } catch {
          continue;
        }
        if (parsed.kind !== 'wiki') continue;
        if (parsed.projectKey !== undefined && parsed.projectKey !== this.projectKey) continue;
        if (seen.has(ref)) continue;
        seen.add(ref);
        const text = [page.header.title, page.header.summary, page.body]
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
          .join('\n');
        out.push({
          header: page.header,
          page,
          preview: text.replace(/\s+/g, ' ').trim().slice(0, 120),
          ref,
          scope: wiki.scope,
          text,
        });
      }
    }
    return out;
  }

  private async memoryRecords(): Promise<MemoryRecord[]> {
    const [entries, pages] = await Promise.all([
      this.listMemoryEntries(),
      this.listMemoryWikiPages(),
    ]);
    const out: MemoryRecord[] = [];
    for (const stored of entries) {
      const entry = stored.entry;
      const text = [
        entry.title,
        entry.body,
        entry.quote,
        entry.quote_ref,
        entry.why_long_term,
        entry.reason,
        entry.applies,
        ...(entry.sources ?? []),
        ...(entry.backends ?? []),
        ...(entry.evidence ?? []),
      ]
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
        .join('\n');
      out.push({
        origin: entry.scope,
        preview: [entry.title, entry.body]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120),
        record_type: entry.kind,
        ref: stored.ref,
        text,
      });
    }
    for (const page of pages) {
      out.push({
        origin: page.scope,
        preview: page.preview,
        record_type: 'wiki',
        ref: page.ref,
        text: page.text,
      });
    }
    return out;
  }

  private async searchMemory(args: SearchArgs): Promise<unknown> {
    const filters = args.filters;
    if (filters) {
      const unsupported = (
        ['range', 'block_ids', 'tool_names', 'call_ids', 'time_from', 'time_to'] as const
      ).filter((key) => filters[key] !== undefined);
      if (unsupported.length) {
        fail(
          'InvalidArguments',
          `Filters ${unsupported.join(', ')} do not apply to scope="memory". Omit them, e.g. {"scope":"memory","terms":["example"]}.`
        );
      }
    }
    const records = (await this.memoryRecords()).filter((record) =>
      acceptsSimpleFilters(
        {
          origin: record.origin,
          record_type: record.record_type,
          visibility: 'visible',
        },
        args
      )
    );
    const revision = digest(records.map((record) => [record.ref, record.text]));
    const items: Array<{
      identity: {
        ref: string;
        record_type: string;
        origin: string;
        visibility: 'visible';
      };
      matched_terms: number;
      match_count: number;
      snippets: SearchSnippet[];
    }> = [];
    const patterns = createSearchMatchers(args);
    for (const record of records) {
      const match = matchSearchText(record.text, args, patterns);
      if (!match) continue;
      items.push({
        identity: {
          origin: record.origin,
          record_type: record.record_type,
          ref: record.ref,
          visibility: 'visible',
        },
        matched_terms: match.matched_terms,
        match_count: match.match_count,
        snippets: match.snippets,
      });
    }
    const { page, next_cursor } = paginate(items, args, 'search_context', revision, 20);
    return { items: page, next_cursor, snapshot_revision: revision, total: items.length };
  }

  private async outlineMemory(args: OutlineArgs): Promise<unknown> {
    const records = await this.memoryRecords();
    const items = records.map((record) => ({
      origin: record.origin,
      preview: record.preview,
      record_type: record.record_type,
      ref: record.ref,
      visibility: 'visible' as const,
    }));
    const revision = digest(records.map((record) => [record.ref, record.text]));
    const { page, next_cursor } = paginate(items, args, 'context_outline', revision, 50);
    return { items: page, next_cursor, snapshot_revision: revision, total: items.length };
  }

  private async readMemory(args: ReadArgs): Promise<unknown> {
    if (args.target.kind !== 'object') {
      fail('InvalidArguments', 'memory read_context requires an object reference');
    }
    let parsed: ReturnType<typeof parseObjectRef>;
    try {
      parsed = parseObjectRef(args.target.ref);
    } catch {
      fail('InvalidArguments', 'InvalidObjectRef: invalid memory reference');
    }
    if (parsed.kind !== 'memory' && parsed.kind !== 'wiki') {
      fail('InvalidArguments', 'memory read_context requires a memory or wiki reference');
    }
    if (parsed.projectKey !== undefined && parsed.projectKey !== this.projectKey) {
      fail('ScopeDenied', 'memory reference belongs to another project');
    }
    if (args.part !== undefined && args.part !== 0) {
      fail('InvalidArguments', 'part index out of bounds');
    }
    const stored = await this.memory.preciseRead(args.target.ref);
    const text = storedText(stored);
    const windowed = lineWindow(text, args.lines);
    const isEntry = isPlain(stored) && 'entry' in stored;
    const record = stored as StoredEntry | StoredPage;
    return {
      next_cursor: null,
      parts: [
        {
          line_end: windowed.line_end,
          line_start: windowed.line_start,
          partial_line: windowed.partial,
          part: 0,
          record_type: isEntry ? (stored as StoredEntry).entry.kind : 'wiki_page',
          ref: record.ref || args.target.ref,
          text: windowed.text,
        },
      ],
      snapshot_revision: record.content_hash,
    };
  }

  private sameProjectConversations() {
    const projection = this.registry.projection();
    return projection.conversations
      .filter(
        (conversation) => conversation.projectId === this.projectId && !conversation.superAssistant
      )
      .sort((left, right) => left.conversationId.localeCompare(right.conversationId));
  }

  private resolveSessionFile(sessionId: string): string {
    if (
      typeof sessionId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(sessionId) ||
      sessionId.includes('..')
    ) {
      fail('InvalidArguments', 'invalid session id');
    }
    // Recheck the current record without copying the entire registry for each file.
    const known = this.registry.conversation(sessionId);
    if (known) {
      if (known.projectId !== this.projectId || known.superAssistant) {
        fail('ScopeDenied', 'session belongs to another project');
      }
      if (typeof known.sessionFile !== 'string' || !known.sessionFile) {
        fail('UnknownRef', 'session has no file');
      }
      return known.sessionFile;
    }
    fail('UnknownRef', 'session is not registered for this project');
  }

  private async secureReadFile(
    rootAbs: string,
    inputFile: string,
    maxBytes: number,
    extension: string,
    notFoundCode: 'UnknownRef' | 'Unavailable',
    label: string
  ): Promise<string> {
    const root = path.resolve(rootAbs);
    const candidate = path.isAbsolute(inputFile)
      ? path.resolve(inputFile)
      : path.resolve(root, inputFile);
    if (!within(root, candidate) || path.extname(candidate).toLowerCase() !== extension) {
      fail('ScopeDenied', `${label} is outside its root`);
    }
    let realRoot: string;
    try {
      realRoot = await realpath(root);
      if (!(await stat(realRoot)).isDirectory())
        fail('Unavailable', `${label} root is not a directory`);
    } catch (error) {
      if (error instanceof MemoryError) throw error;
      fail('Unavailable', `${label} root is unavailable`);
    }
    let pathBefore: Awaited<ReturnType<typeof lstat>>;
    try {
      pathBefore = await lstat(candidate);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') fail(notFoundCode, `${label} not found`);
      fail('Unavailable', `${label} is unavailable`);
    }
    if (pathBefore.isSymbolicLink()) fail('ScopeDenied', `${label} is a symbolic link`);
    if (!pathBefore.isFile()) fail('InvalidFile', `${label} is not a regular file`);
    if (pathBefore.size > maxBytes) fail('Unavailable', `${label} is too large`);
    let actual: string;
    try {
      actual = await realpath(candidate);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') fail(notFoundCode, `${label} not found`);
      fail('Unavailable', `${label} is unavailable`);
    }
    if (!within(realRoot, actual) || path.extname(actual).toLowerCase() !== extension) {
      fail('ScopeDenied', `${label} resolves outside its root`);
    }
    let before: Awaited<ReturnType<typeof lstat>>;
    try {
      before = await lstat(actual);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') fail(notFoundCode, `${label} not found`);
      fail('Unavailable', `${label} is unavailable`);
    }
    if (before.isSymbolicLink()) fail('ScopeDenied', `${label} is a symbolic link`);
    if (!before.isFile()) fail('InvalidFile', `${label} is not a regular file`);
    if (before.size > maxBytes) fail('Unavailable', `${label} is too large`);
    if (
      before.dev !== pathBefore.dev ||
      before.ino !== pathBefore.ino ||
      before.size !== pathBefore.size ||
      before.mtimeMs !== pathBefore.mtimeMs ||
      before.ctimeMs !== pathBefore.ctimeMs
    ) {
      fail('InvalidFile', `${label} changed before read`);
    }
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ELOOP') fail('ScopeDenied', `${label} is a symbolic link`);
      if (code === 'ENOENT' || code === 'ENOTDIR') fail(notFoundCode, `${label} not found`);
      fail('Unavailable', `${label} is unreadable`);
    }
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== before.dev ||
        opened.ino !== before.ino ||
        opened.size !== before.size ||
        opened.mtimeMs !== before.mtimeMs ||
        opened.ctimeMs !== before.ctimeMs
      ) {
        fail('InvalidFile', `${label} changed before read`);
      }
      if (opened.size > maxBytes) fail('Unavailable', `${label} is too large`);
      let bytes: Buffer;
      try {
        bytes = await handle.readFile();
      } catch {
        fail('Unavailable', `${label} is unreadable`);
      }
      let afterOpen: Awaited<ReturnType<typeof handle.stat>>;
      try {
        afterOpen = await handle.stat();
      } catch {
        fail('Unavailable', `${label} is unreadable`);
      }
      if (
        afterOpen.dev !== opened.dev ||
        afterOpen.ino !== opened.ino ||
        afterOpen.size !== opened.size ||
        afterOpen.mtimeMs !== opened.mtimeMs ||
        bytes.length !== opened.size
      ) {
        fail('InvalidFile', `${label} changed during read`);
      }
      let pathAfter: Awaited<ReturnType<typeof lstat>>;
      try {
        pathAfter = await lstat(candidate);
      } catch {
        fail('InvalidFile', `${label} changed during read`);
      }
      if (
        pathAfter.isSymbolicLink() ||
        pathAfter.dev !== pathBefore.dev ||
        pathAfter.ino !== pathBefore.ino ||
        pathAfter.size !== pathBefore.size ||
        pathAfter.mtimeMs !== pathBefore.mtimeMs ||
        pathAfter.ctimeMs !== pathBefore.ctimeMs
      ) {
        fail('InvalidFile', `${label} changed during read`);
      }
      let actualAfter: Awaited<ReturnType<typeof lstat>>;
      try {
        actualAfter = await lstat(actual);
      } catch {
        fail('InvalidFile', `${label} changed during read`);
      }
      if (
        actualAfter.isSymbolicLink() ||
        actualAfter.dev !== before.dev ||
        actualAfter.ino !== before.ino ||
        actualAfter.size !== before.size ||
        actualAfter.mtimeMs !== before.mtimeMs ||
        actualAfter.ctimeMs !== before.ctimeMs
      ) {
        fail('InvalidFile', `${label} changed during read`);
      }
      let resolvedAfter: string;
      try {
        resolvedAfter = await realpath(actual);
      } catch {
        fail('InvalidFile', `${label} changed during read`);
      }
      if (resolvedAfter !== actual || !within(realRoot, resolvedAfter)) {
        fail('InvalidFile', `${label} changed during read`);
      }
      try {
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        fail('InvalidFile', `${label} is not valid UTF-8`);
      }
    } finally {
      await handle.close().catch(() => {});
    }
  }

  private async loadSessionEntries(sessionId: string): Promise<SessionEntry[]> {
    const file = this.resolveSessionFile(sessionId);
    const raw = await this.secureReadFile(
      this.sessionRoot,
      file,
      MAX_SESSION_BYTES,
      '.jsonl',
      'UnknownRef',
      'session file'
    );
    const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (!lines.length) fail('InvalidFile', 'session file is empty');
    let parsed: unknown[];
    try {
      parsed = lines.map((line) => JSON.parse(line));
    } catch {
      fail('InvalidFile', 'session file contains invalid JSON');
    }
    const header = parsed[0];
    if (!isPlain(header)) fail('InvalidFile', 'invalid session header');
    const branch = parsePiHistoryBranch(header, parsed.slice(1));
    if (!branch) fail('InvalidFile', 'invalid session journal');
    return branch as SessionEntry[];
  }

  private async loadSnapshot(sessionId: string): Promise<SessionContextSnapshot> {
    const entries = await this.loadSessionEntries(sessionId);
    try {
      return readContextSnapshot(entries);
    } catch {
      fail('InvalidFile', 'session journal could not be read');
    }
  }

  private async loadSnapshotQuiet(sessionId: string): Promise<SessionContextSnapshot | undefined> {
    try {
      return await this.loadSnapshot(sessionId);
    } catch {
      return undefined;
    }
  }

  private async readJournalForScan(sessionId: string): Promise<ScannedJournal | undefined> {
    const entries = await this.loadSessionEntries(sessionId).catch(() => undefined);
    if (!entries) return;
    // Task-start custom entries aren't part of the message snapshot. Only the validated branch
    // may authorize log reads, even when the snapshot projection cannot be built.
    const taskIds = new Set<string>();
    addAuthoritativeTaskIds(entries, taskIds);
    try {
      return { snapshot: readContextSnapshot(entries), taskIds };
    } catch {
      return { taskIds };
    }
  }

  private async scanSnapshot(sessionId: string): Promise<ScannedJournal | undefined> {
    for (;;) {
      this.signal?.throwIfAborted();
      // Revalidate membership and path on every turn, including after waiting for another read.
      let file: string;
      try {
        file = this.resolveSessionFile(sessionId);
      } catch {
        return undefined;
      }
      const key = JSON.stringify([this.sessionRoot, this.projectId, sessionId, file]);
      const active = projectReads.get(this.registry);
      if (!active) {
        const pending = this.readJournalForScan(sessionId).finally(() => {
          projectReads.delete(this.registry);
        });
        projectReads.set(this.registry, { key, pending });
        return pending;
      }
      if (active.key === key) return active.pending;
      await active.pending;
    }
  }

  /** A result ends the scan, including for current-session-first delivery. */
  private async scanProjectSnapshots<T>(
    visit: (sessionId: string, snapshot: SessionContextSnapshot) => T | undefined,
    options: { currentFirst?: boolean; proven?: Set<string> } = {}
  ): Promise<T | undefined> {
    const conversations = this.sameProjectConversations();
    if (options.currentFirst) {
      const index = conversations.findIndex((item) => item.conversationId === this.conversationId);
      if (index > 0) conversations.unshift(...conversations.splice(index, 1));
    }
    for (const { conversationId, sessionFile } of conversations) {
      if (!sessionFile) continue;
      const journal = await this.scanSnapshot(conversationId);
      // A shared read may still be needed by other queries. Stop only this visitor.
      this.signal?.throwIfAborted();
      if (!journal) continue;
      if (options.proven) for (const id of journal.taskIds) options.proven.add(id);
      if (!journal.snapshot) continue;
      const result = visit(conversationId, journal.snapshot);
      if (result !== undefined) return result;
    }
  }

  private qualifyMessageRef(sessionId: string, ref: string): string {
    return isMessageRef(ref) ? `s${sessionId}/${ref}` : ref;
  }

  private async projectPage<T>(
    tool: 'search_context' | 'context_outline',
    args: SearchArgs | OutlineArgs,
    select: (snapshot: SessionContextSnapshot) => T[],
    qualify: (sessionId: string, item: T) => T
  ) {
    const window = pageWindow(args, tool, tool === 'search_context' ? 20 : 50);
    const revisions: Array<[string, string]> = [];
    const items: T[] = [];
    let total = 0;
    await this.scanProjectSnapshots((sessionId, snapshot) => {
      revisions.push([sessionId, snapshot.revision]);
      const rows = select(snapshot);
      const start = Math.max(0, window.start - total);
      const end = Math.min(rows.length, window.end - total);
      for (let i = start; i < end; i++) {
        // V8 slices used by snippets/previews can otherwise pin a multi-MiB source string.
        items.push(structuredClone(qualify(sessionId, rows[i])));
      }
      total += rows.length;
    });
    const revision = digest(revisions);
    const next_cursor = window.finish(revision, total);
    return { items, next_cursor, snapshot_revision: revision, total };
  }

  private searchProjectSessions(args: SearchArgs): Promise<unknown> {
    const { scope: _scope, project_id: _projectId, cursor: _cursor, limit: _limit, ...base } = args;
    const search = prepareContextSearch(base);
    return this.projectPage(
      'search_context',
      args,
      (snapshot) => search(snapshot, 'aggregate').items,
      (sessionId, item) => ({
        ...item,
        identity: { ...item.identity, ref: this.qualifyMessageRef(sessionId, item.identity.ref) },
      })
    );
  }

  private outlineProjectSessions(args: OutlineArgs): Promise<unknown> {
    const { scope: _scope, project_id: _projectId, cursor: _cursor, limit: _limit, ...base } = args;
    return this.projectPage(
      'context_outline',
      args,
      (snapshot) => {
        try {
          return outlineContext(snapshot, base, 'aggregate').items;
        } catch (error) {
          if (error instanceof Error && error.message.startsWith('UnknownRef')) return [];
          throw error;
        }
      },
      (sessionId, item) => ({ ...item, ref: this.qualifyMessageRef(sessionId, item.ref) })
    );
  }

  private parseSessionMessage(
    value: string,
    fallbackSessionId: string
  ): { sessionId: string; ref: string } {
    let parsed: ReturnType<typeof parseObjectRef>;
    try {
      parsed = parseObjectRef(value);
    } catch {
      fail('InvalidArguments', 'InvalidObjectRef: invalid message reference');
    }
    if (parsed.kind !== 'message') {
      fail('InvalidArguments', 'project_sessions read requires a message reference');
    }
    return { ref: parsed.ref, sessionId: parsed.sessionId ?? fallbackSessionId };
  }

  private async readProjectSession(args: ReadArgs): Promise<unknown> {
    let sessionId = this.conversationId;
    let target: ReadArgs['target'];
    if (args.target.kind === 'message') {
      const parsed = this.parseSessionMessage(args.target.ref, this.conversationId);
      sessionId = parsed.sessionId;
      target = { kind: 'message', ref: parsed.ref };
    } else if (args.target.kind === 'object') {
      let parsed: ReturnType<typeof parseObjectRef>;
      try {
        parsed = parseObjectRef(args.target.ref);
      } catch {
        fail('InvalidArguments', 'InvalidObjectRef: invalid object reference');
      }
      if (parsed.kind === 'memory' || parsed.kind === 'wiki') {
        fail('InvalidArguments', 'memory reference requires memory scope');
      }
      if (parsed.kind !== 'message') {
        fail('InvalidArguments', 'project_sessions read requires a message reference');
      }
      sessionId = parsed.sessionId ?? this.conversationId;
      target = { kind: 'message', ref: parsed.ref };
    } else if (args.target.kind === 'range') {
      const start = this.parseSessionMessage(args.target.start_ref, this.conversationId);
      const end = this.parseSessionMessage(args.target.end_ref, this.conversationId);
      if (start.sessionId !== end.sessionId) {
        fail('InvalidArguments', 'range must stay within one session');
      }
      sessionId = start.sessionId;
      target = { kind: 'range', start_ref: start.ref, end_ref: end.ref };
    } else {
      target = args.target;
    }
    const snapshot = await this.loadSnapshot(sessionId);
    const converted: ReadArgs = {
      target,
      ...(args.view ? { view: args.view } : {}),
      ...(args.part !== undefined ? { part: args.part } : {}),
      ...(args.pointer !== undefined ? { pointer: args.pointer } : {}),
      ...(args.lines ? { lines: args.lines } : {}),
      ...(args.cursor ? { cursor: args.cursor } : {}),
    };
    const result = readContext(snapshot, converted);
    return {
      ...result,
      parts: result.parts.map((part) => ({
        ...part,
        ref: this.qualifyMessageRef(sessionId, part.ref),
      })),
    };
  }

  private taskLogRoots(): string[] {
    const parent = path.dirname(this.sessionRoot);
    return [
      path.join(parent, 'pi-agent', 'task-logs'),
      path.join(parent, 'task-logs'),
      path.join(this.sessionRoot, 'task-logs'),
    ];
  }

  private async readTaskLog(
    taskId: string,
    proven: ReadonlySet<string>
  ): Promise<{ file: string; text: string } | undefined> {
    if (!TASK_ID.test(taskId)) fail('InvalidArguments', 'invalid task_id');
    if (!proven.has(taskId)) return undefined;
    for (const root of this.taskLogRoots()) {
      this.signal?.throwIfAborted();
      const rootAbs = path.resolve(root);
      try {
        const info = await lstat(rootAbs);
        if (info.isSymbolicLink() || !info.isDirectory()) continue;
      } catch {
        continue;
      }
      const candidate = path.join(rootAbs, `${taskId}.log`);
      this.signal?.throwIfAborted();
      try {
        const text = await this.secureReadFile(
          rootAbs,
          candidate,
          MAX_TASK_LOG_BYTES,
          '.log',
          'UnknownRef',
          'task log'
        );
        this.signal?.throwIfAborted();
        return { file: candidate, text };
      } catch (error) {
        if (error instanceof MemoryError && error.code === 'UnknownRef') continue;
        throw error;
      }
    }
    return undefined;
  }

  private async readSessionTaskDelivery(
    taskId: string,
    args: { field?: DeliveryArgs['field']; cursor?: string },
    proven: Set<string>
  ): Promise<(DeliveryResult & { source_ref?: string }) | undefined> {
    return this.scanProjectSnapshots(
      (sessionId, snapshot) => {
        if (!snapshot.messages.some((entry) => entry.taskIds?.includes(taskId))) return;
        const result = readDelivery(snapshot, {
          task_id: taskId,
          ...(args.field ? { field: args.field } : {}),
          ...(args.cursor ? { cursor: args.cursor } : {}),
        });
        return {
          ...result,
          ref: `t${taskId}/delivery`,
          source_ref: `s${sessionId}/${result.ref}`,
        };
      },
      { currentFirst: true, proven }
    );
  }

  private async readDeliveryTask(
    args: DeliveryArgs
  ): Promise<DeliveryResult & { source_ref?: string }> {
    const proven = new Set<string>();
    const fromSession = await this.readSessionTaskDelivery(args.task_id, args, proven);
    if (fromSession) return fromSession;
    const log = await this.readTaskLog(args.task_id, proven);
    if (!log) fail('UnknownRef', 'task delivery not found');
    if (args.cursor) fail('InvalidArguments', 'CursorExpired: task log has no cursor');
    const field = args.field ?? 'summary';
    const bytes = new TextEncoder().encode(log.text).length;
    return {
      content_ref: createHash('sha256').update(log.text, 'utf8').digest('hex'),
      field,
      next_cursor: null,
      record_type: 'tool_result',
      ref: `t${args.task_id}/delivery`,
      snapshot_revision: digest({ taskId: args.task_id, text: log.text }),
      task_id: args.task_id,
      text: log.text,
      total_bytes: bytes,
      total_chars: [...log.text].length,
    };
  }

  private taskDeliveryTextFromMessage(message: unknown): string {
    const parts = [messageText(message), ...detailStrings(message)].filter(
      (value) => value.length > 0
    );
    return [...new Set(parts)].join('\n');
  }

  private async taskPage<T>(
    tool: 'search_context' | 'context_outline',
    args: SearchArgs | OutlineArgs,
    project: (record: TaskRecord) => T | undefined
  ) {
    const proven = new Set<string>();
    const seen = new Set<string>();
    // Task order is by run ID, not session. Keep only detached previews/hits and content hashes
    // until the order is known. Even a non-match can invalidate a later page.
    const rows: Array<{ id: string; hash: string; item?: T }> = [];
    const collect = (record: TaskRecord) => {
      seen.add(record.runId);
      if ('filters' in args && !acceptsSimpleFilters(record, args)) return;
      const hash = createHash('sha256').update(record.text).digest('hex');
      rows.push({ id: record.runId, hash, item: structuredClone(project(record)) });
    };
    await this.scanProjectSnapshots(
      (_sessionId, snapshot) => {
        for (const entry of snapshot.messages) {
          for (const runId of entry.taskIds ?? []) {
            if (!runId || seen.has(runId)) continue;
            const raw = isPlain(entry.message) ? entry.message : undefined;
            collect({
              call_id:
                entry.resultId ??
                (typeof raw?.toolCallId === 'string' ? raw.toolCallId : undefined),
              origin: 'task',
              record_type: 'tool_result',
              ref: `t${runId}/delivery`,
              runId,
              text: this.taskDeliveryTextFromMessage(entry.message),
              timestamp: entry.timestamp,
              tool_name: typeof raw?.toolName === 'string' ? raw.toolName : undefined,
              visibility: 'visible',
            });
          }
        }
      },
      { proven }
    );
    for (const runId of proven) {
      this.signal?.throwIfAborted();
      if (seen.has(runId)) continue;
      const log = await this.readTaskLog(runId, proven).catch((error: unknown) => {
        // Isolate corrupt or oversized sibling logs in listings. Never suppress a scope failure.
        if (
          error instanceof MemoryError &&
          (error.code === 'InvalidFile' || error.code === 'Unavailable')
        )
          return undefined;
        throw error;
      });
      if (!log) continue;
      collect({
        origin: 'task',
        record_type: 'task_delivery',
        ref: `t${runId}/delivery`,
        runId,
        text: log.text,
        visibility: 'visible',
      });
    }
    rows.sort((left, right) => left.id.localeCompare(right.id));
    const revision = digest(rows.map(({ id, hash }) => [id, hash]));
    const items = rows.flatMap(({ item }) => (item === undefined ? [] : [item]));
    const { page, next_cursor } = paginate(
      items,
      args,
      tool,
      revision,
      tool === 'search_context' ? 20 : 50
    );
    return { items: page, next_cursor, snapshot_revision: revision, total: items.length };
  }

  private searchTasks(args: SearchArgs): Promise<unknown> {
    const patterns = createSearchMatchers(args);
    return this.taskPage('search_context', args, ({ runId, text, ...identity }) => {
      const match = matchSearchText(`${runId}\n${text}`, args, patterns);
      if (match) return { identity, ...match };
    });
  }

  private outlineTasks(args: OutlineArgs): Promise<unknown> {
    return this.taskPage('context_outline', args, ({ runId: _runId, text, ...identity }) => ({
      ...identity,
      preview: text.replace(/\s+/g, ' ').trim().slice(0, 120),
      ...(args.group_by === 'user_turn' ? { user_turn_id: null } : {}),
    }));
  }

  private async taskDeliveryText(runId: string): Promise<string | undefined> {
    const proven = new Set<string>();
    try {
      const sessionResult = await this.readSessionTaskDelivery(
        runId,
        { field: 'delivery' },
        proven
      );
      if (sessionResult) return sessionResult.text;
    } catch {
      // Fall through to the background task log.
    }
    const log = await this.readTaskLog(runId, proven).catch(() => undefined);
    return log?.text;
  }

  private async taskEventText(runId: string, sequence: number): Promise<string | undefined> {
    const proven = new Set<string>();
    let index = 0;
    const fallback = await this.scanProjectSnapshots(
      (_sessionId, snapshot) => {
        for (const entry of snapshot.messages) {
          if (!entry.taskIds?.includes(runId)) continue;
          index += 1;
          if (index === sequence) return this.taskDeliveryTextFromMessage(entry.message);
        }
      },
      { proven }
    );
    const log = await this.readTaskLog(runId, proven).catch(() => undefined);
    return log ? log.text.split(/\r?\n/)[sequence - 1] : fallback;
  }

  private async readTask(args: ReadArgs): Promise<unknown> {
    if (args.target.kind !== 'object') {
      fail('InvalidArguments', 'tasks read_context requires an object reference');
    }
    let parsed: ReturnType<typeof parseObjectRef>;
    try {
      parsed = parseObjectRef(args.target.ref);
    } catch {
      fail('InvalidArguments', 'InvalidObjectRef: invalid task reference');
    }
    if (parsed.kind !== 'delivery' && parsed.kind !== 'event') {
      fail('InvalidArguments', 'tasks read_context requires a delivery or event reference');
    }
    if (parsed.projectKey !== undefined && parsed.projectKey !== this.projectKey) {
      fail('ScopeDenied', 'task reference belongs to another project');
    }
    if (args.part !== undefined && args.part !== 0) {
      fail('InvalidArguments', 'part index out of bounds');
    }
    let text: string | undefined;
    let ref = '';
    let recordType = '';
    let revision = '';
    if (parsed.kind === 'delivery') {
      const result = await this.readDeliveryTask({
        task_id: parsed.runId,
        field: 'delivery',
      });
      text = result.text;
      ref = `t${parsed.runId}/delivery`;
      recordType = 'tool_result';
      revision = result.snapshot_revision;
    } else {
      text = await this.taskEventText(parsed.runId, parsed.sequence);
      if (text === undefined) fail('UnknownRef', 'task event not found');
      ref = `t${parsed.runId}/events#${parsed.sequence}`;
      recordType = 'event';
      revision = digest({ event: ref, text });
    }
    if (text === undefined) fail('UnknownRef', 'task delivery not found');
    const windowed = lineWindow(text, args.lines);
    return {
      next_cursor: null,
      parts: [
        {
          line_end: windowed.line_end,
          line_start: windowed.line_start,
          partial_line: windowed.partial,
          part: 0,
          record_type: recordType,
          ref,
          text: windowed.text,
        },
      ],
      snapshot_revision: revision,
    };
  }
}

function storedText(stored: StoredEntry | StoredPage): string {
  if ('entry' in stored) {
    if (typeof stored.raw === 'string' && stored.raw.length) return stored.raw;
    return [stored.entry.title, stored.entry.body].filter(Boolean).join('\n');
  }
  if (typeof stored.raw === 'string' && stored.raw.length) return stored.raw;
  return stored.body;
}
