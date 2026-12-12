import { useTranslation } from '@vetta-org/plugin-sdk';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Palette,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  designSystemCategoryLabel,
  designSystemTagline,
  refreshDesignCatalog,
  refreshLocalDesignSystems,
  useCatalogState,
} from '../vetta/src/design-systems/index';
import { parsePreviewTokens } from '../vetta/src/design-systems/preview-tokens';
import type { DesignSystem } from '../vetta/src/design-systems/types';
import { DesignSystemDemo, designSystemDemoHtml } from '../vetta/src/gallery/DesignSystemDemo';
import { StyleCover } from '../vetta/src/gallery/StyleCover';
import { getPluginCtx } from '../vetta/src/plugin-context';

const PAGE_SIZE = 6;
const PREVIEW_DWELL_MS = 150;
const PAGE_CONTROL =
  'grid size-7 place-items-center rounded-[6px] text-muted-foreground outline-none transition-colors enabled:hover:bg-accent enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-30';
const PALETTE_KEYS = [
  'surface',
  'background',
  'bg',
  'canvas',
  'surface-raised',
  'panel',
  'card',
  'primary',
  'brand',
  'accent',
  'surface-foreground',
  'foreground',
  'text',
] as const;
const SKELETON_SLOTS = Array.from({ length: PAGE_SIZE }, (_, index) => `skeleton-${index}`);

interface DesignDraftStarterProps {
  cwd?: string;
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

function extractSystemPalette(system: DesignSystem) {
  const { colors } = parsePreviewTokens(system.themeCss);
  const seen = new Set<string>();
  const swatches: Array<{ key: string; value: string }> = [];
  for (const key of PALETTE_KEYS) {
    const value = colors[key]?.trim();
    if (!value || value.startsWith('var(')) continue;
    const normalized = value.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    swatches.push({ key, value });
  }
  return { colors, swatches };
}

function StyleSwatchThumb({ system }: { system: DesignSystem }) {
  const { colors } = useMemo(() => extractSystemPalette(system), [system]);
  const dark = system.vibe === 'dark';
  const surface =
    colors.surface ??
    colors.background ??
    colors.bg ??
    colors.canvas ??
    (dark ? '#141418' : '#f8fafc');
  const raised =
    colors['surface-raised'] ?? colors.panel ?? colors.card ?? (dark ? '#1f2026' : '#ffffff');
  const primary = colors.primary ?? colors.brand ?? (dark ? '#7c8cff' : '#3b82f6');
  const accent = colors.accent ?? primary;
  const ink =
    colors['surface-foreground'] ??
    colors.foreground ??
    colors.text ??
    (dark ? '#e4e4e7' : '#18181b');
  const edge = colors.border ?? (dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)');

  return (
    <span
      aria-hidden="true"
      className="relative flex size-9 shrink-0 flex-col justify-between overflow-hidden rounded-[8px] border p-1.5 shadow-xs"
      style={{ backgroundColor: surface, borderColor: edge }}
    >
      <span
        className="flex items-center justify-between gap-1 rounded-[3px] px-1 py-0.5"
        style={{ backgroundColor: raised }}
      >
        <span className="h-1 w-3 rounded-full opacity-75" style={{ backgroundColor: ink }} />
        <span className="size-1.5 rounded-full" style={{ backgroundColor: primary }} />
      </span>
      <span className="flex items-center gap-1 px-0.5">
        <span className="h-1.5 flex-1 rounded-full" style={{ backgroundColor: primary }} />
        <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: accent }} />
      </span>
    </span>
  );
}

/** One actual sample, not one live DOM per style row. Catalog HTML uses the existing sandbox. */
function StyleSample({
  system,
  picked,
  disabled,
  onToggleSelect,
}: {
  system: DesignSystem;
  picked: boolean;
  disabled: boolean;
  onToggleSelect(): void;
}) {
  const { t, locale } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const demo = designSystemDemoHtml(system);
  const { swatches } = useMemo(() => extractSystemPalette(system), [system]);
  const category = designSystemCategoryLabel(system, t);
  const tagline = designSystemTagline(system, locale, t);

  return (
    <figure
      className={cn(
        'm-0 min-w-0 rounded-[14px] border bg-card/65 p-2.5 shadow-float transition-[border-color,box-shadow] duration-200',
        picked ? 'border-brand/55 ring-1 ring-brand/20' : 'border-border/80'
      )}
      data-design-style-sample={system.id}
    >
      <div
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        className="relative aspect-[8/5] overflow-hidden rounded-[10px] bg-secondary ring-1 ring-border/75"
      >
        {demo ? (
          <DesignSystemDemo
            key={`${system.id}:${system.version ?? ''}`}
            system={system}
            active={hovered}
            placeholder={false}
            className="h-full"
          />
        ) : (
          <StyleCover system={system} />
        )}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-1 pb-0.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              title={t(system.vibe === 'dark' ? 'ds.vibe.dark' : 'ds.vibe.light')}
              className={cn(
                'size-2 shrink-0 rounded-full border',
                system.vibe === 'dark'
                  ? 'border-zinc-500 bg-zinc-900'
                  : 'border-zinc-300 bg-zinc-50'
              )}
            />
            <p className="font-semibold text-[calc(15rem/14)] tracking-tight text-foreground">
              {system.name}
            </p>
            <span className="rounded-full border border-border/70 bg-secondary/75 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              {category}
            </span>
            <span className="text-[11px] text-muted-foreground/75">
              {t(demo ? 'newSession.styles.sample' : 'newSession.styles.appearance')}
            </span>
          </div>
          <p className="mt-1 truncate text-muted-foreground text-xs">{tagline}</p>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {swatches.length > 0 && (
            <div className="flex items-center -space-x-1" aria-hidden="true">
              {swatches.slice(0, 4).map((swatch) => (
                <span
                  key={swatch.key}
                  title={`${swatch.key}: ${swatch.value}`}
                  className="size-4 rounded-full border border-border/80 ring-2 ring-card"
                  style={{ backgroundColor: swatch.value }}
                />
              ))}
            </div>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={onToggleSelect}
            className={cn(
              'inline-flex h-7.5 items-center gap-1.5 rounded-full px-3 text-xs font-medium outline-none transition-all duration-150 focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-40',
              picked
                ? 'border border-brand/45 bg-brand/15 text-foreground hover:bg-brand/25'
                : 'border border-border bg-secondary/80 text-foreground hover:border-brand/50 hover:bg-accent'
            )}
          >
            {picked ? (
              <>
                <Check className="size-3.5 text-brand" strokeWidth={2.5} aria-hidden="true" />
                <span>{t('ds.card.picked')}</span>
              </>
            ) : (
              <span>{t('ds.apply')}</span>
            )}
          </button>
        </div>
      </figcaption>
    </figure>
  );
}

/** Browsing and picking are separate: only a click/activation updates the Composer's draft. */
export function DesignDraftStarter({
  cwd,
  selectedId,
  disabled = false,
  onSelect,
}: DesignDraftStarterProps) {
  const { t, locale } = useTranslation();
  const { systems, status } = useCatalogState(cwd);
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
    void refreshLocalDesignSystems(getPluginCtx()).catch(() => {});
  }, []);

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
      className="@container relative mx-auto my-auto w-full max-w-[1060px] min-w-0 px-4 py-6 @min-[36rem]:px-6 @min-[36rem]:py-8"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-6 -top-4 h-44 rounded-full opacity-70 blur-3xl"
        style={{
          background:
            'radial-gradient(50% 80% at 24% 20%, color-mix(in srgb, var(--brand) 9%, transparent), transparent 72%)',
        }}
      />

      <header className="relative mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="grid size-7 shrink-0 place-items-center rounded-[8px] border border-border/80 bg-card/85 text-brand shadow-xs"
            >
              <Sparkles className="size-3.5" />
            </span>
            <h2
              id={headingId}
              className="font-semibold text-[calc(24rem/14)] @min-[36rem]:text-[calc(26rem/14)] leading-tight tracking-tight text-foreground"
            >
              {t('newSession.styles.starter')}
            </h2>
            {systems.length > 0 && (
              <span className="rounded-full border border-border/70 bg-secondary/70 px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                {t('gallery.hero.stat.styles', { count: String(systems.length) })}
              </span>
            )}
          </div>
          <p className="mt-1.5 text-muted-foreground text-[calc(13rem/14)] leading-relaxed">
            {t('newSession.styles.hint')}
          </p>
        </div>
        {selectedId !== null && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSelect(null)}
            aria-label={t('newSession.styles.clear')}
            title={t('newSession.styles.clear')}
            className="flex max-w-full items-center gap-2 rounded-full border border-brand/40 bg-selection px-3 py-1.5 text-selection-foreground text-xs font-medium shadow-xs outline-none transition-colors hover:border-brand/65 hover:bg-accent focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-40"
          >
            <span className="size-1.5 shrink-0 rounded-full bg-brand" aria-hidden="true" />
            <span className="truncate">
              {t('newSession.styles.selected', { name: selected?.name ?? selectedId })}
            </span>
            <X className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
        )}
      </header>

      {systems.length === 0 ? (
        loading ? (
          <div className="grid min-w-0 gap-5 @min-[46rem]:grid-cols-[minmax(0,1fr)_minmax(15.5rem,19rem)] @min-[46rem]:items-stretch">
            <div className="rounded-[14px] border border-border/80 bg-card/55 p-2.5">
              <div className="aspect-[8/5] animate-pulse rounded-[10px] bg-secondary/80" />
              <div className="mt-3 flex items-center justify-between px-1 pb-0.5">
                <div className="space-y-1.5">
                  <div className="h-4 w-28 animate-pulse rounded bg-secondary/80" />
                  <div className="h-3 w-48 animate-pulse rounded bg-secondary/60" />
                </div>
                <p role="status" className="text-xs font-medium text-muted-foreground">
                  {t('newSession.styles.loading')}
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-2 rounded-[14px] border border-border/80 bg-card/45 p-3.5">
              <div className="h-4 w-24 animate-pulse rounded bg-secondary/80" />
              <div className="mt-1 h-9 animate-pulse rounded-[9px] bg-secondary/65" />
              <div className="mt-1 grid gap-1.5">
                {SKELETON_SLOTS.map((slot) => (
                  <div
                    key={slot}
                    className="h-[54px] animate-pulse rounded-[10px] bg-secondary/60"
                  />
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-48 flex-col items-start justify-center gap-2.5 rounded-[14px] border border-border/80 bg-card/55 p-6">
            <div className="flex items-center gap-2">
              <Palette className="size-4 text-muted-foreground" aria-hidden="true" />
              <p role="status" className="font-medium text-sm text-foreground">
                {t('newSession.styles.failed.title')}
              </p>
            </div>
            <p className="max-w-md text-muted-foreground text-xs leading-relaxed">
              {t('newSession.styles.failed.description')}
            </p>
            <button
              type="button"
              disabled={disabled}
              onClick={retry}
              aria-label={t('newSession.styles.retry')}
              className="mt-1 inline-flex items-center gap-1.5 rounded-[8px] border border-border bg-secondary/75 px-3 py-1.5 text-foreground text-xs font-medium outline-none transition-colors enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-40"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {t('newSession.styles.retry')}
            </button>
          </div>
        )
      ) : (
        <div className="relative grid min-w-0 gap-y-5 @min-[46rem]:grid-cols-[minmax(0,1fr)_minmax(15.5rem,19.25rem)] @min-[46rem]:items-stretch @min-[46rem]:gap-x-5">
          {preview ? (
            <StyleSample
              system={preview}
              picked={selectedId === preview.id}
              disabled={disabled}
              onToggleSelect={() => onSelect(selectedId === preview.id ? null : preview.id)}
            />
          ) : (
            <div className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-border/80 bg-card/45 px-5 text-center">
              <Search className="size-5 text-muted-foreground/70" aria-hidden="true" />
              <p className="text-muted-foreground text-sm">{t('newSession.styles.empty')}</p>
            </div>
          )}

          <div className="flex min-w-0 flex-col rounded-[14px] border border-border/80 bg-card/45 p-3.5">
            <div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
              <h3 className="font-semibold text-[calc(13rem/14)] tracking-tight text-foreground">
                {t('newSession.styles.title')}
              </h3>
              {filtered.length !== systems.length && (
                <span className="rounded-full bg-secondary px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {filtered.length}
                </span>
              )}
            </div>

            {searchable && (
              <label className="mb-3 flex h-9 items-center gap-2 rounded-[9px] border border-border/80 bg-background/65 px-2.5 text-muted-foreground transition-all focus-within:border-brand/70 focus-within:bg-background focus-within:ring-2 focus-within:ring-brand/15">
                <Search className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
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
                  className="min-w-0 flex-1 bg-transparent text-foreground text-xs outline-none placeholder:text-muted-foreground/75 [&::-webkit-search-cancel-button]:hidden"
                />
                {query.length > 0 && !disabled && (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label="Clear"
                    onClick={() => {
                      setQuery('');
                      goToPage(0);
                    }}
                    className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                )}
              </label>
            )}

            <ul className="m-0 flex flex-1 list-none flex-col gap-1.5 p-0">
              {visible.map((system) => {
                const picked = selectedId === system.id;
                const previewing = !picked && preview?.id === system.id;
                const category = designSystemCategoryLabel(system, t);
                const tagline = designSystemTagline(system, locale, t);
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
                        'group flex min-h-[54px] w-full min-w-0 items-center gap-2.5 rounded-[10px] border px-2.5 py-1.5 text-left outline-none transition-all duration-150 focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50',
                        picked
                          ? 'border-brand/55 bg-selection text-selection-foreground shadow-[0_0_0_1px_color-mix(in_srgb,var(--brand)_20%,transparent)]'
                          : previewing
                            ? 'border-border/90 bg-accent/85 text-foreground'
                            : 'border-border/35 bg-background/30 text-foreground enabled:hover:border-border/75 enabled:hover:bg-accent/55'
                      )}
                    >
                      <StyleSwatchThumb system={system} />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium text-[calc(13rem/14)] leading-snug">
                            {system.name}
                          </span>
                          <span className="shrink-0 rounded-full bg-secondary/75 px-1.5 py-px text-[10px] text-muted-foreground">
                            {category}
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] leading-snug text-muted-foreground/85">
                          {tagline}
                        </span>
                      </span>
                      {picked ? (
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand text-brand-foreground">
                          <Check className="size-3" strokeWidth={2.5} aria-hidden="true" />
                        </span>
                      ) : previewing ? (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-foreground/55"
                        />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>

            {pageCount > 1 && (
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/55 pt-2.5 text-muted-foreground">
                <div className="flex items-center gap-1 pl-0.5" aria-hidden="true">
                  {pageCount <= 8 ? (
                    Array.from({ length: pageCount }, (_, i) => i).map((pageIndex) => (
                      <span
                        key={`page-dot-${pageIndex}`}
                        className={cn(
                          'h-1 rounded-full transition-all duration-150',
                          pageIndex === currentPage ? 'w-3.5 bg-foreground/75' : 'w-1 bg-border'
                        )}
                      />
                    ))
                  ) : (
                    <span className="h-1 w-16 overflow-hidden rounded-full bg-border/80">
                      <span
                        className="block h-full rounded-full bg-foreground/70 transition-[width] duration-200"
                        style={{ width: `${((currentPage + 1) / pageCount) * 100}%` }}
                      />
                    </span>
                  )}
                </div>
                <div className="inline-flex items-center gap-0.5 rounded-[8px] border border-border/75 bg-background/55 p-0.5">
                  <button
                    type="button"
                    disabled={disabled || currentPage <= 0}
                    onClick={() => goToPage(currentPage - 1)}
                    aria-label={t('newSession.styles.prev')}
                    className={PAGE_CONTROL}
                  >
                    <ChevronLeft className="size-3.5" aria-hidden="true" />
                  </button>
                  <span className="min-w-[3.25rem] px-1 text-center font-mono tabular-nums text-[11px]">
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
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
