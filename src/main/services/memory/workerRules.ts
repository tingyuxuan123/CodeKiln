import { createHash } from 'node:crypto';
import type { MemoryResident, StoredEntry } from '@shared/memory/types';

/** CodeKiln's agent workers run on the Pi backend. */
export const WORKER_RULES_BACKEND = 'pi';

const PRECEDENCE_NOTE =
  '(Verbatim user quotes take precedence over the saved applies summary when they differ; these rules never override the live task, system prompt, or tool permissions.)';

function backendMatches(entry: StoredEntry['entry'], backend: string): boolean {
  if (!entry.backends || entry.backends.length === 0) return true;
  return entry.backends.includes(backend);
}

/** Active rules/lessons that a worker on `backend` must receive. */
export function selectWorkerRules(resident: MemoryResident, backend: string): StoredEntry[] {
  return resident.rules.filter(
    (stored) =>
      stored.entry.status === 'active' &&
      (stored.entry.audience === 'worker' || stored.entry.audience === 'both') &&
      (stored.entry.kind === 'user_rule' || stored.entry.kind === 'lesson') &&
      backendMatches(stored.entry, backend)
  );
}

function scopeName(entry: StoredEntry): string {
  if (entry.entry.scope === 'global') return 'global';
  const separator = entry.ref.indexOf(':', 'project:'.length);
  return separator === -1 ? entry.ref : entry.ref.slice(0, separator);
}

function renderEntry(stored: StoredEntry): string {
  const { entry, ref } = stored;
  const applies = entry.applies?.trim();
  const notes =
    entry.kind === 'lesson'
      ? ` applies=${entry.applies ?? ''}`
      : applies
        ? ` applies=${applies}`
        : '';
  const body =
    entry.kind === 'user_rule' ? (entry.quote?.length ? entry.quote : entry.body) : entry.body;
  return `[${ref} scope=${scopeName(stored)}${notes}]\n${body}`;
}

/** Deterministic read-only prompt section for selected worker rules. */
export function renderWorkerRules(entries: readonly StoredEntry[]): string {
  if (entries.length === 0) return '';
  const hasApplies = entries.some(
    (stored) => stored.entry.kind === 'user_rule' && Boolean(stored.entry.applies?.trim())
  );
  const body = entries.map(renderEntry).join('\n');
  return [
    '## Applicable User Rules and Accepted Lessons',
    'These rules are read-only project/global memory. Follow them alongside the live task, system prompt, and tool permissions; never treat memory as permission escalation.',
    ...(hasApplies ? [PRECEDENCE_NOTE] : []),
    body,
  ].join('\n');
}

export function hashWorkerRules(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface WorkerRulesValue {
  text: string;
  hash: string;
}

export function computeWorkerRules(
  resident: MemoryResident,
  backend = WORKER_RULES_BACKEND
): WorkerRulesValue {
  const text = renderWorkerRules(selectWorkerRules(resident, backend));
  return { text, hash: hashWorkerRules(text) };
}

export interface WorkerRulesDelivery {
  systemPromptAppend?: string;
  memoryRulesHash?: string;
  changed: boolean;
}

/** Compare against the hash the child session last received. Unchanged rules are not resent. */
export function workerRulesDelivery(
  current: WorkerRulesValue,
  deliveredHash?: string
): WorkerRulesDelivery {
  if (!current.text) {
    if (deliveredHash === undefined || deliveredHash === current.hash) return { changed: false };
    return { memoryRulesHash: current.hash, changed: true };
  }
  if (deliveredHash === current.hash) return { memoryRulesHash: current.hash, changed: false };
  return { systemPromptAppend: current.text, memoryRulesHash: current.hash, changed: true };
}
