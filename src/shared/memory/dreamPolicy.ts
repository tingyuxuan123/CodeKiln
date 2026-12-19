import { MemoryError, type ReviewedHead } from './types';

export const DREAM_COOLDOWN_MS = 4 * 60 * 60 * 1000;
export const DREAM_SCAN_INTERVAL_MS = 30 * 60 * 1000;
export const DREAM_TOC_CHAR_BUDGET = 4000;

export type DreamStrategy = 'off' | 'notes' | 'notes_and_branch';

export interface DreamConfig {
  strategy: DreamStrategy;
  branch?: string;
}

export interface DreamPending {
  manual: boolean;
  auto: boolean;
}

export interface RunInFlight {
  run_id: string;
  manual: boolean;
}

export type RunOutcome =
  | { kind: 'published'; version: number }
  | { kind: 'no_publish'; detail: string };

export interface DreamState {
  session_id?: string;
  last_run_id?: string;
  running?: RunInFlight;
  pending: DreamPending;
  last_fingerprint?: string;
  failed_fingerprint?: string;
  last_result?: RunOutcome;
  last_auto_finished?: string;
}

export interface RunManifest {
  run_id: string;
  base?: number;
  revision: number;
  head?: ReviewedHead;
  consume: Record<string, string>;
  deps: Record<string, string>;
}

export interface DecideFacts {
  strategy: DreamStrategy;
  notesMaterial: boolean;
  branchPresent: boolean;
  branchChanged: boolean;
  inCooldown: boolean;
  fingerprint: string;
  failedFingerprint?: string;
}

const STRATEGIES: readonly DreamStrategy[] = ['off', 'notes', 'notes_and_branch'];
const NOTE_ID_PATTERN = /^n\d{4,}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const OID_PATTERN = /^[a-f0-9]{40,64}$/;
const encoder = new TextEncoder();
const ZERO = new Uint8Array([0]);

/**
 * A branch binding must name a local branch ref (`refs/heads/<name>`) and never
 * HEAD, a remote ref, or an internal session/worktree branch.
 */
export function isValidBranchBinding(reference: unknown): reference is string {
  if (typeof reference !== 'string' || !reference.startsWith('refs/heads/')) return false;
  const name = reference.slice('refs/heads/'.length);
  if (name.length === 0) return false;
  if (name === 'enso' || name.startsWith('enso/')) return false;
  if (name === 'ruagent' || name.startsWith('ruagent/')) return false;
  if (name.includes('..') || name.includes('\\') || name.endsWith('/') || name.startsWith('/'))
    return false;
  if (name.includes('//') || name.endsWith('.lock')) return false;
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function decideDreamTrigger(facts: DecideFacts): boolean {
  if (facts.strategy === 'off') return false;
  if (facts.inCooldown) return false;
  if (facts.failedFingerprint !== undefined && facts.failedFingerprint === facts.fingerprint)
    return false;
  let material = facts.notesMaterial;
  if (facts.strategy === 'notes_and_branch' && facts.branchPresent) {
    material = material || facts.branchChanged;
  }
  return material;
}

export async function computeDreamFingerprint(
  notes: Record<string, string>,
  firstBuild: boolean,
  head?: ReviewedHead
): Promise<string> {
  const parts: Uint8Array[] = [encoder.encode(firstBuild ? 'first' : 'built')];
  let total = parts[0].length;
  for (const id of Object.keys(notes).sort()) {
    const idBytes = encoder.encode(id);
    const hashBytes = encoder.encode(notes[id] ?? '');
    parts.push(idBytes, ZERO, hashBytes, ZERO);
    total += idBytes.length + 1 + hashBytes.length + 1;
  }
  if (head) {
    const refBytes = encoder.encode(head.ref);
    const oidBytes = encoder.encode(head.oid);
    parts.push(refBytes, ZERO, oidBytes);
    total += refBytes.length + 1 + oidBytes.length;
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  const buffer = new ArrayBuffer(joined.byteLength);
  new Uint8Array(buffer).set(joined);
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new MemoryError('InvalidFile', `${label}: unknown field "${key}"`);
    }
  }
}

function parseOptionalString(
  obj: Record<string, unknown>,
  key: string,
  label: string
): string | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new MemoryError('InvalidFile', `${label}: ${key} must be a string`);
  }
  return value;
}

function parseNoteHashMap(value: unknown, label: string): Record<string, string> {
  if (!isPlain(value)) {
    throw new MemoryError('InvalidFile', `${label} must be an object`);
  }
  const out: Record<string, string> = {};
  for (const [id, hash] of Object.entries(value)) {
    if (!NOTE_ID_PATTERN.test(id)) {
      throw new MemoryError('InvalidFile', `${label}: invalid note id "${id}"`);
    }
    if (typeof hash !== 'string' || !SHA256_PATTERN.test(hash)) {
      throw new MemoryError('InvalidFile', `${label}: invalid hash for "${id}"`);
    }
    out[id] = hash;
  }
  return out;
}

export function parseDreamConfig(value: unknown): DreamConfig {
  if (!isPlain(value)) {
    throw new MemoryError('InvalidFile', 'dream config must be an object');
  }
  assertOnlyKeys(value, ['strategy', 'branch'], 'dream config');
  const strategy = value.strategy ?? 'off';
  if (typeof strategy !== 'string' || !(STRATEGIES as readonly string[]).includes(strategy)) {
    throw new MemoryError('InvalidFile', 'dream config: invalid strategy');
  }
  const branch = parseOptionalString(value, 'branch', 'dream config');
  if (branch !== undefined && !isValidBranchBinding(branch)) {
    throw new MemoryError('InvalidFile', 'dream config: invalid branch binding');
  }
  return branch !== undefined
    ? { strategy: strategy as DreamStrategy, branch }
    : { strategy: strategy as DreamStrategy };
}

function parseRunInFlight(value: unknown): RunInFlight {
  if (!isPlain(value)) {
    throw new MemoryError('InvalidFile', 'dream state: running must be an object');
  }
  assertOnlyKeys(value, ['run_id', 'manual'], 'dream state.running');
  if (typeof value.run_id !== 'string' || value.run_id.trim().length === 0) {
    throw new MemoryError('InvalidFile', 'dream state.running: run_id must be a non-empty string');
  }
  const manual = value.manual ?? false;
  if (typeof manual !== 'boolean') {
    throw new MemoryError('InvalidFile', 'dream state.running: manual must be a boolean');
  }
  return { run_id: value.run_id, manual };
}

function parseRunOutcome(value: unknown): RunOutcome {
  if (!isPlain(value)) {
    throw new MemoryError('InvalidFile', 'dream state: last_result must be an object');
  }
  if (value.kind === 'published') {
    assertOnlyKeys(value, ['kind', 'version'], 'dream state.last_result');
    if (
      typeof value.version !== 'number' ||
      !Number.isSafeInteger(value.version) ||
      value.version < 1
    ) {
      throw new MemoryError('InvalidFile', 'dream state.last_result: invalid published version');
    }
    return { kind: 'published', version: value.version };
  }
  if (value.kind === 'no_publish') {
    assertOnlyKeys(value, ['kind', 'detail'], 'dream state.last_result');
    if (typeof value.detail !== 'string') {
      throw new MemoryError('InvalidFile', 'dream state.last_result: detail must be a string');
    }
    return { kind: 'no_publish', detail: value.detail };
  }
  throw new MemoryError('InvalidFile', 'dream state.last_result: invalid kind');
}

export function parseDreamState(value: unknown): DreamState {
  if (!isPlain(value)) {
    throw new MemoryError('InvalidFile', 'dream state must be an object');
  }
  assertOnlyKeys(
    value,
    [
      'session_id',
      'last_run_id',
      'running',
      'pending',
      'last_fingerprint',
      'failed_fingerprint',
      'last_result',
      'last_auto_finished',
    ],
    'dream state'
  );
  let pending: DreamPending = { manual: false, auto: false };
  if (value.pending !== undefined) {
    if (!isPlain(value.pending)) {
      throw new MemoryError('InvalidFile', 'dream state: pending must be an object');
    }
    assertOnlyKeys(value.pending, ['manual', 'auto'], 'dream state.pending');
    const manual = value.pending.manual ?? false;
    const auto = value.pending.auto ?? false;
    if (typeof manual !== 'boolean' || typeof auto !== 'boolean') {
      throw new MemoryError('InvalidFile', 'dream state.pending: flags must be booleans');
    }
    pending = { manual, auto };
  }
  const state: DreamState = { pending };
  const session_id = parseOptionalString(value, 'session_id', 'dream state');
  if (session_id !== undefined) state.session_id = session_id;
  const last_run_id = parseOptionalString(value, 'last_run_id', 'dream state');
  if (last_run_id !== undefined) state.last_run_id = last_run_id;
  if (value.running !== undefined) state.running = parseRunInFlight(value.running);
  const last_fingerprint = parseOptionalString(value, 'last_fingerprint', 'dream state');
  if (last_fingerprint !== undefined) state.last_fingerprint = last_fingerprint;
  const failed_fingerprint = parseOptionalString(value, 'failed_fingerprint', 'dream state');
  if (failed_fingerprint !== undefined) state.failed_fingerprint = failed_fingerprint;
  if (value.last_result !== undefined) state.last_result = parseRunOutcome(value.last_result);
  const last_auto_finished = parseOptionalString(value, 'last_auto_finished', 'dream state');
  if (last_auto_finished !== undefined) state.last_auto_finished = last_auto_finished;
  return state;
}

export function parseRunManifest(value: unknown): RunManifest {
  if (!isPlain(value)) {
    throw new MemoryError('InvalidFile', 'run manifest must be an object');
  }
  assertOnlyKeys(value, ['run_id', 'base', 'revision', 'head', 'consume', 'deps'], 'run manifest');
  if (typeof value.run_id !== 'string' || value.run_id.trim().length === 0) {
    throw new MemoryError('InvalidFile', 'run manifest: run_id must be a non-empty string');
  }
  let base: number | undefined;
  if (value.base !== undefined) {
    if (typeof value.base !== 'number' || !Number.isSafeInteger(value.base) || value.base < 1) {
      throw new MemoryError('InvalidFile', 'run manifest: base must be a positive integer');
    }
    base = value.base;
  }
  if (
    typeof value.revision !== 'number' ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0
  ) {
    throw new MemoryError('InvalidFile', 'run manifest: revision must be a non-negative integer');
  }
  let head: ReviewedHead | undefined;
  if (value.head !== undefined) {
    if (!isPlain(value.head)) {
      throw new MemoryError('InvalidFile', 'run manifest: head must be an object');
    }
    assertOnlyKeys(value.head, ['ref', 'oid'], 'run manifest.head');
    if (typeof value.head.ref !== 'string' || !isValidBranchBinding(value.head.ref)) {
      throw new MemoryError('InvalidFile', 'run manifest.head: invalid ref');
    }
    if (typeof value.head.oid !== 'string' || !OID_PATTERN.test(value.head.oid)) {
      throw new MemoryError('InvalidFile', 'run manifest.head: invalid oid');
    }
    head = { ref: value.head.ref, oid: value.head.oid };
  }
  const consume = parseNoteHashMap(value.consume, 'run manifest.consume');
  const deps = parseNoteHashMap(value.deps, 'run manifest.deps');
  return {
    run_id: value.run_id,
    revision: value.revision,
    consume,
    deps,
    ...(base !== undefined ? { base } : {}),
    ...(head !== undefined ? { head } : {}),
  };
}
