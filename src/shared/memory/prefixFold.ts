import { parseObjectRef } from '../contextEngine/refs';
import { containsSecret } from './secretScan';
import type { MemoryReceipt, MemoryResident, ResidentWiki, StoredEntry } from './types';
import { isMemoryReceipt } from './validate';
import { validWikiSlug } from './wikiHash';

export interface MemoryRuleBasis {
  ref: string;
  scope: string;
  kind: 'user_rule' | 'lesson';
  text: string;
  content_hash: string;
  applies?: string;
}

export interface WikiPageDigest {
  slug: string;
  content_hash: string;
}

export interface MemoryBasisWiki {
  content_version: string | null;
  pages?: WikiPageDigest[];
}

export interface MemoryBasis {
  rules: MemoryRuleBasis[];
  wikis: Record<string, MemoryBasisWiki>;
  sections: [string, string][];
}

export type MemoryPrefix =
  | { state: 'unfrozen' }
  | { state: 'frozen_empty'; basis: MemoryBasis; since: number }
  | { state: 'frozen'; text: string; basis: MemoryBasis; since: number };

export interface PageChanges {
  added: string[];
  updated: string[];
  removed: string[];
  more: number;
}

export interface RuleMemoryChange {
  kind: 'rule';
  ref: string;
  action: 'added' | 'updated' | 'removed';
  content_hash?: string;
  text?: string;
  applies?: string;
}

export interface WikiMemoryChange {
  kind: 'wiki';
  ref: string;
  action: 'added' | 'updated' | 'removed';
  content_hash?: string;
  text?: string;
  version?: number;
  pages?: PageChanges;
  error?: string;
}

export type MemoryChange = RuleMemoryChange | WikiMemoryChange;

export const MEMORY_CHANGE_METADATA_VERSION = 1;
export const PAGE_SLUG_CAP = 8;
export const SUMMARY_CHAR_CAP = 120;
export const ERROR_CHAR_CAP = 80;
export const WIKI_LINE_CHAR_CAP = 400;
export const SECRET_MASKED_SUMMARY = '[summary hidden: it may contain a secret]';
export const SECRET_MASKED_ERROR = '[error detail hidden: it may contain a secret]';
export const GLOBAL_REDACTED = '[global rule; content not returned under project authorization]';
export const UNRECOGNIZED_NOTICE =
  '[unrecognized memory-change notice; content not included in this projection]';

const RULE_CHANGE_KEYS = ['kind', 'ref', 'action', 'content_hash', 'text', 'applies'] as const;
const WIKI_CHANGE_KEYS = [
  'kind',
  'ref',
  'action',
  'content_hash',
  'text',
  'version',
  'pages',
  'error',
] as const;
const PAGE_CHANGE_KEYS = ['added', 'updated', 'removed', 'more'] as const;
const RULE_BASIS_KEYS = ['ref', 'scope', 'kind', 'text', 'content_hash', 'applies'] as const;
const BASIS_KEYS = ['rules', 'wikis', 'sections'] as const;
const WIKI_BASIS_KEYS = ['content_version', 'pages'] as const;
const PAGE_DIGEST_KEYS = ['slug', 'content_hash'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(record).every((key) => keys.includes(key));
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key))
  );
}

function isHashToken(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

function isScopeName(value: unknown): value is string {
  return typeof value === 'string' && (value === 'global' || /^project:[\w-]{1,128}$/.test(value));
}

function memoryRefInfo(
  ref: string
): { scope: string; id: string; kind: 'user_rule' | 'lesson' } | null {
  try {
    const parsed = parseObjectRef(ref);
    if (parsed.kind !== 'memory') return null;
    const prefix = parsed.id[0];
    const kind = prefix === 'u' ? 'user_rule' : prefix === 'e' ? 'lesson' : null;
    if (!kind) return null;
    return {
      scope: parsed.projectKey === undefined ? 'global' : `project:${parsed.projectKey}`,
      id: parsed.id,
      kind,
    };
  } catch {
    return null;
  }
}

function contentVersionOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function wikiScopeName(wiki: ResidentWiki): string {
  return wiki.scope === 'global' ? 'global' : `project:${wiki.projectKey ?? ''}`;
}

function ruleFromStored(stored: StoredEntry): MemoryRuleBasis | null {
  const entry = stored?.entry;
  if (!entry) return null;
  if (entry.status !== 'active') return null;
  if (entry.audience !== 'main' && entry.audience !== 'both') return null;
  if (entry.kind !== 'user_rule' && entry.kind !== 'lesson') return null;
  const info = memoryRefInfo(stored.ref);
  if (!info || info.kind !== entry.kind) return null;
  const text = entry.kind === 'user_rule' && entry.quote?.length ? entry.quote : entry.body;
  const applies =
    entry.kind === 'lesson'
      ? (entry.applies ?? '')
      : entry.applies !== undefined && entry.applies.trim().length > 0
        ? entry.applies
        : undefined;
  return {
    ref: stored.ref,
    scope: info.scope,
    kind: entry.kind,
    text,
    content_hash: stored.content_hash,
    ...(applies === undefined ? {} : { applies }),
  };
}

function snapshotRuleObject(rule: MemoryRuleBasis): Record<string, unknown> {
  return {
    ref: rule.ref,
    scope: rule.scope,
    text: rule.text,
    ...(rule.applies === undefined ? {} : { applies: rule.applies }),
  };
}

function renderSections(
  rules: readonly MemoryRuleBasis[],
  wikis: readonly ResidentWiki[]
): [string, string][] {
  const sections: [string, string][] = [];
  for (const [kind, name] of [
    ['user_rule', 'user_rules'],
    ['lesson', 'accepted_lessons'],
  ] as const) {
    const filtered = rules.filter((rule) => rule.kind === kind);
    if (filtered.length === 0) continue;
    sections.push([name, `[${name}]\n${JSON.stringify(filtered.map(snapshotRuleObject))}\n`]);
  }
  for (const [scope, name] of [
    ['global', 'global_wiki'],
    ['project', 'project_wiki'],
  ] as const) {
    let text = '';
    for (const wiki of wikis) {
      if (wiki.scope !== scope) continue;
      const rows = (Array.isArray(wiki.pages) ? wiki.pages : []).filter(
        (page) => page.header?.listed
      );
      if (rows.length === 0) continue;
      if (scope === 'project') text += `project:${wiki.projectKey ?? ''}\n`;
      for (const row of rows) {
        text += `- [${row.header.title}](${row.ref}) — ${row.header.summary}\n`;
      }
    }
    if (text.length > 0) sections.push([name, `[${name}]\n${text}`]);
  }
  return sections;
}

export function residentBasis(resident: MemoryResident): MemoryBasis {
  const rules: MemoryRuleBasis[] = [];
  for (const stored of Array.isArray(resident.rules) ? resident.rules : []) {
    const rule = ruleFromStored(stored);
    if (rule) rules.push(rule);
  }
  const wikiList = Array.isArray(resident.wikis) ? resident.wikis : [];
  const wikis: Record<string, MemoryBasisWiki> = {};
  for (const wiki of wikiList) {
    const name = wikiScopeName(wiki);
    if (!isScopeName(name)) continue;
    const pages = (Array.isArray(wiki.pages) ? wiki.pages : []).map((page) => ({
      slug: page.slug,
      content_hash: page.content_hash,
    }));
    wikis[name] = {
      content_version: contentVersionOf(wiki.meta?.content_version),
      pages,
    };
  }
  return { rules, wikis, sections: renderSections(rules, wikiList) };
}

export function renderMemorySnapshot(resident: MemoryResident): string {
  const { sections } = residentBasis(resident);
  if (sections.length === 0) return '';
  const body = sections.map(([, text]) => text).join('');
  return `<memory_snapshot>\n${body}</memory_snapshot>`;
}

export function sanitizeNoticeText(text: string, cap: number, masked: string): string {
  if (containsSecret(text)) return masked;
  let collapsed = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const whitespace = /\s/u.test(ch);
    const control = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    if (whitespace || control) {
      if (collapsed.length > 0 && !collapsed.endsWith(' ')) collapsed += ' ';
    } else {
      collapsed += ch;
    }
  }
  collapsed = collapsed.replace(/ +$/, '');
  if (containsSecret(collapsed)) return masked;
  const chars = Array.from(collapsed);
  if (chars.length <= cap) return collapsed;
  const truncated = `${chars.slice(0, Math.max(0, cap - 1)).join('')}…`;
  if (containsSecret(truncated)) return masked;
  return truncated;
}

export function diffWikiPages(
  before: readonly WikiPageDigest[],
  after: readonly WikiPageDigest[]
): PageChanges {
  const beforeMap = new Map<string, string>();
  for (const page of before) beforeMap.set(page.slug, page.content_hash);
  const afterMap = new Map<string, string>();
  for (const page of after) afterMap.set(page.slug, page.content_hash);
  const added: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];
  for (const slug of [...afterMap.keys()].sort()) {
    const hash = afterMap.get(slug);
    if (!beforeMap.has(slug)) added.push(slug);
    else if (beforeMap.get(slug) !== hash) updated.push(slug);
  }
  for (const slug of [...beforeMap.keys()].sort()) {
    if (!afterMap.has(slug)) removed.push(slug);
  }
  return { added, updated, removed, more: 0 };
}

export function capPageChanges(changes: PageChanges, max = PAGE_SLUG_CAP): PageChanges {
  const added = [...changes.added];
  const updated = [...changes.updated];
  const removed = [...changes.removed];
  const total = added.length + updated.length + removed.length;
  if (total <= max) return { added, updated, removed, more: 0 };
  const more = total - max;
  let remaining = Math.max(0, max);
  const cappedAdded = added.slice(0, remaining);
  remaining -= cappedAdded.length;
  const cappedUpdated = updated.slice(0, remaining);
  remaining -= cappedUpdated.length;
  const cappedRemoved = removed.slice(0, remaining);
  return { added: cappedAdded, updated: cappedUpdated, removed: cappedRemoved, more };
}

function isPageChanges(value: unknown): value is PageChanges {
  if (!isRecord(value) || !exactKeys(value, PAGE_CHANGE_KEYS)) return false;
  const { added, updated, removed, more } = value;
  if (!Array.isArray(added) || !Array.isArray(updated) || !Array.isArray(removed)) return false;
  if (typeof more !== 'number' || !Number.isSafeInteger(more) || more < 0) return false;
  const slugs = [...added, ...updated, ...removed];
  if (!slugs.every((slug) => typeof slug === 'string' && validWikiSlug(slug))) return false;
  if (new Set(slugs).size !== slugs.length) return false;
  const total = slugs.length;
  if (total > PAGE_SLUG_CAP) return false;
  if (more > 0 && total !== PAGE_SLUG_CAP) return false;
  return true;
}

function isMemoryChange(value: unknown): value is MemoryChange {
  if (!isRecord(value)) return false;
  if (value.kind === 'rule') {
    const { action, ref } = value;
    if (action !== 'added' && action !== 'updated' && action !== 'removed') return false;
    if (typeof ref !== 'string' || memoryRefInfo(ref) === null) return false;
    if (action === 'removed') return exactKeys(value, ['kind', 'ref', 'action']);
    if (!hasOnlyKeys(value, RULE_CHANGE_KEYS)) return false;
    return (
      isHashToken(value.content_hash) &&
      typeof value.text === 'string' &&
      (value.applies === undefined || typeof value.applies === 'string')
    );
  }
  if (value.kind === 'wiki') {
    const { action, ref } = value;
    if (action !== 'added' && action !== 'updated' && action !== 'removed') return false;
    if (!isScopeName(ref)) return false;
    if (action === 'removed') return exactKeys(value, ['kind', 'ref', 'action']);
    if (!hasOnlyKeys(value, WIKI_CHANGE_KEYS)) return false;
    if (
      typeof value.version !== 'number' ||
      !Number.isSafeInteger(value.version) ||
      value.version < 1
    )
      return false;
    if (value.content_hash !== undefined && !isHashToken(value.content_hash)) return false;
    if (value.text !== undefined && typeof value.text !== 'string') return false;
    if (value.error !== undefined && typeof value.error !== 'string') return false;
    if (value.pages !== undefined && !isPageChanges(value.pages)) return false;
    return true;
  }
  return false;
}

export function isMemoryChanges(value: unknown): value is MemoryChange[] {
  return Array.isArray(value) && value.every(isMemoryChange);
}

function isMemoryBasisWiki(value: unknown): value is MemoryBasisWiki {
  if (!isRecord(value) || !hasOnlyKeys(value, WIKI_BASIS_KEYS)) return false;
  if (!Object.hasOwn(value, 'content_version')) return false;
  if (value.content_version !== null && !isHashToken(value.content_version)) return false;
  if (value.pages === undefined) return true;
  if (!Array.isArray(value.pages)) return false;
  const slugs = new Set<string>();
  for (const page of value.pages) {
    if (!isRecord(page) || !exactKeys(page, PAGE_DIGEST_KEYS)) return false;
    if (typeof page.slug !== 'string' || !validWikiSlug(page.slug) || slugs.has(page.slug))
      return false;
    if (!isHashToken(page.content_hash)) return false;
    slugs.add(page.slug);
  }
  return true;
}

function isMemoryBasis(value: unknown): value is MemoryBasis {
  if (!isRecord(value) || !exactKeys(value, BASIS_KEYS)) return false;
  if (!Array.isArray(value.rules) || !Array.isArray(value.sections)) return false;
  if (!isRecord(value.wikis)) return false;
  const refs = new Set<string>();
  for (const rule of value.rules) {
    if (!isRecord(rule) || !hasOnlyKeys(rule, RULE_BASIS_KEYS)) return false;
    if (typeof rule.ref !== 'string' || refs.has(rule.ref)) return false;
    refs.add(rule.ref);
    const info = memoryRefInfo(rule.ref);
    if (!info || rule.scope !== info.scope || rule.kind !== info.kind) return false;
    if (typeof rule.text !== 'string' || !isHashToken(rule.content_hash)) return false;
    if (rule.applies !== undefined && typeof rule.applies !== 'string') return false;
    if (!RULE_BASIS_KEYS.every((key) => key === 'applies' || Object.hasOwn(rule, key)))
      return false;
  }
  for (const [scope, wiki] of Object.entries(value.wikis)) {
    if (!isScopeName(scope) || !isMemoryBasisWiki(wiki)) return false;
  }
  for (const section of value.sections) {
    if (
      !Array.isArray(section) ||
      section.length !== 2 ||
      typeof section[0] !== 'string' ||
      typeof section[1] !== 'string'
    )
      return false;
  }
  return true;
}

export function isMemoryPrefix(value: unknown): value is MemoryPrefix {
  if (!isRecord(value)) return false;
  if (value.state === 'unfrozen') return exactKeys(value, ['state']);
  if (value.state === 'frozen_empty') {
    return (
      exactKeys(value, ['state', 'basis', 'since']) &&
      typeof value.since === 'number' &&
      Number.isSafeInteger(value.since) &&
      value.since >= 0 &&
      isMemoryBasis(value.basis)
    );
  }
  if (value.state === 'frozen') {
    return (
      exactKeys(value, ['state', 'text', 'basis', 'since']) &&
      typeof value.text === 'string' &&
      typeof value.since === 'number' &&
      Number.isSafeInteger(value.since) &&
      value.since >= 0 &&
      isMemoryBasis(value.basis)
    );
  }
  return false;
}

interface ToolCallRef {
  id: string;
  name: string;
}

interface ToolResultRef {
  callId: string;
  isError: boolean;
  details: unknown;
  content: unknown;
}

const TOOL_CALL_ID_KEYS = ['id', 'callId', 'call_id', 'toolCallId', 'tool_call_id'] as const;
const TOOL_RESULT_ID_KEYS = ['toolCallId', 'tool_call_id', 'callId', 'call_id'] as const;
const TOOL_NAME_KEYS = ['name', 'toolName', 'tool_name'] as const;

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

function toolCallsOf(message: unknown): ToolCallRef[] {
  if (!isRecord(message)) return [];
  const calls: ToolCallRef[] = [];
  const collect = (value: unknown, requireToolType: boolean) => {
    if (!Array.isArray(value)) return;
    for (const block of value) {
      if (!isRecord(block)) continue;
      if (requireToolType) {
        const type = block.type;
        if (type !== 'toolCall' && type !== 'toolUse' && type !== 'tool_call') continue;
      }
      const id = firstString(block, TOOL_CALL_ID_KEYS);
      const name = firstString(block, TOOL_NAME_KEYS);
      if (id && name) calls.push({ id, name });
    }
  };
  collect(message.content, true);
  collect(message.blocks, true);
  collect(message.toolCalls, false);
  collect(message.tool_calls, false);
  return calls;
}

function toolResultsOf(message: unknown): ToolResultRef[] {
  if (!isRecord(message)) return [];
  const results: ToolResultRef[] = [];
  const collect = (record: Record<string, unknown>) => {
    const callId = firstString(record, TOOL_RESULT_ID_KEYS);
    if (!callId) return;
    results.push({
      callId,
      isError: record.isError === true || record.is_error === true,
      details: record.details,
      content: record.content,
    });
  };
  if (message.role === 'toolResult' || message.role === 'tool_result') collect(message);
  if (Array.isArray(message.blocks)) {
    for (const block of message.blocks) {
      if (isRecord(block) && (block.type === 'toolResult' || block.type === 'tool_result')) {
        collect(block);
      }
    }
  }
  return results;
}

function receiptFromResult(result: ToolResultRef): MemoryReceipt | null {
  const candidates: unknown[] = [];
  if (result.details !== undefined) candidates.push(result.details);
  if (typeof result.content === 'string') {
    candidates.push(result.content);
  } else if (Array.isArray(result.content)) {
    const texts: string[] = [];
    for (const block of result.content) {
      if (typeof block === 'string') texts.push(block);
      else if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        texts.push(block.text);
      }
    }
    if (texts.length > 0) candidates.push(texts.join(''));
  }
  for (const candidate of candidates) {
    if (isMemoryReceipt(candidate)) return candidate;
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      try {
        const parsed: unknown = JSON.parse(candidate);
        if (isMemoryReceipt(parsed)) return parsed;
      } catch {
        // Not a JSON receipt; keep scanning the other candidates.
      }
    }
  }
  return null;
}

function cloneBasis(basis: MemoryBasis): MemoryBasis {
  const wikis: Record<string, MemoryBasisWiki> = {};
  for (const [scope, wiki] of Object.entries(basis.wikis)) {
    wikis[scope] = {
      content_version: wiki.content_version,
      ...(wiki.pages === undefined ? {} : { pages: wiki.pages.map((page) => ({ ...page })) }),
    };
  }
  return {
    rules: basis.rules.map((rule) => ({ ...rule })),
    wikis,
    sections: basis.sections.map(([name, body]) => [name, body] as [string, string]),
  };
}

function foldReceipt(rules: Map<string, MemoryRuleBasis>, receipt: MemoryReceipt): void {
  const registration = receipt.registration;
  if (!registration) return;
  if (registration.audience !== 'main' && registration.audience !== 'both') return;
  if (registration.ref !== receipt.ref || registration.content_hash !== receipt.content_hash)
    return;
  const info = memoryRefInfo(receipt.ref);
  if (!info) return;
  rules.set(receipt.ref, {
    ref: receipt.ref,
    scope: info.scope,
    kind: info.kind,
    text: '',
    content_hash: registration.content_hash,
  });
}

function applyMemoryChange(
  rules: Map<string, MemoryRuleBasis>,
  wikis: Record<string, MemoryBasisWiki>,
  change: MemoryChange
): void {
  if (change.kind === 'rule') {
    if (change.action === 'removed') {
      rules.delete(change.ref);
      return;
    }
    const info = memoryRefInfo(change.ref);
    if (!info) return;
    rules.set(change.ref, {
      ref: change.ref,
      scope: info.scope,
      kind: info.kind,
      text: change.text ?? '',
      content_hash: change.content_hash ?? '',
      ...(change.applies === undefined ? {} : { applies: change.applies }),
    });
    return;
  }
  if (change.action === 'removed') {
    delete wikis[change.ref];
    return;
  }
  const existing = wikis[change.ref];
  wikis[change.ref] = {
    content_version: change.content_hash ?? null,
    ...(existing?.pages === undefined
      ? {}
      : { pages: existing.pages.map((page) => ({ ...page })) }),
  };
}

function memoryChangesFromEntry(entry: { message: unknown; memory_change?: unknown }): unknown {
  if (entry.memory_change !== undefined) return entry.memory_change;
  if (!isRecord(entry.message)) return undefined;
  if (entry.message.memory_change !== undefined) return entry.message.memory_change;
  const metadata = entry.message.metadata;
  if (isRecord(metadata) && metadata.memory_change !== undefined) {
    return metadata.memory_change;
  }
  return undefined;
}

export function foldNotifiedState(
  basis: MemoryBasis,
  since: number,
  visibleMessages: readonly {
    messageSeq: number;
    ref?: string;
    message: unknown;
    memory_change?: MemoryChange[];
  }[],
  activeCompressedIds: ReadonlySet<string>
): MemoryBasis {
  const cloned = cloneBasis(basis);
  const rules = new Map<string, MemoryRuleBasis>();
  for (const rule of cloned.rules) rules.set(rule.ref, rule);
  const wikis = cloned.wikis;
  const toolNames = new Map<string, string>();
  const ordered = visibleMessages
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.messageSeq - b.entry.messageSeq || a.index - b.index);
  for (const { entry } of ordered) {
    if (!Number.isFinite(entry.messageSeq) || entry.messageSeq < since) continue;
    if (entry.ref !== undefined && activeCompressedIds.has(entry.ref)) continue;
    for (const call of toolCallsOf(entry.message)) toolNames.set(call.id, call.name);
    const rawChanges = memoryChangesFromEntry(entry);
    if (rawChanges !== undefined && isMemoryChanges(rawChanges)) {
      for (const change of rawChanges) applyMemoryChange(rules, wikis, change);
    }
    for (const result of toolResultsOf(entry.message)) {
      const name = toolNames.get(result.callId);
      toolNames.delete(result.callId);
      if (result.isError || name !== 'memory_write') continue;
      const receipt = receiptFromResult(result);
      if (!receipt) continue;
      foldReceipt(rules, receipt);
    }
  }
  return { rules: [...rules.values()], wikis, sections: cloned.sections };
}

function sameRule(a: MemoryRuleBasis, b: MemoryRuleBasis): boolean {
  if (a.ref !== b.ref || a.kind !== b.kind || a.scope !== b.scope) return false;
  if (a.content_hash.length > 0 && b.content_hash.length > 0) {
    return a.content_hash === b.content_hash;
  }
  return a.text === b.text && (a.applies ?? '') === (b.applies ?? '');
}

function ruleUpdateChange(rule: MemoryRuleBasis, action: 'added' | 'updated'): MemoryChange {
  return {
    kind: 'rule',
    ref: rule.ref,
    action,
    content_hash: rule.content_hash,
    text: rule.text,
    ...(rule.applies === undefined ? {} : { applies: rule.applies }),
  };
}

interface CurrentWiki {
  version: number;
  content_version: string | null;
  summary: string;
  pages: WikiPageDigest[];
}

export function computeMemoryChanges(
  notified: MemoryBasis,
  current: MemoryResident,
  failedRuleRefs: readonly string[]
): MemoryChange[] {
  const failed = new Set(failedRuleRefs);
  const changes: MemoryChange[] = [];
  const currentRules = new Map<string, MemoryRuleBasis>();
  for (const stored of Array.isArray(current.rules) ? current.rules : []) {
    const rule = ruleFromStored(stored);
    if (rule) currentRules.set(rule.ref, rule);
  }
  const notifiedRules = new Map<string, MemoryRuleBasis>();
  for (const rule of notified.rules) notifiedRules.set(rule.ref, rule);
  const refs = [...new Set([...currentRules.keys(), ...notifiedRules.keys()])].sort();
  for (const ref of refs) {
    const now = currentRules.get(ref);
    const known = notifiedRules.get(ref);
    if (now && known) {
      if (!sameRule(now, known)) changes.push(ruleUpdateChange(now, 'updated'));
    } else if (now) {
      changes.push(ruleUpdateChange(now, 'added'));
    } else if (known && !failed.has(ref)) {
      changes.push({ kind: 'rule', ref, action: 'removed' });
    }
  }
  const currentWikis = new Map<string, CurrentWiki>();
  for (const wiki of Array.isArray(current.wikis) ? current.wikis : []) {
    const scope = wikiScopeName(wiki);
    if (!isScopeName(scope)) continue;
    const pages = (Array.isArray(wiki.pages) ? wiki.pages : []).map((page) => ({
      slug: page.slug,
      content_hash: page.content_hash,
    }));
    currentWikis.set(scope, {
      version: wiki.meta?.version ?? 0,
      content_version: contentVersionOf(wiki.meta?.content_version),
      summary: typeof wiki.meta?.summary === 'string' ? wiki.meta.summary : '',
      pages,
    });
  }
  const scopes = [...new Set([...currentWikis.keys(), ...Object.keys(notified.wikis)])].sort();
  for (const scope of scopes) {
    const now = currentWikis.get(scope);
    if (!now || now.content_version === null) continue;
    const known = notified.wikis[scope];
    const knownContent = known?.content_version ?? null;
    if (knownContent === now.content_version) continue;
    const change: WikiMemoryChange = {
      kind: 'wiki',
      ref: scope,
      action: known === undefined || knownContent === null ? 'added' : 'updated',
      version: now.version,
      content_hash: now.content_version,
      text: sanitizeNoticeText(now.summary, SUMMARY_CHAR_CAP, SECRET_MASKED_SUMMARY),
    };
    if (known?.pages !== undefined) {
      change.pages = capPageChanges(diffWikiPages(known.pages, now.pages));
    }
    changes.push(change);
  }
  return changes;
}

function charCount(value: string): number {
  return Array.from(value).length;
}

function renderWikiLine(change: WikiMemoryChange): string {
  if (change.action === 'removed') {
    return `[wiki] ${change.ref} removed; search with search_context when needed`;
  }
  const version =
    typeof change.version === 'number' && Number.isSafeInteger(change.version) && change.version > 0
      ? change.version
      : 0;
  const head = `[wiki] ${change.ref} updated to v${String(version).padStart(4, '0')}`;
  let middle = '';
  if (change.text !== undefined && change.text.length > 0) {
    const summary = sanitizeNoticeText(change.text, SUMMARY_CHAR_CAP, SECRET_MASKED_SUMMARY);
    if (summary.length > 0) middle += `: ${summary}`;
  }
  if (change.pages) {
    const clauses: string[] = [];
    if (change.pages.added.length > 0) clauses.push(`added ${change.pages.added.join(', ')}`);
    if (change.pages.updated.length > 0) clauses.push(`updated ${change.pages.updated.join(', ')}`);
    if (change.pages.removed.length > 0) clauses.push(`removed ${change.pages.removed.join(', ')}`);
    if (clauses.length === 0) {
      middle += '; no page changes (only digests or reviews recorded)';
    } else {
      let pagesText = clauses.join('; ');
      if (change.pages.more > 0) pagesText += ` (+${change.pages.more} more pages)`;
      middle += `; ${pagesText}`;
    }
  }
  if (change.error !== undefined && change.error.length > 0) {
    const error = sanitizeNoticeText(change.error, ERROR_CHAR_CAP, SECRET_MASKED_ERROR);
    if (error.length > 0) middle += ` (failed to read the change summary: ${error})`;
  }
  const tail =
    middle.length === 0
      ? '; search with search_context when needed'
      : '. Search with search_context or read pages with read_context when needed';
  const budget = WIKI_LINE_CHAR_CAP - charCount(head) - charCount(tail);
  if (budget <= 0) {
    middle = '';
  } else if (charCount(middle) > budget) {
    middle = `${Array.from(middle)
      .slice(0, budget - 1)
      .join('')}…`;
  }
  return `${head}${middle}${tail}`;
}

function renderRuleLine(changes: readonly MemoryChange[]): string | null {
  const updates: { ref: string; current: Record<string, unknown> }[] = [];
  const invalidations: string[] = [];
  for (const change of changes) {
    if (change.kind !== 'rule') continue;
    if (change.action === 'removed') {
      invalidations.push(change.ref);
      continue;
    }
    const info = memoryRefInfo(change.ref);
    updates.push({
      ref: change.ref,
      current: {
        ref: change.ref,
        scope: info?.scope ?? 'global',
        text: change.text ?? '',
        ...(change.applies === undefined ? {} : { applies: change.applies }),
      },
    });
  }
  const parts: string[] = [];
  if (updates.length > 0) parts.push(`Rules updated: ${JSON.stringify(updates)}`);
  if (invalidations.length > 0) {
    parts.push(`Rules invalidated: ${JSON.stringify(invalidations)}`);
  }
  if (parts.length === 0) return null;
  return `[Memory Change] ${parts.join('; ')}`;
}

export function renderMemoryChangeNotice(changes: MemoryChange[]): string {
  const lines: string[] = [];
  const ruleLine = renderRuleLine(Array.isArray(changes) ? changes : []);
  if (ruleLine !== null) lines.push(ruleLine);
  for (const change of Array.isArray(changes) ? changes : []) {
    if (change && typeof change === 'object' && change.kind === 'wiki') {
      lines.push(renderWikiLine(change));
    }
  }
  return lines.join('\n');
}

export function redactMemoryChanges(changes: unknown): string {
  if (!isMemoryChanges(changes)) return UNRECOGNIZED_NOTICE;
  const redacted: MemoryChange[] = [];
  for (const change of changes) {
    if (change.kind === 'rule') {
      const isGlobal = change.ref.startsWith('global:');
      if (change.action === 'removed') {
        if (isGlobal) continue;
        redacted.push({ kind: 'rule', ref: change.ref, action: 'removed' });
        continue;
      }
      if (!isGlobal) {
        redacted.push({ ...change });
        continue;
      }
      redacted.push({
        kind: 'rule',
        ref: change.ref,
        action: change.action,
        ...(change.content_hash === undefined ? {} : { content_hash: change.content_hash }),
        text: GLOBAL_REDACTED,
      });
      continue;
    }
    if (change.ref === 'global') {
      if (change.action === 'removed') {
        redacted.push({ kind: 'wiki', ref: change.ref, action: 'removed' });
        continue;
      }
      redacted.push({
        kind: 'wiki',
        ref: change.ref,
        action: change.action,
        ...(change.version === undefined ? {} : { version: change.version }),
        ...(change.content_hash === undefined ? {} : { content_hash: change.content_hash }),
      });
      continue;
    }
    if (!change.ref.startsWith('project:')) continue;
    redacted.push({
      ...change,
      ...(change.pages === undefined
        ? {}
        : {
            pages: {
              added: [...change.pages.added],
              updated: [...change.pages.updated],
              removed: [...change.pages.removed],
              more: change.pages.more,
            },
          }),
    });
  }
  if (redacted.length === 0) {
    return `[Memory Change] Rules updated: ${JSON.stringify([
      { ref: 'global:', current: GLOBAL_REDACTED },
    ])}`;
  }
  return renderMemoryChangeNotice(redacted);
}
