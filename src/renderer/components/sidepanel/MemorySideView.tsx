import type { StoredEntry } from '@shared/memory/types';
import { Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';

const KIND_LABEL: Record<string, string> = {
  user_rule: 'Rule',
  lesson: 'Lesson',
  note: 'Note',
  fact: 'Fact',
  procedure: 'Procedure',
  proposal: 'Proposal',
};

interface ScopedEntry {
  item: StoredEntry;
  scope: 'global' | 'project';
}

interface ScopedWikiPage {
  ref: string;
  title: string;
  summary: string;
  scope: 'global' | 'project';
}

function EntryRow({
  scoped,
  projectId,
  onMutated,
}: {
  scoped: ScopedEntry;
  projectId?: string;
  onMutated: () => void;
}) {
  const { t } = useI18n();
  const { item, scope } = scoped;
  const { entry } = item;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'accept' | 'reject' | 'revoke' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending =
    entry.kind === 'proposal' && entry.status === 'active' && !entry.accepted_as && !entry.rejected;
  const revocable =
    (entry.kind === 'user_rule' || entry.kind === 'lesson') && entry.status === 'active';
  const effectiveProjectId = scope === 'project' ? projectId : undefined;

  const act = async (action: 'accept' | 'reject' | 'revoke') => {
    setBusy(action);
    setError(null);
    try {
      const res =
        action === 'revoke'
          ? await window.electronAPI.knowledgeMemory.revoke({
              scope,
              projectId: effectiveProjectId,
              id: entry.id,
            })
          : await window.electronAPI.knowledgeMemory.decide({
              scope,
              projectId: effectiveProjectId,
              id: entry.id,
              accept: action === 'accept',
            });
      if (!res.ok) setError(res.error);
      else onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-memory-side-entry={entry.id}
      className={cn('rounded-[5px] px-2.5 py-2 transition-colors', pending && 'bg-warning/10')}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center gap-2 text-left text-[calc(12.5rem/14)]"
      >
        <span className="shrink-0 text-[calc(11.5rem/14)] text-muted-foreground">
          {t(KIND_LABEL[entry.kind] ?? entry.kind)}
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            entry.status === 'invalid' ? 'text-muted-foreground line-through' : 'text-foreground/90'
          )}
          title={entry.title}
        >
          {entry.title}
        </span>
        <span className="shrink-0 text-[calc(11rem/14)] text-muted-foreground">
          {scope === 'global' ? t('Global') : t('Project')}
        </span>
      </button>

      {(pending || revocable) && (
        <div className="mt-1.5 flex items-center gap-1.5">
          {pending && (
            <>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void act('accept')}
                className="inline-flex h-6 items-center rounded-[4px] bg-foreground px-2 text-[calc(11rem/14)] font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                {t('Accept')}
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void act('reject')}
                className="inline-flex h-6 items-center rounded-[4px] bg-muted px-2 text-[calc(11rem/14)] text-foreground transition-colors hover:bg-accent disabled:opacity-40"
              >
                {t('Reject')}
              </button>
            </>
          )}
          {revocable && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void act('revoke')}
              className="inline-flex h-6 items-center rounded-[4px] bg-muted px-2 text-[calc(11rem/14)] text-foreground transition-colors hover:bg-accent disabled:opacity-40"
            >
              {t('Revoke')}
            </button>
          )}
        </div>
      )}

      {error && <p className="mt-1 text-[calc(11rem/14)] text-destructive">{error}</p>}

      {open && (
        <div className="mt-2 space-y-1.5 rounded-[5px] bg-muted/45 p-2.5 text-[calc(11.5rem/14)]">
          {entry.quote && (
            <blockquote className="border-brand/60 border-l-2 pl-2 italic text-muted-foreground">
              {entry.quote}
            </blockquote>
          )}
          <p className="whitespace-pre-wrap text-foreground/90">{entry.body}</p>
          <div className="select-text font-mono text-[calc(10.5rem/14)] text-muted-foreground">
            {item.ref}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Minimalist right SidePanel Memory tab modeled directly after ruagent's MemoryTab.
 * Displays both global and active local-project entries with borderless density.
 */
export function MemorySideView({ projectId }: { projectId?: string }) {
  const { t } = useI18n();
  const project = useSettingsStore((s) =>
    projectId ? s.projects.find((entry) => entry.id === projectId) : undefined
  );
  const localProjectId =
    project && project.kind !== 'ssh' && project.kind !== 'scratch' ? project.id : undefined;

  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<ScopedEntry[]>([]);
  const [digestedIds, setDigestedIds] = useState<Set<string>>(new Set());
  const [wikiPages, setWikiPages] = useState<ScopedWikiPage[]>([]);
  const [settledOpen, setSettledOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (searchText?: string) => {
      setLoading(true);
      setError(null);
      try {
        const trimmed = (searchText ?? '').trim();
        const globalReq = trimmed
          ? window.electronAPI.knowledgeMemory.search({ scope: 'global', query: trimmed })
          : window.electronAPI.knowledgeMemory.list({ scope: 'global' });
        const projectReq = localProjectId
          ? trimmed
            ? window.electronAPI.knowledgeMemory.search({
                scope: 'project',
                projectId: localProjectId,
                query: trimmed,
              })
            : window.electronAPI.knowledgeMemory.list({
                scope: 'project',
                projectId: localProjectId,
              })
          : null;
        const wikiReq = localProjectId
          ? window.electronAPI.knowledgeMemory.wikiVersions({
              scope: 'project',
              projectId: localProjectId,
            })
          : null;

        const [globalRes, projectRes, wikiRes] = await Promise.all([
          globalReq,
          projectReq,
          wikiReq,
        ]);
        const merged: ScopedEntry[] = [];
        const digested = new Set<string>();
        if (globalRes.ok) {
          for (const item of globalRes.entries) merged.push({ item, scope: 'global' });
          for (const id of globalRes.digestedIds) digested.add(id);
        } else {
          setError(globalRes.error);
        }
        if (projectRes?.ok) {
          for (const item of projectRes.entries) merged.push({ item, scope: 'project' });
          for (const id of projectRes.digestedIds) digested.add(id);
        }
        setEntries(merged);
        setDigestedIds(digested);

        if (wikiRes?.ok && wikiRes.versions.length > 0) {
          const current =
            wikiRes.versions.find((v) => v.meta.version === wikiRes.current) ?? wikiRes.versions[0];
          setWikiPages(
            current.pages.map((page) => ({
              ref: page.ref,
              title: page.title,
              summary: page.summary,
              scope: 'project',
            }))
          );
        } else {
          setWikiPages([]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [localProjectId]
  );

  useEffect(() => {
    void load(query);
  }, [load, query]);

  useEffect(() => {
    const off = window.electronAPI.knowledgeMemory.onChanged(() => {
      void load(query);
    });
    return () => {
      off();
    };
  }, [load, query]);

  // Reset collapsed settled fold when switching projects.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset intentionally keyed on project change
  useEffect(() => {
    setSettledOpen(false);
  }, [localProjectId]);

  const proposals = useMemo(
    () =>
      entries.filter(
        ({ item }) =>
          item.entry.kind === 'proposal' &&
          item.entry.status === 'active' &&
          !item.entry.accepted_as &&
          !item.entry.rejected
      ),
    [entries]
  );
  const rulesAndLessons = useMemo(
    () =>
      entries.filter(({ item }) => item.entry.kind === 'user_rule' || item.entry.kind === 'lesson'),
    [entries]
  );
  const pendingNotes = useMemo(
    () =>
      entries.filter(
        ({ item }) =>
          item.entry.kind === 'note' &&
          item.entry.status === 'active' &&
          !digestedIds.has(item.entry.id)
      ),
    [entries, digestedIds]
  );
  const settledNotes = useMemo(
    () =>
      entries.filter(
        ({ item }) =>
          item.entry.kind === 'note' &&
          (item.entry.status !== 'active' || digestedIds.has(item.entry.id))
      ),
    [entries, digestedIds]
  );
  const archived = useMemo(
    () =>
      entries.filter(({ item }) => item.entry.kind === 'fact' || item.entry.kind === 'procedure'),
    [entries]
  );

  return (
    <div className="h-full overflow-y-auto bg-background px-2 pb-4" data-slot="memory-side-view">
      <div className="max-w-[560px]">
        <div className="px-1 py-2">
          <div className="flex h-7 items-center gap-1.5 rounded-[5px] bg-muted/60 px-2">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('Search memory…')}
              className="min-w-0 flex-1 bg-transparent text-[calc(12.5rem/14)] outline-none placeholder:text-muted-foreground"
            />
          </div>
        </div>

        {error && <p className="px-2 pb-2 text-[calc(11.5rem/14)] text-destructive">{error}</p>}
        {loading && entries.length === 0 && (
          <p className="px-2 py-4 text-[calc(12rem/14)] text-muted-foreground">{t('Loading…')}</p>
        )}

        {proposals.length > 0 && (
          <section className="mb-3">
            <h3 className="px-2 pb-1 font-medium text-[calc(11.5rem/14)] text-warning-foreground">
              {t('Pending proposals')} {proposals.length}
            </h3>
            <div className="space-y-1">
              {proposals.map((scoped) => (
                <EntryRow
                  key={`${scoped.scope}:${scoped.item.ref}`}
                  scoped={scoped}
                  projectId={localProjectId}
                  onMutated={() => void load(query)}
                />
              ))}
            </div>
          </section>
        )}

        {rulesAndLessons.length > 0 && (
          <section className="mb-3">
            <h3 className="px-2 pb-1 text-[calc(11.5rem/14)] text-muted-foreground">
              {t('Rules & lessons')}
            </h3>
            <div className="space-y-0.5">
              {rulesAndLessons.map((scoped) => (
                <EntryRow
                  key={`${scoped.scope}:${scoped.item.ref}`}
                  scoped={scoped}
                  projectId={localProjectId}
                  onMutated={() => void load(query)}
                />
              ))}
            </div>
          </section>
        )}

        {pendingNotes.length > 0 && (
          <section className="mb-3">
            <h3 className="px-2 pb-1 text-[calc(11.5rem/14)] text-muted-foreground">
              {t('Pending notes')} {pendingNotes.length}
            </h3>
            <div className="space-y-0.5">
              {pendingNotes.map((scoped) => (
                <EntryRow
                  key={`${scoped.scope}:${scoped.item.ref}`}
                  scoped={scoped}
                  projectId={localProjectId}
                  onMutated={() => void load(query)}
                />
              ))}
            </div>
          </section>
        )}

        {settledNotes.length > 0 && (
          <section className="mb-3" data-slot="settled-notes">
            <button
              type="button"
              onClick={() => setSettledOpen((prev) => !prev)}
              className="flex w-full items-center gap-1 px-2 pb-1 text-[calc(11.5rem/14)] text-muted-foreground hover:text-foreground"
            >
              <span>{settledOpen ? '▾' : '▸'}</span>
              <span>
                {t('Digested or invalidated notes')} {settledNotes.length}
              </span>
            </button>
            {settledOpen && (
              <div className="space-y-0.5">
                {settledNotes.map((scoped) => (
                  <EntryRow
                    key={`${scoped.scope}:${scoped.item.ref}`}
                    scoped={scoped}
                    projectId={localProjectId}
                    onMutated={() => void load(query)}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {wikiPages.length > 0 && (
          <section className="mb-3">
            <h3 className="px-2 pb-1 text-[calc(11.5rem/14)] text-muted-foreground">{t('Wiki')}</h3>
            <div className="space-y-0.5">
              {wikiPages.map((page) => (
                <div key={page.ref} className="rounded-[5px] px-2.5 py-1.5">
                  <div className="flex items-center gap-2 text-[calc(12.5rem/14)]">
                    <span className="shrink-0 text-[calc(11.5rem/14)] text-muted-foreground">
                      wiki
                    </span>
                    <span className="min-w-0 flex-1 truncate text-foreground/90">{page.title}</span>
                    <span className="shrink-0 text-[calc(11rem/14)] text-muted-foreground">
                      {t('Project')}
                    </span>
                  </div>
                  {page.summary && (
                    <p className="mt-0.5 line-clamp-2 pl-8 text-[calc(11rem/14)] text-muted-foreground">
                      {page.summary}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {archived.length > 0 && (
          <section className="mb-3">
            <h3 className="px-2 pb-1 text-[calc(11.5rem/14)] text-muted-foreground">
              {t('Archived')}
            </h3>
            <div className="space-y-0.5">
              {archived.map((scoped) => (
                <EntryRow
                  key={`${scoped.scope}:${scoped.item.ref}`}
                  scoped={scoped}
                  projectId={localProjectId}
                  onMutated={() => void load(query)}
                />
              ))}
            </div>
          </section>
        )}

        {!loading && !error && entries.length === 0 && wikiPages.length === 0 && (
          <div className="px-3 py-8 text-center">
            <p className="font-medium text-[calc(12.5rem/14)] text-foreground/85">
              {t('No memory yet')}
            </p>
            <p className="mt-1 text-[calc(11.5rem/14)] text-muted-foreground">
              {t('Rules, notes, wiki pages, and proposals captured by the agent appear here.')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
