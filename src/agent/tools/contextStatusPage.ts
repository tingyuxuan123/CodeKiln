import { randomUUID } from 'node:crypto';
import { estimateLocalTokens } from '@shared/contextEngine';
import type { SessionContextSnapshot } from '../contextEngine/ledger';

export interface StatusItem {
  section: string;
  value: unknown;
  target?: 'last_sent' | 'next_preview';
}

interface StatusDocument {
  header: Record<string, unknown>;
  items: StatusItem[];
  legacy?: Record<string, unknown>;
}

interface Continuation {
  query: string;
  revision: string;
  workingRevision: number;
  length: number;
  lastEntry?: string;
  currentGroup?: string;
  header: StatusDocument['header'];
  items: StatusItem[];
  offset: number;
}

function fits(value: unknown) {
  return (
    Buffer.byteLength(JSON.stringify(value)) <= 16 * 1024 && estimateLocalTokens(value) <= 4000
  );
}

// The next call necessarily appends its own tool result and assistant request. Ledger.revision
// ignores those query-only entries; the projected budget, group and end of the last range do not.
// Keep just the selected display records, never the session or provider request. Opaque keys are
// scoped to this tool instance; neither offsets nor snapshot data come from the model.
export function createStatusPager() {
  const pending = new Map<string, Continuation>();

  return (
    current: SessionContextSnapshot,
    query: string,
    cursor: string | undefined,
    build: () => StatusDocument
  ) => {
    let snapshot: Continuation;
    if (cursor) {
      const saved = pending.get(cursor);
      if (
        !saved ||
        saved.query !== query ||
        saved.revision !== current.revision ||
        saved.workingRevision !== current.working.revision ||
        (saved.length > 0 && current.messages[saved.length - 1]?.entryId !== saved.lastEntry) ||
        (saved.length === current.messages.length && saved.currentGroup !== current.currentGroup)
      ) {
        throw new Error('CursorExpired: restart context_status without cursor');
      }
      snapshot = saved;
    } else {
      const { header, items, legacy } = build();
      if (legacy) {
        const small = { ...header, ...legacy, items, next_cursor: null };
        if (fits(small)) return small;
      }
      snapshot = {
        query,
        revision: current.revision,
        workingRevision: current.working.revision,
        length: current.messages.length,
        lastEntry: current.messages.at(-1)?.entryId,
        currentGroup: current.currentGroup,
        header,
        items,
        offset: 0,
      };
    }

    const { header, items, offset } = snapshot;
    const page = { ...header, items: [] as StatusItem[], next_cursor: null as string | null };
    const next = randomUUID();
    for (let i = offset; i < items.length; i++) {
      page.items.push(items[i]);
      page.next_cursor = i + 1 < items.length ? next : null;
      if (!fits(page)) {
        page.items.pop();
        page.next_cursor = next;
        break;
      }
    }
    if ((!page.items.length && items.length) || !fits(page)) {
      throw new Error('BudgetExceeded: required status metadata or one item cannot fit the page');
    }
    if (page.next_cursor) {
      pending.set(next, { ...snapshot, offset: offset + page.items.length });
      if (pending.size > 4) pending.delete(pending.keys().next().value!);
    }
    return page;
  };
}
