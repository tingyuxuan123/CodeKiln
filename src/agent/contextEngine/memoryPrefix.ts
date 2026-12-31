import type { SessionManager } from '@earendil-works/pi-coding-agent';
import {
  computeMemoryChanges,
  foldNotifiedState,
  isMemoryChanges,
  isMemoryPrefix,
  type MemoryChange,
  type MemoryPrefix,
  renderMemoryChangeNotice,
  renderMemorySnapshot,
  residentBasis,
} from '@shared/memory/prefixFold';
import type { MemoryResident } from '@shared/memory/types';
import type { SessionContextSnapshot } from './ledger';

interface Visible {
  messageSeq: number;
  ref?: string;
  message: unknown;
  memory_change?: MemoryChange[];
}
export interface MemoryProjection {
  text?: string;
  notices: Map<string, string[]>;
  pending?: string;
  warnings: string[];
}
export interface MemoryRequestCandidate extends MemoryProjection {
  commit: (restricted: boolean) => void;
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
export function residentSnapshot(value: unknown): MemoryResident {
  if (
    !record(value) ||
    !Array.isArray(value.rules) ||
    !Array.isArray(value.wikis) ||
    !Array.isArray(value.warnings) ||
    !Array.isArray(value.failedRuleRefs)
  )
    throw new Error('Invalid memory response');
  const { rules, wikis, warnings, failedRuleRefs } = value;
  if (
    !rules.every(
      (r) =>
        record(r) &&
        typeof r.ref === 'string' &&
        typeof r.content_hash === 'string' &&
        record(r.entry) &&
        typeof r.entry.body === 'string' &&
        typeof r.entry.title === 'string'
    ) ||
    !wikis.every((w) => record(w) && record(w.meta) && Array.isArray(w.pages)) ||
    !warnings.every((w) => typeof w === 'string') ||
    !failedRuleRefs.every((r) => typeof r === 'string')
  )
    throw new Error('Invalid memory response');
  return { rules, wikis, warnings, failedRuleRefs };
}

function replayMemory(
  branch: ReturnType<SessionManager['getBranch']>,
  snapshot: SessionContextSnapshot
) {
  const prefixEntry = branch.findLast(
    (e) => e.type === 'custom' && e.customType === 'enso.memory-prefix'
  );
  let prefix: MemoryPrefix = { state: 'unfrozen' };
  if (
    prefixEntry?.type === 'custom' &&
    record(prefixEntry.data) &&
    prefixEntry.data.version === 1 &&
    isMemoryPrefix(prefixEntry.data.prefix)
  )
    prefix = prefixEntry.data.prefix;
  const projection: MemoryProjection = { notices: new Map(), warnings: [] };
  const visible: Visible[] = [];
  const hidden = new Set<string>();
  const native = branch.findLast((e) => e.type === 'compaction');
  const firstVisible = native ? branch.findIndex((e) => e.id === native.firstKeptEntryId) : 0;
  const seen = new Set<string>();
  const messages = new Map(snapshot.messages.map((m) => [m.entryId, m]));
  const unanswered = new Set<string>();
  let anchor: string | undefined;
  for (const [index, entry] of branch.entries()) {
    const row = messages.get(entry.id);
    if (row) {
      anchor = row.ref;
      seen.add(anchor);
      if (row.archived || index < firstVisible) hidden.add(row.ref);
      visible.push({ messageSeq: index, ref: row.ref, message: row.message });
      if (row.realUser) unanswered.clear();
      for (const id of row.callIds ?? []) unanswered.add(id);
      if (row.resultId) unanswered.delete(row.resultId);
    }
    if (
      prefix.state === 'unfrozen' ||
      index < prefix.since ||
      entry.type !== 'custom' ||
      entry.customType !== 'enso.memory-change' ||
      !anchor
    )
      continue;
    const data: unknown = entry.data;
    if (
      !record(data) ||
      data.version !== 1 ||
      data.messageSeq !== index ||
      !isMemoryChanges(data.memory_change)
    )
      continue;
    const changes = data.memory_change;
    const after = typeof data.after === 'string' ? data.after : anchor;
    if (!seen.has(after) || hidden.has(after)) continue;
    const notices = projection.notices.get(after) ?? [];
    notices.push(renderMemoryChangeNotice(changes));
    projection.notices.set(after, notices);
    visible.push({
      messageSeq: index,
      ref: after,
      message: { role: 'custom' },
      memory_change: changes,
    });
  }
  if (prefix.state === 'frozen') projection.text = prefix.text;
  return { prefix, projection, visible, hidden, unanswered, anchor };
}

/** A preview replays only committed memory. Reading a gauge must never scan for new rules. */
export function committedMemory(
  manager: SessionManager,
  snapshot: SessionContextSnapshot
): MemoryProjection {
  return replayMemory(manager.getBranch(), snapshot).projection;
}

/** Only persisted projection entries count as delivered. A failed measurement, aborted
 * turn, or restricted maintenance request must not acknowledge a newly computed diff. */
export async function memoryCandidate(
  manager: SessionManager,
  snapshot: SessionContextSnapshot,
  load: () => Promise<MemoryResident>
): Promise<MemoryRequestCandidate> {
  const branch = manager.getBranch();
  const leaf = branch.at(-1)?.id;
  const { prefix, projection, visible, hidden, unanswered, anchor } = replayMemory(
    branch,
    snapshot
  );
  let resident: MemoryResident;
  try {
    resident = await load();
  } catch {
    projection.warnings.push('Memory scan unavailable; previous rules retained.');
    if (prefix.state !== 'unfrozen') return { ...projection, commit: () => {} };
    resident = { rules: [], wikis: [], warnings: [], failedRuleRefs: [] };
  }
  if (resident.warnings.length)
    projection.warnings.push(
      `${resident.warnings.length} memory sources unavailable. Do not infer revocation.`
    );
  let freeze: MemoryPrefix | undefined;
  let changes: MemoryChange[] = [];
  if (prefix.state === 'unfrozen') {
    const basis = residentBasis(resident),
      text = renderMemorySnapshot(resident);
    const since = branch.length;
    freeze = text
      ? { state: 'frozen', text, basis, since }
      : { state: 'frozen_empty', basis, since };
    if (text) projection.text = text;
  } else if (!unanswered.size && anchor) {
    const known = foldNotifiedState(prefix.basis, prefix.since, visible, hidden);
    changes = computeMemoryChanges(known, resident, resident.failedRuleRefs);
    if (changes.length) projection.pending = renderMemoryChangeNotice(changes);
  }
  const after = anchor;
  let committed = false;
  return {
    ...projection,
    commit(restricted) {
      if (committed) return;
      if (manager.getBranch()[branch.length - 1]?.id !== leaf) return;
      if (freeze) manager.appendCustomEntry('enso.memory-prefix', { version: 1, prefix: freeze });
      else if (changes.length && !restricted)
        manager.appendCustomEntry('enso.memory-change', {
          version: 1,
          messageSeq: manager.getBranch().length,
          after,
          memory_change: changes,
        });
      committed = true;
    },
  };
}
