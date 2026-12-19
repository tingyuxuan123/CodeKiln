// @vitest-environment happy-dom
import type { MemoryWikiVersionSummary } from '@shared/contextMemoryIpc';
import type { StoredEntry, StoredPage } from '@shared/memory/types';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { MemoryWorkspace } from './MemoryWorkspace';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      projects: [{ id: 'proj-1', name: 'Demo', path: 'E:/demo', kind: 'local' }],
      dreamModel: null,
      setDreamModel: vi.fn(),
    }),
}));
vi.mock('./DreamingPanel', () => ({
  DreamingPanel: ({ projectId }: { projectId: string | null }) => (
    <div data-slot="mock-dreaming-panel">{projectId ?? 'none'}</div>
  ),
}));
vi.mock('@/components/ui/select', () => {
  const Wrap = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: Wrap,
    SelectTrigger: Wrap,
    SelectValue: () => null,
    SelectPopup: Wrap,
    SelectItem: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  };
});

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const versions: MemoryWikiVersionSummary[] = [
  {
    meta: {
      version: 2,
      content_version: 'cv2',
      origin: 'dream',
      run_id: 'run-2',
      manifest_revision: 1,
      summary: 'Summary v2',
      published_at: '2026-12-19T09:00:00Z',
    },
    consumedCount: 1,
    pages: [
      {
        ref: 'wiki:project:proj-1:architecture',
        slug: 'architecture',
        title: 'Architecture',
        summary: 'System layout',
        listed: true,
        sources: ['memory:project:proj-1:n0001'],
      },
    ],
  },
];

const samplePage: StoredPage = {
  ref: 'wiki:project:proj-1:architecture',
  slug: 'architecture',
  header: {
    title: 'Architecture',
    summary: 'System layout',
    listed: true,
    sources: ['memory:project:proj-1:n0001'],
  },
  body: 'Main owns authority.',
  raw: 'Main owns authority.',
  content_hash: 'h1',
  staleSources: [{ ref: 'memory:project:proj-1:n0001', reason: 'hash changed' }],
};

function makeEntry(overrides: Partial<StoredEntry['entry']> & { ref: string }): StoredEntry {
  const { ref, ...entryPatch } = overrides;
  return {
    ref,
    content_hash: 'h',
    raw: 'r',
    entry: {
      id: 'id-1',
      kind: 'note',
      scope: 'project',
      status: 'active',
      title: 'Entry title',
      body: 'Entry body',
      sources: ['m00001'],
      created_session: 's1',
      created_at: '2026-12-19T00:00:00Z',
      updated_at: '2026-12-19T00:00:00Z',
      ...entryPatch,
    },
  };
}

const entries: StoredEntry[] = [
  makeEntry({
    ref: 'memory:project:proj-1:r1',
    id: 'r1',
    kind: 'user_rule',
    title: 'Use pnpm',
    quote: 'Always run pnpm',
    applies: 'repo',
  }),
  makeEntry({
    ref: 'memory:project:proj-1:l1',
    id: 'l1',
    kind: 'lesson',
    title: 'Avoid rg on Windows',
    audience: 'worker',
    backends: ['win32'],
  }),
  makeEntry({
    ref: 'memory:project:proj-1:p1',
    id: 'p1',
    kind: 'proposal',
    title: 'Adopt strict IPC',
    evidence: ['m00002'],
  }),
  makeEntry({
    ref: 'memory:project:proj-1:n0001',
    id: 'n0001',
    kind: 'note',
    title: 'Digested note',
  }),
];

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('MemoryWorkspace', () => {
  it('renders wiki stale warnings, switches tabs, shows digested badge, revokes and decides proposals', async () => {
    const revokeFn = vi.fn(async () => ({
      ok: true as const,
      ref: 'memory:project:proj-1:r1',
      state: 'invalidated',
    }));
    const decideFn = vi.fn(async () => ({
      ok: true as const,
      ref: 'memory:project:proj-1:p1',
      state: 'accepted',
      lessonRef: 'memory:project:proj-1:l2',
    }));
    const off = vi.fn();

    vi.stubGlobal('electronAPI', {
      knowledgeMemory: {
        wikiVersions: vi.fn(async () => ({ ok: true as const, current: 2, versions })),
        wikiPage: vi.fn(async () => ({ ok: true as const, page: samplePage })),
        list: vi.fn(async () => ({
          ok: true as const,
          entries,
          digestedIds: ['n0001'],
        })),
        search: vi.fn(async () => ({ ok: true as const, entries, digestedIds: ['n0001'] })),
        show: vi.fn(),
        revoke: revokeFn,
        decide: decideFn,
        onChanged: vi.fn(() => off),
      },
    });

    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(<MemoryWorkspace initialProjectId="proj-1" />);
    });
    await flush();

    // Wiki tab with stale warning
    expect(host.querySelector('[data-slot="wiki-stale-warning"]')?.textContent).toContain(
      'hash changed'
    );
    expect(host.textContent).toContain('Main owns authority.');

    // User rules tab + Revoke
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-memory-tab="user_rule"]')?.click();
    });
    await flush();
    expect(host.textContent).toContain('Always run pnpm');
    const revokeBtn = Array.from(host.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'Revoke'
    );
    await act(async () => {
      revokeBtn?.click();
    });
    await flush();
    expect(revokeFn).toHaveBeenCalledWith({
      scope: 'project',
      projectId: 'proj-1',
      id: 'r1',
    });

    // Lessons tab
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-memory-tab="lesson"]')?.click();
    });
    await flush();
    expect(host.textContent).toContain('Avoid rg on Windows');
    expect(host.textContent).toContain('worker');

    // Proposals tab + Accept
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-memory-tab="proposal"]')?.click();
    });
    await flush();
    expect(host.textContent).toContain('Adopt strict IPC');
    const acceptBtn = Array.from(host.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'Accept'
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

    // Notes tab with Digested badge
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-memory-tab="note"]')?.click();
    });
    await flush();
    expect(host.textContent).toContain('Digested note');
    expect(host.textContent).toContain('Digested');

    // Dreaming tab
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-memory-tab="dreaming"]')?.click();
    });
    await flush();
    expect(host.querySelector('[data-slot="mock-dreaming-panel"]')?.textContent).toBe('proj-1');

    await act(async () => {
      root.unmount();
    });
    expect(off).toHaveBeenCalled();
  });
});
