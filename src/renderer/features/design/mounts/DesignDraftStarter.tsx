import { useTranslation } from '@vetta-org/plugin-sdk';
import { Check, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  designSystemCategoryLabel,
  designSystemTagline,
  refreshDesignCatalog,
  useCatalogState,
} from '../vetta/src/design-systems/index';
import type { DesignSystem } from '../vetta/src/design-systems/types';
import { DesignSystemDemo, designSystemDemoHtml } from '../vetta/src/gallery/DesignSystemDemo';
import { StyleCover } from '../vetta/src/gallery/StyleCover';
import { getPluginCtx } from '../vetta/src/plugin-context';

const PAGE_SIZE = 4;
const PREVIEW_DWELL_MS = 150;
const PAGE_CONTROL =
  'grid size-7 place-items-center rounded-md outline-none enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-30';

interface DesignDraftStarterProps {
  selectedId: string | null;
  disabled?: boolean;
  onSelect(id: string | null): void;
}

function matches(
  system: DesignSystem,
  needle: string,
  locale: string | undefined,
  t: (key: string) => string
) {
  return [
    system.name,
    designSystemTagline(system, locale, t),
    designSystemCategoryLabel(system, t),
    system.blurb,
  ]
    .join(' ')
    .toLowerCase()
    .includes(needle);
}

/** One actual sample, not one live DOM per style row. Catalog HTML uses the existing sandbox. */
function StyleSample({ system }: { system: DesignSystem }) {
  const { t, locale } = useTranslation();
  const demo = designSystemDemoHtml(system);
  return (
    <figure className="m-0 min-w-0" data-design-style-sample={system.id}>
      <div className="relative aspect-[8/5] overflow-hidden rounded-xl bg-secondary ring-1 ring-border">
        {demo ? (
          <DesignSystemDemo
            key={`${system.id}:${system.version ?? ''}`}
            system={system}
            active={false}
            placeholder={false}
            className="h-full"
          />
        ) : (
          <StyleCover system={system} />
        )}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="font-semibold text-sm text-foreground">{system.name}</p>
          <p className="mt-1 text-muted-foreground text-xs">
            {designSystemTagline(system, locale, t)}
          </p>
        </div>
        <span className="text-muted-foreground text-xs">
          {t(demo ? 'newSession.styles.sample' : 'newSession.styles.appearance')}
        </span>
      </figcaption>
    </figure>
  );
}

/** Browsing and picking are separate: only a click/activation updates the Composer's draft. */
export function DesignDraftStarter({
  selectedId,
  disabled = false,
  onSelect,
}: DesignDraftStarterProps) {
  const { t, locale } = useTranslation();
  const { systems, status } = useCatalogState();
  const headingId = useId();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const keyword = query.trim().toLowerCase();
  const filtered = useMemo(
    () => (keyword ? systems.filter((system) => matches(system, keyword, locale, t)) : systems),
    [keyword, systems, locale, t]
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);
  const selected = systems.find(({ id }) => id === selectedId);
  const preview =
    visible.find(({ id }) => id === previewId) ??
    visible.find(({ id }) => id === selectedId) ??
    visible[0];
  const searchable = systems.length > PAGE_SIZE;
  const loading = systems.length === 0 && status === 'loading';

  useEffect(() => {
    if (!hoverId || disabled) return;
    const timer = window.setTimeout(() => setPreviewId(hoverId), PREVIEW_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [hoverId, disabled]);

  const goToPage = (index: number) => {
    setPage(index);
    setHoverId(null);
    setPreviewId(null);
  };
  const previewNow = (id: string) => {
    setHoverId(null);
    setPreviewId(id);
  };
  const retry = () => void refreshDesignCatalog(getPluginCtx(), Date.now(), { force: true });

  return (
    <section
      data-design-style-picker=""
      aria-labelledby={headingId}
      aria-busy={loading}
      className="@container mx-auto my-auto w-full max-w-[1060px] min-w-0 px-4 py-6 @min-[36rem]:px-6 @min-[36rem]:py-9"
    >
      <header className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h2
            id={headingId}
            className="font-semibold text-[calc(26rem/14)] leading-tight tracking-tight text-foreground"
          >
            {t('newSession.styles.starter')}
          </h2>
          <p className="mt-1.5 text-muted-foreground text-sm">{t('newSession.styles.hint')}</p>
        </div>
        {selectedId !== null && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSelect(null)}
            aria-label={t('newSession.styles.clear')}
            title={t('newSession.styles.clear')}
            className="flex max-w-full items-center gap-2 rounded-full bg-selection px-3 py-1.5 text-selection-foreground text-xs outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-40"
          >
            <span className="truncate">
              {t('newSession.styles.selected', { name: selected?.name ?? selectedId })}
            </span>
            <X className="size-3 shrink-0" aria-hidden="true" />
          </button>
        )}
      </header>

      {systems.length === 0 ? (
        <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-xl bg-secondary p-5">
          <p role="status" className="font-medium text-sm text-foreground">
            {t(loading ? 'newSession.styles.loading' : 'newSession.styles.failed.title')}
          </p>
          {!loading && (
            <>
              <p className="text-muted-foreground text-xs">
                {t('newSession.styles.failed.description')}
              </p>
              <button
                type="button"
                disabled={disabled}
                onClick={retry}
                aria-label={t('newSession.styles.retry')}
                className="mt-1 rounded-md border border-border px-3 py-1.5 text-foreground text-xs outline-none enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-40"
              >
                {t('newSession.styles.retry')}
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="grid min-w-0 gap-y-5 @min-[46rem]:grid-cols-[minmax(0,1fr)_minmax(14rem,18rem)] @min-[46rem]:items-start @min-[46rem]:gap-x-7">
          {preview ? (
            <StyleSample system={preview} />
          ) : (
            <p className="flex min-h-32 items-center rounded-xl bg-secondary px-5 text-muted-foreground text-sm">
              {t('newSession.styles.empty')}
            </p>
          )}
          <div className="min-w-0">
            <h3 className="mb-2 font-semibold text-sm text-foreground">
              {t('newSession.styles.title')}
            </h3>
            {searchable && (
              <label className="mb-2 flex h-8.5 items-center gap-2 rounded-md border border-border px-2.5 text-muted-foreground focus-within:border-brand">
                <Search className="size-3.5 shrink-0" aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  disabled={disabled}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    goToPage(0);
                  }}
                  placeholder={t('newSession.styles.search')}
                  aria-label={t('newSession.styles.search')}
                  className="min-w-0 flex-1 bg-transparent text-foreground text-xs outline-none"
                />
              </label>
            )}
            <ul className="m-0 grid list-none gap-1 p-0">
              {visible.map((system) => {
                const picked = selectedId === system.id;
                return (
                  <li key={system.id}>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={picked}
                      aria-label={t('newSession.styles.pick', { name: system.name })}
                      title={system.name}
                      onPointerEnter={() => setHoverId(system.id)}
                      onPointerLeave={() =>
                        setHoverId((current) => (current === system.id ? null : current))
                      }
                      onFocus={() => previewNow(system.id)}
                      onClick={() => {
                        previewNow(system.id);
                        onSelect(picked ? null : system.id);
                      }}
                      className={cn(
                        'flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50',
                        picked
                          ? 'bg-selection text-selection-foreground'
                          : 'text-foreground enabled:hover:bg-accent',
                        !picked && preview?.id === system.id && 'bg-accent'
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-sm">{system.name}</span>
                        <span className="block truncate text-muted-foreground text-xs">
                          {designSystemCategoryLabel(system, t)}
                        </span>
                      </span>
                      {picked && (
                        <Check className="size-4 shrink-0 text-brand" aria-hidden="true" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {pageCount > 1 && (
              <div className="mt-2 flex items-center justify-end gap-1 text-muted-foreground">
                <button
                  type="button"
                  disabled={disabled || currentPage <= 0}
                  onClick={() => goToPage(currentPage - 1)}
                  aria-label={t('newSession.styles.prev')}
                  className={PAGE_CONTROL}
                >
                  <ChevronLeft className="size-4" aria-hidden="true" />
                </button>
                <span className="tabular-nums text-xs">
                  {t('newSession.styles.page', {
                    page: String(currentPage + 1),
                    pages: String(pageCount),
                  })}
                </span>
                <button
                  type="button"
                  disabled={disabled || currentPage >= pageCount - 1}
                  onClick={() => goToPage(currentPage + 1)}
                  aria-label={t('newSession.styles.next')}
                  className={PAGE_CONTROL}
                >
                  <ChevronRight className="size-4" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
