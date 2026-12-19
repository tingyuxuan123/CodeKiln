// @vitest-environment happy-dom
import type { StoredEntry } from '@shared/memory/types';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { MemorySideView } from './MemorySideView';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      projects: [{ id: 'proj-1', name: 'Demo', path: 'E:/demo', kind: 'local' }],
    }),
}));

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function entry(patch: Partial<StoredEntry['entry']> & { ref: string }): StoredEntry {
  const { ref, ...rest } = patch;
  return {
    ref,
    content_hash: 'h',
    raw: 'r',
    entry: {
      id: 'id-1',
      kind: 'note',
      scope: 'project',
      status: 'active',
      title: 'Note',
      body: 'Body',
      sources: [],
      created_session: 's1',
      created_at: '2026-12-19T00:00:00Z',
      updated_at: '2026-12-19T00:00:00Z',
      ...rest,
    },
  };
}

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('MemorySideView', () => {
  it('groups proposals, rules/lessons, pending notes, and collapses settled notes', async () => {
    const revokeFn = vi.fn(async () => ({ ok: true as const, ref: 'r1', state: 'invalidated' }));
    const decideFn = vi.fn(async () => ({ ok: true as const, ref: 'p1', state: 'accepted' }));
    const listFn = vi.fn(async ({ scope }: { scope: string }) => {
      if (scope === 'global') {
        return {
          ok: true as const,
          entries: [
            entry({
              ref: 'global:r1',
              id: 'r1',
              scope: 'global',
              kind: 'user_rule',
              title: 'Always use pnpm',
            }),
          ],
          digestedIds: [],
        };
      }
      return {
        ok: true as const,
        entries: [
          entry({ ref: 'project:p1', id: 'p1', kind: 'proposal', title: 'Proposal one' }),
          entry({ ref: 'project:n1', id: 'n1', kind: 'note', title: 'Pending note' }),
          entry({ ref: 'project:n2', id: 'n2', kind: 'note', title: 'Digested note' }),
        ],
        digestedIds: ['n2'],
      };
    });

    vi.stubGlobal('electronAPI', {
      knowledgeMemory: {
        list: listFn,
        search: listFn,
        wikiVersions: vi.fn(async () => ({ ok: true as const, versions: [] })),
        revoke: revokeFn,
        decide: decideFn,
        onChanged: vi.fn(() => () => {}),
      },
    });

    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(<MemorySideView projectId="proj-1" />);
    });
    await flush();

    expect(
      host.querySelector('[data-slot="memory-side-view"]')?.classList.contains('bg-background')
    ).toBe(true);
    expect(host.textContent).toContain('Proposal one');
    expect(host.textContent).toContain('Always use pnpm');
    expect(host.textContent).toContain('Pending note');
    // Settled note starts collapsed
    expect(host.textContent).not.toContain('Digested note');
    expect(host.textContent).toContain('Digested or invalidated notes 1');

    // Expand settled notes
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-slot="settled-notes"] button')?.click();
    });
    expect(host.textContent).toContain('Digested note');

    // Trigger inline Accept and Revoke
    const acceptBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent === 'Accept'
    );
    await act(async () => {
      acceptBtn?.click();
    });
    await flush();
    expect(decideFn).toHaveBeenCalledWith({
      scope: 'project',
      projectId: 'proj-1',
      id: 'p1',
      accept: true,
    });

    const revokeBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent === 'Revoke'
    );
    await act(async () => {
      revokeBtn?.click();
    });
    await flush();
    expect(revokeFn).toHaveBeenCalledWith({
      scope: 'global',
      projectId: undefined,
      id: 'r1',
    });

    await act(async () => {
      root.unmount();
    });
  });
});
