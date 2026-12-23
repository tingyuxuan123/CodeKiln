// @vitest-environment happy-dom
import type {
  MemoryCreateRequest,
  MemoryListResult,
  MemoryMutationResult,
  MemoryWikiVersionSummary,
} from '@shared/contextMemoryIpc';
import type { StoredEntry, StoredPage } from '@shared/memory/types';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryWorkspace } from './MemoryWorkspace';

const defaultProjects = [{ id: 'proj-1', name: 'Demo', path: 'E:/demo', kind: 'local' }];
let projects = defaultProjects;

vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      projects,
      dreamModel: null,
      setDreamModel: vi.fn(),
    }),
}));
vi.mock('./DreamingPanel', () => ({
  DreamingPanel: ({ projectId }: { projectId: string | null }) => (
    <div data-slot="mock-dreaming-panel">{projectId ?? 'none'}</div>
  ),
}));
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

describe('MemoryWorkspace creation and scope changes', () => {
  let host: HTMLDivElement;
  let root: Root;
  const created: StoredEntry[] = [];
  const create = vi.fn(async (request: MemoryCreateRequest): Promise<MemoryMutationResult> => {
    const ref = 'memory:project:proj-1:new';
    created.push(makeEntry({ ...request, ref }));
    return { ok: true, ref, state: 'created' };
  });
  const search = vi.fn(
    async (): Promise<MemoryListResult> => ({
      ok: true,
      entries: [],
      digestedIds: [],
    })
  );

  beforeEach(async () => {
    created.length = 0;
    create.mockReset();
    search.mockReset();
    vi.stubGlobal('electronAPI', {
      knowledgeMemory: {
        create,
        search,
        revoke: vi.fn(),
        decide: vi.fn(),
        list: async () => ({ ok: true, entries: [...created], digestedIds: [] }),
        wikiVersions: async () => ({ ok: true, versions: [] }),
        onChanged: () => () => {},
      },
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<MemoryWorkspace />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    projects = defaultProjects;
  });

  function button(label: string) {
    const match = [...document.querySelectorAll('button')].find((el) => el.textContent === label);
    expect(match, `Missing button: ${label}`).toBeDefined();
    return match!;
  }

  async function click(label: string) {
    await act(async () => button(label).click());
  }

  function field(name: string) {
    return document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      name === 'search' ? 'input[type="search"]' : `[role="dialog"] [name="${name}"]`
    )!;
  }

  async function type(name: string, value: string) {
    const el = field(name);
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function choose(current: string, next: string) {
    await click(current);
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent === next
    );
    await act(async () => option!.click());
  }

  it('removes actionable project entries while the new scope is loading', async () => {
    const pending = Promise.withResolvers<MemoryListResult>();
    created.push(entries[0]);
    await click('User rules');
    expect(button('Revoke').disabled).toBe(false);
    vi.spyOn(window.electronAPI.knowledgeMemory, 'list').mockReturnValueOnce(pending.promise);
    await click('Global');
    expect(host.querySelector('[data-memory-entry]')).toBeNull();
    await act(async () => pending.reject(new Error('Cannot read global rules')));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Cannot read global rules');
    expect(host.querySelector('[data-memory-entry]')).toBeNull();
  });

  it.each([
    { tab: 'Notes', action: 'Revoke', method: 'revoke', kind: 'note' },
    { tab: 'Proposals', action: 'Accept', method: 'decide', kind: 'proposal' },
  ] as const)(
    'ignores a late $method refresh from a previous project',
    async ({ tab, action, method, kind }) => {
      projects = [...defaultProjects, { ...defaultProjects[0], id: 'proj-2', name: 'Other' }];
      await act(async () => root.render(<MemoryWorkspace />));
      const api = window.electronAPI.knowledgeMemory;
      const pending = Promise.withResolvers<MemoryMutationResult>();
      vi.mocked(api[method]).mockReturnValueOnce(pending.promise);
      const list = vi.spyOn(api, 'list').mockImplementation(async ({ projectId }) => ({
        ok: true,
        entries: [makeEntry({ kind, title: projectId, ref: `project:${projectId}:id-1` })],
        digestedIds: [],
      }));
      await click(tab);
      await click(action);
      expect(api[method]).toHaveBeenCalledWith({
        scope: 'project',
        projectId: 'proj-1',
        id: 'id-1',
        ...(method === 'decide' && { accept: true }),
      });
      await choose('Demo', 'Other');
      expect(host.querySelector('article h3')?.textContent).toBe('proj-2');
      await act(async () =>
        pending.resolve({ ok: true, ref: 'project:proj-1:id-1', state: 'done' })
      );
      expect(host.querySelector('article h3')?.textContent).toBe('proj-2');
      expect(list).toHaveBeenCalledTimes(2);
    }
  );

  it('isolates errors and pending actions for the same entry id across scopes', async () => {
    const previous = Promise.withResolvers<MemoryMutationResult>();
    const current = Promise.withResolvers<MemoryMutationResult>();
    vi.mocked(window.electronAPI.knowledgeMemory.revoke)
      .mockReturnValueOnce(previous.promise)
      .mockReturnValueOnce(current.promise);
    created.push(entries[0]);
    await click('User rules');
    await click('Revoke');
    created[0] = makeEntry({ kind: 'user_rule', scope: 'global', id: 'r1', ref: 'global:r1' });
    await click('Global');
    expect(button('Revoke').disabled).toBe(false);
    await click('Revoke');
    await act(async () => previous.resolve({ ok: false, error: 'Project error' }));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button('Revoke').disabled).toBe(true);
    await act(async () => current.resolve({ ok: false, error: 'Global error' }));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Global error');
    expect(button('Revoke').disabled).toBe(false);
  });

  it('creates a project rule, clears the filter and ignores a late search result', async () => {
    const previousSearch = Promise.withResolvers<MemoryListResult>();
    search.mockReturnValueOnce(previousSearch.promise);
    await click('Lessons');
    await type('search', 'old query');
    expect(search).toHaveBeenCalledOnce();
    await click('New');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Demo');
    expect(button('User rule')).toBeDefined();
    expect(button('Create').disabled).toBe(true);
    await type('title', '  Run tests  ');
    await type('body', '   ');
    expect(button('Create').disabled).toBe(true);
    await type('body', 'Run pnpm test\nbefore merging.');
    await choose('Main agent and subagents', 'Subagents only');
    await type('applies', '  releases  ');
    await click('Create');
    expect(create.mock.calls[0][0]).toStrictEqual({
      scope: 'project',
      projectId: 'proj-1',
      kind: 'user_rule',
      title: 'Run tests',
      body: 'Run pnpm test\nbefore merging.',
      audience: 'worker',
      applies: 'releases',
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(field('search').value).toBe('');
    expect(button('User rules').getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('article h3')?.textContent).toBe('Run tests');
    await act(async () => previousSearch.resolve({ ok: true, entries: [], digestedIds: [] }));
    expect(host.querySelector('article h3')?.textContent).toBe('Run tests');
  });

  it('defaults to a note on Notes, enforces kind limits and refreshes the same tab', async () => {
    await click('Notes');
    await click('New');
    await type('title', '记'.repeat(41));
    await type('body', 'Remember this');
    expect(button('Create').disabled).toBe(false);
    await choose('Project note', 'User rule');
    expect(button('Create').disabled).toBe(true);
    await type('applies', 'not for notes');
    await choose('User rule', 'Project note');
    expect(field('applies')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Audience');
    await type('title', '记'.repeat(81));
    expect(button('Create').disabled).toBe(true);
    await type('title', 'Project setup');
    await click('Create');
    expect(create.mock.calls[0][0]).toStrictEqual({
      scope: 'project',
      projectId: 'proj-1',
      kind: 'note',
      title: 'Project setup',
      body: 'Remember this',
    });
    expect(host.querySelector('article h3')?.textContent).toBe('Project setup');
  });

  it('shows but disables the note option in Global and never sends a project id', async () => {
    await click('Notes');
    await click('Global');
    await click('New');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'Notes are only available in projects.'
    );
    await click('User rule');
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((el) => el.textContent)).toEqual(['User rule', 'Project note']);
    expect(options[1].getAttribute('aria-disabled')).toBe('true');
    await act(async () => options[1].click());
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    await act(async () => options[0].click());
    await type('title', 'Language');
    await type('body', 'Use Chinese');
    await click('Create');
    expect(create.mock.calls[0][0]).toStrictEqual({
      scope: 'global',
      kind: 'user_rule',
      title: 'Language',
      body: 'Use Chinese',
      audience: 'both',
    });
    expect(host.querySelector('article h3')?.textContent).toBe('Language');
  });

  it('counts title and applies by code point and rejects oversized content', async () => {
    await click('New');
    await type('title', '📌'.repeat(40));
    await type('body', 'a'.repeat(65_536));
    await type('applies', '📍'.repeat(80));
    expect(button('Create').disabled).toBe(false);
    await type('applies', '📍'.repeat(81));
    expect(button('Create').disabled).toBe(true);
    await type('applies', '');
    const oversized = `${'a'.repeat(65_536)}尾`;
    await type('body', oversized);
    expect(field('body').hasAttribute('maxlength')).toBe(false);
    expect(field('body').value).toBe(oversized);
    expect(field('body').getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('65537 / 65536');
    expect(button('Create').disabled).toBe(true);
    await click('Create');
    expect(create).not.toHaveBeenCalled();
    await type('body', oversized.slice(0, -1));
    expect(field('body').getAttribute('aria-invalid')).not.toBe('true');
    expect(button('Create').disabled).toBe(false);
  });

  it('prevents duplicate submissions, keeps failed drafts and resets when reopened', async () => {
    const response = Promise.withResolvers<MemoryMutationResult>();
    create.mockReturnValueOnce(response.promise);
    await click('New');
    await type('title', 'Retry me');
    await type('body', 'Draft content');
    await click('Create');
    expect(button('Creating…').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(true);
    await click('Creating…');
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => response.resolve({ ok: false, error: 'Access denied' }));
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
      'Access denied'
    );
    expect(field('title').value).toBe('Retry me');
    expect(field('body').value).toBe('Draft content');
    expect(button('Create').disabled).toBe(false);
    await click('Cancel');
    await click('New');
    expect(field('title').value).toBe('');
    expect(field('body').value).toBe('');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('does not transfer a draft to a replacement project and disables New without a project', async () => {
    await click('New');
    await type('title', 'Private draft');
    projects = [{ ...defaultProjects[0], id: 'proj-2', name: 'Other' }];
    await act(async () => root.render(<MemoryWorkspace />));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click('New');
    expect(field('title').value).toBe('');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Other');
    projects = [];
    await act(async () => root.render(<MemoryWorkspace />));
    expect(button('New').disabled).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not switch the replacement project’s tab when an earlier submission resolves', async () => {
    const response = Promise.withResolvers<MemoryMutationResult>();
    create.mockReturnValueOnce(response.promise);
    await click('New');
    await type('title', 'First project');
    await type('body', 'Private rule');
    await click('Create');
    projects = [{ ...defaultProjects[0], id: 'proj-2', name: 'Other' }];
    await act(async () => root.render(<MemoryWorkspace />));
    await act(async () =>
      response.resolve({ ok: true, ref: 'project:proj-1:u0001', state: 'created' })
    );
    expect(button('Wiki').getAttribute('aria-selected')).toBe('true');
    expect(create.mock.calls[0][0].projectId).toBe('proj-1');
  });
});
