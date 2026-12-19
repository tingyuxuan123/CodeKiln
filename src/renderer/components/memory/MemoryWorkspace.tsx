import type { MemoryWikiVersionSummary } from '@shared/contextMemoryIpc';
import type { Kind, Scope, StoredEntry, StoredPage } from '@shared/memory/types';
import { AlertTriangle, ArrowLeft, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';
import { DreamingPanel } from './DreamingPanel';

type MemoryTab = 'wiki' | 'user_rule' | 'lesson' | 'proposal' | 'note' | 'dreaming';

const TAB_ITEMS: Array<{ id: MemoryTab; label: string }> = [
  { id: 'wiki', label: 'Wiki' },
  { id: 'user_rule', label: 'User rules' },
  { id: 'lesson', label: 'Lessons' },
  { id: 'proposal', label: 'Proposals' },
  { id: 'note', label: 'Notes' },
  { id: 'dreaming', label: 'Dreaming' },
];

function entryKindsForTab(tab: MemoryTab): Kind[] {
  switch (tab) {
    case 'user_rule':
      return ['user_rule'];
    case 'lesson':
      return ['lesson'];
    case 'proposal':
      return ['proposal'];
    case 'note':
      return ['note', 'fact', 'procedure'];
    default:
      return [];
  }
}

export function MemoryWorkspace({
  onBack,
  initialProjectId = null,
}: {
  onBack?: () => void;
  initialProjectId?: string | null;
}) {
  const { t } = useI18n();
  const allProjects = useSettingsStore((s) => s.projects);
  const localProjects = useMemo(
    () => allProjects.filter((p) => p.kind !== 'scratch' && p.kind !== 'ssh'),
    [allProjects]
  );

  const [scope, setScope] = useState<Scope>(() =>
    localProjects.length > 0 ? 'project' : 'global'
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(() => {
    if (initialProjectId && localProjects.some((p) => p.id === initialProjectId)) {
      return initialProjectId;
    }
    return localProjects[0]?.id ?? null;
  });
  const [tab, setTab] = useState<MemoryTab>('wiki');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<StoredEntry[]>([]);
  const [digestedIds, setDigestedIds] = useState<string[]>([]);
  const [versions, setVersions] = useState<MemoryWikiVersionSummary[]>([]);
  const [currentVersion, setCurrentVersion] = useState<number | undefined>(undefined);
  const [selectedVersion, setSelectedVersion] = useState<number | undefined>(undefined);
  const [selectedPageRef, setSelectedPageRef] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState<StoredPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedProjectId && localProjects.some((p) => p.id === selectedProjectId)) return;
    setSelectedProjectId(localProjects[0]?.id ?? null);
  }, [localProjects, selectedProjectId]);

  const effectiveProjectId = scope === 'project' ? (selectedProjectId ?? undefined) : undefined;
  const scopeReady = scope === 'global' || Boolean(effectiveProjectId);

  const loadData = useCallback(async () => {
    if (!scopeReady) {
      setEntries([]);
      setDigestedIds([]);
      setVersions([]);
      setCurrentVersion(undefined);
      setSelectedPage(null);
      return;
    }
    if (tab === 'dreaming') return;

    setLoading(true);
    setError(null);
    try {
      if (tab === 'wiki') {
        const res = await window.electronAPI.knowledgeMemory.wikiVersions({
          scope,
          projectId: effectiveProjectId,
        });
        if (!res.ok) {
          setError(res.error);
          setVersions([]);
          setSelectedPage(null);
        } else {
          setVersions(res.versions);
          setCurrentVersion(res.current);
          const nextVer =
            selectedVersion && res.versions.some((v) => v.meta.version === selectedVersion)
              ? selectedVersion
              : (res.current ?? res.versions[0]?.meta.version);
          setSelectedVersion(nextVer);
          const verObj = res.versions.find((v) => v.meta.version === nextVer);
          const nextRef =
            selectedPageRef && verObj?.pages.some((p) => p.ref === selectedPageRef)
              ? selectedPageRef
              : (verObj?.pages[0]?.ref ?? null);
          setSelectedPageRef(nextRef);
        }
      } else {
        const trimmed = query.trim();
        const res = trimmed
          ? await window.electronAPI.knowledgeMemory.search({
              scope,
              projectId: effectiveProjectId,
              query: trimmed,
            })
          : await window.electronAPI.knowledgeMemory.list({
              scope,
              projectId: effectiveProjectId,
            });
        if (!res.ok) {
          setError(res.error);
          setEntries([]);
          setDigestedIds([]);
        } else {
          setEntries(res.entries);
          setDigestedIds(res.digestedIds);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [scopeReady, tab, scope, effectiveProjectId, query, selectedVersion, selectedPageRef]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (tab !== 'wiki' || !selectedPageRef || !selectedVersion) {
      setSelectedPage(null);
      return;
    }
    let cancelled = false;
    void window.electronAPI.knowledgeMemory
      .wikiPage({ ref: selectedPageRef, version: selectedVersion })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) {
          setSelectedPage(res.page);
        } else {
          setError(res.error);
          setSelectedPage(null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [tab, selectedPageRef, selectedVersion]);

  useEffect(() => {
    const unsubscribe = window.electronAPI.knowledgeMemory.onChanged(() => {
      void loadData();
    });
    return () => {
      unsubscribe();
    };
  }, [loadData]);

  const handleRevoke = async (id: string) => {
    if (!scopeReady) return;
    setMutatingId(id);
    setError(null);
    try {
      const res = await window.electronAPI.knowledgeMemory.revoke({
        scope,
        projectId: effectiveProjectId,
        id,
      });
      if (!res.ok) setError(res.error);
      else await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMutatingId(null);
    }
  };

  const handleDecide = async (id: string, accept: boolean) => {
    if (!scopeReady) return;
    setMutatingId(id);
    setError(null);
    try {
      const res = await window.electronAPI.knowledgeMemory.decide({
        scope,
        projectId: effectiveProjectId,
        id,
        accept,
      });
      if (!res.ok) setError(res.error);
      else await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMutatingId(null);
    }
  };

  const digestedSet = useMemo(() => new Set(digestedIds), [digestedIds]);
  const allowedKinds = useMemo(() => entryKindsForTab(tab), [tab]);
  const filteredEntries = useMemo(
    () => entries.filter((item) => allowedKinds.includes(item.entry.kind)),
    [entries, allowedKinds]
  );

  const activeVersion = useMemo(
    () => versions.find((v) => v.meta.version === selectedVersion) ?? versions[0],
    [versions, selectedVersion]
  );

  const projectItems = useMemo(
    () => Object.fromEntries(localProjects.map((p) => [p.id, p.alias?.trim() || p.name])),
    [localProjects]
  );

  const versionItems = useMemo(
    () =>
      Object.fromEntries(
        versions.map((v) => [
          String(v.meta.version),
          `v${v.meta.version}${v.meta.version === currentVersion ? ` (${t('Current')})` : ''}`,
        ])
      ),
    [versions, currentVersion, t]
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        {onBack && (
          <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label={t('Back')}>
            <ArrowLeft className="size-4" />
          </Button>
        )}
        <h1 className="font-semibold text-[calc(14.5rem/14)]">{t('Memory')}</h1>

        <div className="ml-2 inline-flex rounded-[6px] border border-border bg-muted/40 p-0.5">
          {(['project', 'global'] as const).map((nextScope) => (
            <button
              key={nextScope}
              type="button"
              data-memory-scope={nextScope}
              onClick={() => setScope(nextScope)}
              className={cn(
                'rounded-[4px] px-2.5 py-1 text-[calc(11.5rem/14)] font-medium transition-colors',
                scope === nextScope
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {nextScope === 'project' ? t('Project') : t('Global')}
            </button>
          ))}
        </div>

        {scope === 'project' && localProjects.length > 0 && (
          <Select
            items={projectItems}
            value={selectedProjectId ?? ''}
            onValueChange={(value) => setSelectedProjectId(value ? String(value) : null)}
          >
            <SelectTrigger className="w-48" data-slot="memory-project-trigger">
              <SelectValue placeholder={t('Select project')} />
            </SelectTrigger>
            <SelectPopup>
              {localProjects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.alias?.trim() || project.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}

        <div className="relative ml-auto flex min-w-[180px] flex-1 max-w-xs items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
          <Input
            type="search"
            size="sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('Search memory…')}
            className="w-full [&_input]:pl-8"
          />
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => void loadData()}
          disabled={loading || tab === 'dreaming'}
        >
          <RefreshCw className="size-3.5" />
          {t('Refresh')}
        </Button>
      </header>

      <nav className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-4 py-1.5">
        {TAB_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            data-memory-tab={item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              'shrink-0 rounded-[6px] px-2.5 py-1 text-[calc(12rem/14)] font-medium transition-colors',
              tab === item.id
                ? 'bg-selection text-brand'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            )}
          >
            {t(item.label)}
          </button>
        ))}
      </nav>

      <main className="min-h-0 flex-1 overflow-y-auto p-4">
        {error && (
          <div className="mb-3 rounded-[6px] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[calc(12rem/14)] text-destructive">
            {error}
          </div>
        )}

        {tab === 'dreaming' ? (
          scope === 'global' ? (
            <div className="rounded-[8px] border border-border bg-muted/20 p-4 text-[calc(12.5rem/14)] text-muted-foreground">
              {t('Dreaming runs per local project. Switch scope to Project to configure it.')}
            </div>
          ) : (
            <DreamingPanel projectId={selectedProjectId} />
          )
        ) : !scopeReady ? (
          <div className="rounded-[8px] border border-border bg-muted/20 p-4 text-[calc(12.5rem/14)] text-muted-foreground">
            {t('No local projects available. Add a local project or switch to Global scope.')}
          </div>
        ) : tab === 'wiki' ? (
          <div className="flex h-full min-h-[320px] flex-col gap-3">
            {versions.length === 0 ? (
              <div className="rounded-[8px] border border-border bg-muted/20 p-4 text-[calc(12.5rem/14)] text-muted-foreground">
                {loading ? t('Loading…') : t('No wiki versions published yet.')}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3 rounded-[6px] border border-border bg-muted/20 px-3 py-2 text-[calc(12rem/14)]">
                  <span className="font-medium text-muted-foreground">{t('Version')}</span>
                  <Select
                    items={versionItems}
                    value={activeVersion ? String(activeVersion.meta.version) : ''}
                    onValueChange={(value) => {
                      const next = Number(value);
                      if (Number.isFinite(next)) {
                        setSelectedVersion(next);
                        const v = versions.find((item) => item.meta.version === next);
                        setSelectedPageRef(v?.pages[0]?.ref ?? null);
                      }
                    }}
                  >
                    <SelectTrigger className="w-36" data-slot="wiki-version-trigger">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {versions.map((v) => (
                        <SelectItem key={v.meta.version} value={String(v.meta.version)}>
                          {`v${v.meta.version}${v.meta.version === currentVersion ? ` (${t('Current')})` : ''}`}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {activeVersion && (
                    <>
                      <span className="text-muted-foreground">
                        {activeVersion.meta.published_at}
                      </span>
                      <Badge variant="outline" size="sm">
                        {t('Consumed notes')}: {activeVersion.consumedCount}
                      </Badge>
                      {activeVersion.meta.reviewed_head && (
                        <Badge variant="secondary" size="sm">
                          {activeVersion.meta.reviewed_head.ref}@
                          {activeVersion.meta.reviewed_head.oid.slice(0, 7)}
                        </Badge>
                      )}
                    </>
                  )}
                </div>

                <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-[260px_1fr]">
                  <aside className="space-y-1.5 overflow-y-auto rounded-[8px] border border-border bg-muted/15 p-2">
                    {(activeVersion?.pages ?? []).map((page) => (
                      <button
                        key={page.ref}
                        type="button"
                        data-wiki-page={page.slug}
                        onClick={() => setSelectedPageRef(page.ref)}
                        className={cn(
                          'flex w-full flex-col gap-0.5 rounded-[6px] px-2.5 py-2 text-left transition-colors',
                          selectedPageRef === page.ref
                            ? 'bg-selection text-brand'
                            : 'hover:bg-accent'
                        )}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="min-w-0 flex-1 truncate font-medium text-[calc(12rem/14)]">
                            {page.title}
                          </span>
                          {page.listed && (
                            <Badge variant="info" size="sm">
                              {t('Listed')}
                            </Badge>
                          )}
                        </div>
                        <p className="line-clamp-2 text-[calc(11rem/14)] text-muted-foreground">
                          {page.summary}
                        </p>
                      </button>
                    ))}
                  </aside>

                  <article className="space-y-3 overflow-y-auto rounded-[8px] border border-border bg-background p-4">
                    {!selectedPage ? (
                      <p className="text-muted-foreground text-[calc(12rem/14)]">
                        {t('Select a wiki page to view its contents.')}
                      </p>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="font-semibold text-[calc(15rem/14)]">
                            {selectedPage.header.title}
                          </h2>
                          {selectedPage.header.listed && (
                            <Badge variant="info" size="sm">
                              {t('Listed')}
                            </Badge>
                          )}
                          <code className="text-[calc(11rem/14)] text-muted-foreground">
                            {selectedPage.ref}
                          </code>
                        </div>

                        {selectedPage.staleSources.length > 0 && (
                          <div
                            className="space-y-1 rounded-[6px] border border-warning/40 bg-warning/10 p-3 text-[calc(12rem/14)] text-warning-foreground"
                            data-slot="wiki-stale-warning"
                          >
                            <div className="flex items-center gap-1.5 font-medium">
                              <AlertTriangle className="size-4 shrink-0" />
                              {t('Stale source warning')}
                            </div>
                            <ul className="list-disc pl-5 text-[calc(11.5rem/14)]">
                              {selectedPage.staleSources.map((stale) => (
                                <li key={`${stale.ref}:${stale.reason}`}>
                                  <code>{stale.ref}</code> — {stale.reason}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {selectedPage.header.sources.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[calc(11rem/14)] text-muted-foreground">
                              {t('Sources')}:
                            </span>
                            {selectedPage.header.sources.map((src) => (
                              <Badge key={src} variant="outline" size="sm">
                                {src}
                              </Badge>
                            ))}
                          </div>
                        )}

                        <pre className="whitespace-pre-wrap rounded-[6px] border border-border bg-muted/20 p-3 font-sans text-[calc(12.5rem/14)] leading-relaxed text-foreground">
                          {selectedPage.body}
                        </pre>
                      </>
                    )}
                  </article>
                </div>
              </>
            )}
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="rounded-[8px] border border-border bg-muted/20 p-4 text-[calc(12.5rem/14)] text-muted-foreground">
            {loading ? t('Loading…') : t('No matching memory entries.')}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredEntries.map((item) => {
              const { entry } = item;
              const isDigested = entry.kind === 'note' && digestedSet.has(entry.id);
              const isPendingProposal =
                entry.kind === 'proposal' &&
                entry.status === 'active' &&
                !entry.accepted_as &&
                !entry.rejected;
              const busy = mutatingId === entry.id;

              return (
                <article
                  key={item.ref}
                  data-memory-entry={entry.id}
                  className="space-y-2 rounded-[8px] border border-border bg-background p-3.5 text-[calc(12rem/14)]"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="font-semibold text-[calc(13rem/14)] text-foreground">
                          {entry.title}
                        </h3>
                        <Badge
                          variant={
                            entry.status === 'invalid'
                              ? 'outline'
                              : isDigested
                                ? 'secondary'
                                : 'success'
                          }
                          size="sm"
                        >
                          {entry.status === 'invalid'
                            ? t('Invalid')
                            : isDigested
                              ? t('Digested')
                              : t('Active')}
                        </Badge>
                        {entry.accepted_as && (
                          <Badge variant="info" size="sm">
                            {t('Accepted')}: {entry.accepted_as}
                          </Badge>
                        )}
                        {entry.rejected && (
                          <Badge variant="error" size="sm">
                            {t('Rejected')}
                          </Badge>
                        )}
                      </div>
                      <code className="text-[calc(10.5rem/14)] text-muted-foreground">
                        {item.ref}
                      </code>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {isPendingProposal && (
                        <>
                          <Button
                            size="xs"
                            disabled={busy}
                            onClick={() => void handleDecide(entry.id, true)}
                          >
                            {t('Accept')}
                          </Button>
                          <Button
                            variant="destructive-outline"
                            size="xs"
                            disabled={busy}
                            onClick={() => void handleDecide(entry.id, false)}
                          >
                            {t('Reject')}
                          </Button>
                        </>
                      )}
                      {entry.status === 'active' && !isPendingProposal && (
                        <Button
                          variant="destructive-outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleRevoke(entry.id)}
                        >
                          {t('Revoke')}
                        </Button>
                      )}
                    </div>
                  </div>

                  {entry.quote && (
                    <blockquote className="border-l-2 border-border pl-3 italic text-muted-foreground">
                      {entry.quote}
                    </blockquote>
                  )}

                  <div className="flex flex-wrap items-center gap-2 text-[calc(11rem/14)] text-muted-foreground">
                    {entry.applies && (
                      <span>
                        {t('Applies')}: {entry.applies}
                      </span>
                    )}
                    {entry.audience && (
                      <Badge variant="outline" size="sm">
                        {t('Audience')}: {entry.audience}
                      </Badge>
                    )}
                    {entry.backends && entry.backends.length > 0 && (
                      <Badge variant="outline" size="sm">
                        {t('Backends')}: {entry.backends.join(', ')}
                      </Badge>
                    )}
                  </div>

                  {entry.evidence && entry.evidence.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[calc(11rem/14)] text-muted-foreground">
                        {t('Evidence')}:
                      </span>
                      {entry.evidence.map((ev) => (
                        <Badge key={ev} variant="secondary" size="sm">
                          {ev}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {entry.sources.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[calc(11rem/14)] text-muted-foreground">
                        {t('Sources')}:
                      </span>
                      {entry.sources.map((src) => (
                        <Badge key={src} variant="outline" size="sm">
                          {src}
                        </Badge>
                      ))}
                    </div>
                  )}

                  <pre className="whitespace-pre-wrap rounded-[6px] border border-border bg-muted/20 p-2.5 font-sans text-[calc(12rem/14)] leading-relaxed text-foreground">
                    {entry.body}
                  </pre>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
