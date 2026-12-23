import type { MemoryWikiVersionSummary } from '@shared/contextMemoryIpc';
import type { Kind, Scope, StoredEntry, StoredPage } from '@shared/memory/types';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  GitPullRequestDraft,
  Lightbulb,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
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
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';
import { DreamingPanel } from './DreamingPanel';
import { MemoryCreateDialog } from './MemoryCreateDialog';

type MemoryTab = 'wiki' | 'user_rule' | 'lesson' | 'proposal' | 'note' | 'dreaming';

const TAB_ITEMS: Array<{ id: MemoryTab; label: string; icon: typeof BookOpen }> = [
  { id: 'wiki', label: 'Wiki', icon: BookOpen },
  { id: 'user_rule', label: 'User rules', icon: ShieldCheck },
  { id: 'lesson', label: 'Lessons', icon: Lightbulb },
  { id: 'proposal', label: 'Proposals', icon: GitPullRequestDraft },
  { id: 'note', label: 'Notes', icon: StickyNote },
  { id: 'dreaming', label: 'Dreaming', icon: Sparkles },
];

const WIKI_REMARK_PLUGINS = [remarkGfm];

const WIKI_MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mt-5 mb-2 font-semibold text-[calc(18rem/14)] tracking-tight text-foreground first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-5 mb-2 border-line border-b pb-1.5 font-semibold text-[calc(15.5rem/14)] tracking-tight text-foreground first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-4 mb-1.5 font-semibold text-[calc(13.5rem/14)] text-foreground first:mt-0">
      {children}
    </h3>
  ),
  p: ({ children }) => (
    <p className="my-2 text-[calc(13rem/14)] leading-relaxed text-foreground/90 first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-1 pl-5 text-[calc(13rem/14)] leading-relaxed text-foreground/90">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 list-decimal space-y-1 pl-5 text-[calc(13rem/14)] leading-relaxed text-foreground/90">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-0.5">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-3 rounded-r-lg border-brand/50 border-l-2 bg-muted/40 px-3.5 py-2 text-[calc(12.5rem/14)] text-foreground/85">
      {children}
    </blockquote>
  ),
  code: ({ className, children }) => {
    const isBlock = Boolean(className?.includes('language-'));
    if (isBlock) {
      return <code className={cn('font-mono text-[calc(12rem/14)]', className)}>{children}</code>;
    }
    return (
      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[calc(11.5rem/14)] text-foreground">
        {children}
      </code>
    );
  },
  pre: ({ children }) => (
    <pre className="my-3 overflow-x-auto rounded-lg border border-line bg-muted/45 p-3.5 font-mono text-[calc(12rem/14)] leading-relaxed text-foreground">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-left text-[calc(12.5rem/14)]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-line border-b bg-muted/50 px-3 py-2 font-medium text-foreground">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-line/70 border-b px-3 py-2 text-foreground/90 last:border-b-0">
      {children}
    </td>
  ),
  hr: () => <hr className="my-4 border-line" />,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-brand underline underline-offset-4 hover:opacity-85"
    >
      {children}
    </a>
  ),
};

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

function StatusDot({ tone, label }: { tone: 'active' | 'digested' | 'invalid'; label: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 font-medium text-[calc(11.5rem/14)]',
        tone === 'active' && 'text-success',
        tone === 'digested' && 'text-info',
        tone === 'invalid' && 'text-muted-foreground'
      )}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      <span>{label}</span>
    </span>
  );
}

function EmptyState({
  icon: Icon,
  message,
  action,
}: {
  icon: typeof BookOpen;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-line border-dashed bg-card/40 px-6 py-12 text-center">
      <div className="mb-3 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <Icon className="size-5" aria-hidden />
      </div>
      <p className="max-w-sm text-[calc(13rem/14)] text-muted-foreground">{message}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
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
  const [dreamRefreshNonce, setDreamRefreshNonce] = useState(0);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestLoad = useRef(0);

  useEffect(() => {
    if (selectedProjectId && localProjects.some((p) => p.id === selectedProjectId)) return;
    setSelectedProjectId(localProjects[0]?.id ?? null);
  }, [localProjects, selectedProjectId]);

  const effectiveProjectId = scope === 'project' ? (selectedProjectId ?? undefined) : undefined;
  const scopeReady = scope === 'global' || Boolean(effectiveProjectId);
  const target = useMemo(
    () => ({ scope, projectId: effectiveProjectId }),
    [scope, effectiveProjectId]
  );
  const activeTarget = useRef<typeof target | null>(null);

  // 条目 ID 只在各自的作用域内唯一。切换时先移除旧操作入口，再允许新作用域刷新。
  useLayoutEffect(() => {
    activeTarget.current = target;
    setEntries([]);
    setDigestedIds([]);
    setMutatingId(null);
    setError(null);
    return () => {
      activeTarget.current = null;
      latestLoad.current += 1;
    };
  }, [target]);

  const loadData = useCallback(async () => {
    if (activeTarget.current !== target) return;
    // 创建后会清空筛选并重新拉取，旧搜索或变更通知的慢回包不能覆盖新列表。
    const load = ++latestLoad.current;
    if (!scopeReady || tab === 'dreaming') setLoading(false);
    if (!scopeReady) {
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
        const res = await window.electronAPI.knowledgeMemory.wikiVersions(target);
        if (load !== latestLoad.current) return;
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
          ? await window.electronAPI.knowledgeMemory.search({ ...target, query: trimmed })
          : await window.electronAPI.knowledgeMemory.list(target);
        if (load !== latestLoad.current) return;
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
      if (load !== latestLoad.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (load === latestLoad.current) setLoading(false);
    }
  }, [scopeReady, tab, target, query, selectedVersion, selectedPageRef]);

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
      if (activeTarget.current !== target) return;
      if (!res.ok) setError(res.error);
      else await loadData();
    } catch (err) {
      if (activeTarget.current !== target) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (activeTarget.current === target) setMutatingId(null);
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
      if (activeTarget.current !== target) return;
      if (!res.ok) setError(res.error);
      else await loadData();
    } catch (err) {
      if (activeTarget.current !== target) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (activeTarget.current === target) setMutatingId(null);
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

  const visibleWikiPages = useMemo(() => {
    const pages = activeVersion?.pages ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return pages;
    return pages.filter((p) =>
      `${p.title}\n${p.summary}\n${p.slug}\n${p.ref}`.toLowerCase().includes(q)
    );
  }, [activeVersion?.pages, query]);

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

  const activeTabMeta = TAB_ITEMS.find((item) => item.id === tab) ?? TAB_ITEMS[0];

  return (
    <main
      data-slot="memory-workspace"
      className="relative @container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-panel text-foreground"
    >
      {/* 标题与作用域切换固定在顶部，匹配 ExtensionsPage 的主工作区节奏 */}
      <div data-slot="memory-header" className="shrink-0 bg-panel pt-5 pb-3">
        <div className="mx-auto w-full max-w-[1016px] px-5 sm:px-8">
          <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div className="flex min-w-0 items-center gap-2">
              {onBack && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-ml-1.5 text-muted-foreground"
                  onClick={onBack}
                  aria-label={t('Back to conversation')}
                  title={t('Back to conversation')}
                >
                  <ArrowLeft />
                </Button>
              )}
              <h1 className="font-semibold text-[calc(26rem/14)] tracking-tight">{t('Memory')}</h1>
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {scope === 'project' && localProjects.length > 0 && (
                <Select
                  items={projectItems}
                  value={selectedProjectId ?? ''}
                  onValueChange={(value) => setSelectedProjectId(value ? String(value) : null)}
                >
                  <SelectTrigger className="w-44" data-slot="memory-project-trigger">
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

              <Tabs
                value={scope}
                onValueChange={(value) => {
                  if (value === 'project' || value === 'global') setScope(value);
                }}
              >
                <TabsList aria-label={t('Memory')}>
                  <TabsTab value="project" data-memory-scope="project">
                    {t('Project')}
                  </TabsTab>
                  <TabsTab value="global" data-memory-scope="global">
                    {t('Global')}
                  </TabsTab>
                </TabsList>
              </Tabs>

              <MemoryCreateDialog
                key={`${scope}:${effectiveProjectId ?? ''}`}
                disabled={!scopeReady}
                scope={scope}
                projectId={effectiveProjectId}
                projectName={effectiveProjectId ? projectItems[effectiveProjectId] : undefined}
                initialKind={scope === 'project' && tab === 'note' ? 'note' : 'user_rule'}
                onCreated={(kind) => {
                  setQuery('');
                  setTab(kind);
                  if (tab === kind && !query) void loadData();
                }}
              />

              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => {
                  if (tab === 'dreaming') setDreamRefreshNonce((n) => n + 1);
                  else void loadData();
                }}
                disabled={loading}
                aria-label={t('Refresh')}
                title={t('Refresh')}
              >
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
              </Button>
            </div>
          </header>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto w-full max-w-[1016px] space-y-5 px-5 pt-2 pb-10 sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs
              value={tab}
              onValueChange={(value) => {
                if (TAB_ITEMS.some((item) => item.id === value)) setTab(value as MemoryTab);
              }}
              className="min-w-0 max-w-full overflow-x-auto"
            >
              <TabsList aria-label={t('Memory')}>
                {TAB_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <TabsTab key={item.id} value={item.id} data-memory-tab={item.id}>
                      <Icon className="size-3.5" aria-hidden />
                      {t(item.label)}
                    </TabsTab>
                  );
                })}
              </TabsList>
            </Tabs>

            {tab !== 'dreaming' && (
              <div className="relative min-w-[180px] max-w-[260px] flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="search"
                  size="sm"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('Search memory…')}
                  className="bg-muted/60 [&_input]:pr-8 [&_input]:pl-8"
                />
                {query && (
                  <button
                    type="button"
                    aria-label={t('Clear search')}
                    className="absolute inset-y-0 right-1 flex w-7 items-center justify-center text-muted-foreground hover:text-foreground"
                    onClick={() => setQuery('')}
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-[calc(12.5rem/14)] text-destructive"
            >
              {error}
            </div>
          )}

          {tab === 'dreaming' ? (
            scope === 'global' ? (
              <EmptyState
                icon={Sparkles}
                message={t(
                  'Dreaming runs per local project. Switch scope to Project to configure it.'
                )}
              />
            ) : (
              <DreamingPanel projectId={selectedProjectId} refreshNonce={dreamRefreshNonce} />
            )
          ) : !scopeReady ? (
            <EmptyState
              icon={BookOpen}
              message={t(
                'No local projects available. Add a local project or switch to Global scope.'
              )}
            />
          ) : tab === 'wiki' ? (
            versions.length === 0 ? (
              <EmptyState
                icon={BookOpen}
                message={loading ? t('Loading…') : t('No wiki versions published yet.')}
                action={
                  !loading && scope === 'project' ? (
                    <Button variant="outline" size="sm" onClick={() => setTab('dreaming')}>
                      <Sparkles className="size-3.5" />
                      {t('Go to Dreaming')}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/40 px-4 py-2.5 text-[calc(12rem/14)]">
                  <div className="flex flex-wrap items-center gap-2.5">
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
                      <span className="text-[calc(11.5rem/14)] text-muted-foreground tabular-nums">
                        {activeVersion.meta.published_at}
                      </span>
                    )}
                  </div>
                  {activeVersion && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" size="sm">
                        {t('Consumed notes')}: {activeVersion.consumedCount}
                      </Badge>
                      {activeVersion.meta.reviewed_head && (
                        <Badge variant="secondary" size="sm" className="font-mono">
                          {activeVersion.meta.reviewed_head.ref}@
                          {activeVersion.meta.reviewed_head.oid.slice(0, 7)}
                        </Badge>
                      )}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 items-start gap-4 @min-[760px]:grid-cols-[248px_1fr]">
                  <aside className="space-y-1 rounded-lg bg-muted/35 p-2">
                    {visibleWikiPages.length === 0 ? (
                      <p className="px-2.5 py-4 text-center text-[calc(12rem/14)] text-muted-foreground">
                        {t('No matching wiki pages.')}
                      </p>
                    ) : (
                      visibleWikiPages.map((page) => {
                        const active = selectedPageRef === page.ref;
                        return (
                          <button
                            key={page.ref}
                            type="button"
                            data-wiki-page={page.slug}
                            onClick={() => setSelectedPageRef(page.ref)}
                            className={cn(
                              'flex w-full flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors',
                              active
                                ? 'bg-selection text-foreground shadow-[inset_0_0_0_1px_var(--selection-border)]'
                                : 'hover:bg-accent/70'
                            )}
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="min-w-0 flex-1 truncate font-medium text-[calc(12.5rem/14)]">
                                {page.title}
                              </span>
                              {page.listed && (
                                <Badge variant="info" size="sm">
                                  {t('Listed in TOC')}
                                </Badge>
                              )}
                            </div>
                            {page.summary && (
                              <p className="line-clamp-2 text-[calc(11.5rem/14)] text-muted-foreground">
                                {page.summary}
                              </p>
                            )}
                          </button>
                        );
                      })
                    )}
                  </aside>

                  <article className="min-w-0 space-y-4 rounded-lg bg-muted/25 p-5 sm:p-6">
                    {!selectedPage ? (
                      <p className="text-[calc(12.5rem/14)] text-muted-foreground">
                        {t('Select a wiki page to view its contents.')}
                      </p>
                    ) : (
                      <>
                        <div className="space-y-1 border-line border-b pb-3.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <h2 className="font-semibold text-[calc(18rem/14)] tracking-tight">
                              {selectedPage.header.title}
                            </h2>
                            {selectedPage.header.listed && (
                              <Badge variant="info" size="sm">
                                {t('Listed in TOC')}
                              </Badge>
                            )}
                          </div>
                          <code className="block font-mono text-[calc(11rem/14)] text-muted-foreground">
                            {selectedPage.ref}
                          </code>
                        </div>

                        {selectedPage.staleSources.length > 0 && (
                          <div
                            className="space-y-1.5 rounded-lg border border-warning/35 bg-warning/10 px-3.5 py-2.5 text-[calc(12rem/14)] text-warning-foreground"
                            data-slot="wiki-stale-warning"
                          >
                            <div className="flex items-center gap-1.5 font-medium">
                              <AlertTriangle className="size-4 shrink-0" />
                              {t('Stale source warning')}
                            </div>
                            <ul className="list-disc space-y-0.5 pl-5 text-[calc(11.5rem/14)]">
                              {selectedPage.staleSources.map((stale) => (
                                <li key={`${stale.ref}:${stale.reason}`}>
                                  <code className="font-mono">{stale.ref}</code> — {stale.reason}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className="min-w-0">
                          <ReactMarkdown
                            remarkPlugins={WIKI_REMARK_PLUGINS}
                            components={WIKI_MARKDOWN_COMPONENTS}
                          >
                            {selectedPage.body}
                          </ReactMarkdown>
                        </div>

                        {selectedPage.header.sources.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 border-line border-t pt-3">
                            <span className="text-[calc(11rem/14)] text-muted-foreground">
                              {t('Sources')}:
                            </span>
                            {selectedPage.header.sources.map((src) => (
                              <Badge key={src} variant="outline" size="sm" className="font-mono">
                                {src}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </article>
                </div>
              </div>
            )
          ) : filteredEntries.length === 0 ? (
            <EmptyState
              icon={activeTabMeta.icon}
              message={loading ? t('Loading…') : t('No matching memory entries.')}
            />
          ) : (
            <div className="divide-y divide-line overflow-hidden rounded-lg bg-muted/35">
              {filteredEntries.map((item) => {
                const { entry } = item;
                const isDigested = entry.kind === 'note' && digestedSet.has(entry.id);
                const isPendingProposal =
                  entry.kind === 'proposal' &&
                  entry.status === 'active' &&
                  !entry.accepted_as &&
                  !entry.rejected;
                const busy = mutatingId === entry.id;
                const statusTone =
                  entry.status === 'invalid' ? 'invalid' : isDigested ? 'digested' : 'active';
                const statusLabel =
                  entry.status === 'invalid'
                    ? t('Invalid')
                    : isDigested
                      ? t('Digested')
                      : t('In effect');

                return (
                  <article
                    key={item.ref}
                    data-memory-entry={entry.id}
                    className="space-y-2.5 p-4 transition-colors hover:bg-muted/50 sm:px-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold text-[calc(14rem/14)] text-foreground">
                            {entry.title}
                          </h3>
                          <StatusDot tone={statusTone} label={statusLabel} />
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
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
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
                      <blockquote className="rounded-r-lg border-brand/60 border-l-2 bg-muted/40 px-3.5 py-2 text-[calc(12.5rem/14)] italic text-foreground/85">
                        {entry.quote}
                      </blockquote>
                    )}

                    <p className="whitespace-pre-wrap text-[calc(13rem/14)] leading-relaxed text-foreground/90">
                      {entry.body}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-line/70 border-t pt-2.5 text-[calc(11.5rem/14)] text-muted-foreground">
                      <code className="font-mono text-[calc(11rem/14)]">{item.ref}</code>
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
                      {entry.evidence && entry.evidence.length > 0 && (
                        <span className="inline-flex flex-wrap items-center gap-1">
                          <span>{t('Evidence')}:</span>
                          {entry.evidence.map((ev) => (
                            <Badge key={ev} variant="secondary" size="sm" className="font-mono">
                              {ev}
                            </Badge>
                          ))}
                        </span>
                      )}
                      {entry.sources.length > 0 && (
                        <span className="inline-flex flex-wrap items-center gap-1">
                          <span>{t('Sources')}:</span>
                          {entry.sources.map((src) => (
                            <Badge key={src} variant="outline" size="sm" className="font-mono">
                              {src}
                            </Badge>
                          ))}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
