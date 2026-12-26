import type { PsBoardSpec, PsBoardSummary, PsDesignScale } from '@shared/design/psHandoff';
import {
  ArrowLeft,
  Check,
  CodeXml,
  Copy,
  Frame,
  Image as ImageIcon,
  Maximize,
  Minus,
  PanelsTopLeft,
  Plus,
  RectangleHorizontal,
  RefreshCw,
  Search,
  Type,
  X,
} from 'lucide-react';
import {
  type MouseEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { type PsOriginal, readPsBoard, readPsOriginal } from '../host/ps-original';
import { useTranslation } from '../host/translation';
import { getPluginCtx, notify } from '../vetta/src/plugin-context';
import { PsImportDialog } from './PsImportDialog';
import { PsSlices, SlicePreview } from './PsSlices';
import {
  boardDraft,
  frameSize,
  inspectLayers,
  layersAt,
  measure,
  measureGuides,
  type PsLayer,
  pageAssets,
  px,
} from './ps-inspect';

interface Props {
  projectId: string;
  cwd: string;
  onBack(): void;
}
type Page = Awaited<ReturnType<typeof readPsBoard>>;
const icons = { text: Type, asset: ImageIcon, box: RectangleHorizontal };
const rowClass =
  'flex h-[30px] w-full items-center gap-2 rounded-[6px] px-2 text-left focus-visible:ring-2 focus-visible:ring-brand';

const LayerList = memo(function LayerList({
  layers,
  selected,
  onSelect,
  onHover,
}: {
  layers: PsLayer[];
  selected: PsLayer | null;
  onSelect: (item: PsLayer) => void;
  onHover: (item: PsLayer | null) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matches = layers.filter(
    ({ node }) =>
      !needle ||
      node.name.toLowerCase().includes(needle) ||
      ('text' in node && node.text.toLowerCase().includes(needle))
  );
  const hint = t('psView.findLayers');
  return (
    <>
      <div className="relative mx-3 mt-4 mb-2">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          className="h-8 pl-8 text-xs"
          placeholder={hint}
          aria-label={hint}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="vetd-gallery-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {matches.map((layer) => {
          const Icon = icons[layer.kind];
          const label = layer.kind === 'text' ? layer.node.text : layer.node.name;
          return (
            <button
              key={layer.key}
              type="button"
              title={label}
              aria-pressed={selected === layer}
              onClick={() => onSelect(layer)}
              onMouseEnter={() => onHover(layer)}
              onMouseLeave={() => onHover(null)}
              className={cn(
                rowClass,
                selected === layer ? 'bg-selection text-selection-foreground' : 'hover:bg-accent'
              )}
            >
              <Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
        {!matches.length && <p className="p-2 text-muted-foreground">{t('psView.noLayers')}</p>}
      </div>
    </>
  );
});

function Metrics({ values }: { values: Record<string, string | undefined> }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5">
      {Object.entries(values).map(
        ([key, value]) =>
          value !== undefined && (
            <div key={key} className="contents">
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="select-text text-right wrap-anywhere">
                {(value.startsWith('#') || /^rgba?\(/i.test(value)) && (
                  <span
                    className="mr-1.5 inline-block size-3 rounded-sm border border-line align-middle"
                    style={{ backgroundColor: value }}
                  />
                )}
                {value}
              </dd>
            </div>
          )
      )}
    </dl>
  );
}

function Details({
  original,
  spec,
  layer,
  hover,
  scale,
  clear,
}: {
  original: PsOriginal;
  spec: PsBoardSpec;
  layer: PsLayer | null;
  hover: PsLayer | null;
  scale: PsDesignScale;
  clear: () => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (copied) {
      const id = setTimeout(() => setCopied(false), 1500);
      return () => clearTimeout(id);
    }
  }, [copied]);
  const unit = (n?: number) => (n === undefined ? undefined : `${px(n, scale)} px`);
  const r = layer?.node;
  const gap = layer && hover && layer !== hover ? measure(layer.node, hover.node, scale) : null;
  const style = layer?.kind === 'text' ? layer.node : undefined;
  const box = layer?.kind === 'box' ? layer.node : undefined;
  const name = layer ? layer.node.name : spec.title;
  const metrics: Record<string, string | undefined> = {
    [t('psView.size')]: r ? `${px(r.w, scale)} × ${px(r.h, scale)} px` : frameSize(spec, scale),
    [t('psView.position')]: r ? `X ${px(r.x, scale)}   Y ${px(r.y, scale)}` : undefined,
    [t('psView.opacity')]: r?.opacity !== undefined ? `${Math.round(r.opacity * 100)}%` : undefined,
    [t('psView.font')]: style?.fontFamily,
    [t('psView.fontSize')]: unit(style?.fontSize),
    [t('psView.weight')]: style?.fontWeight?.toString(),
    [t('psView.lineHeight')]: unit(style?.lineHeight),
    [t('psView.tracking')]: unit(style?.letterSpacing),
    [t('psView.align')]: style?.align ? t(`psView.align.${style.align}`) : undefined,
    [t('psView.color')]: style?.color ?? box?.fill,
    [t('psView.radius')]: box?.radii
      ? `${[...new Set(box.radii)].length === 1 ? px(box.radii[0], scale) : box.radii.map((v) => px(v, scale)).join(' ')} px`
      : undefined,
    [t('psView.gradient')]: box?.gradient,
    [t('psView.border')]: box?.border?.replace(
      /(\d+(?:\.\d+)?)px/g,
      (_, n) => `${px(Number(n), scale)}px`
    ),
    [t('psView.shadow')]: box?.shadow?.replace(
      /(\d+(?:\.\d+)?)px/g,
      (_, n) => `${px(Number(n), scale)}px`
    ),
  };
  const copy = async () => {
    const lines = Object.entries(metrics)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}: ${v}`);
    try {
      await navigator.clipboard.writeText([style?.text || name, ...lines].join('\n'));
      setCopied(true);
    } catch (error) {
      notify({ message: t('psView.copyFailed'), error });
    }
  };
  return (
    <div className="space-y-5 px-4 py-4">
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 select-text pt-1 text-[13px] font-semibold wrap-anywhere">
          {name}
        </h3>
        {layer && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={clear}
            aria-label={t('psView.clearSelection')}
          >
            <X />
          </Button>
        )}
      </div>
      {style && (
        <p className="max-h-40 overflow-auto rounded-[6px] bg-muted/60 p-2.5 select-text whitespace-pre-wrap wrap-anywhere">
          {style.text}
        </p>
      )}
      <Metrics values={metrics} />
      {layer?.kind === 'asset' && <SlicePreview original={original} layer={layer} />}
      {!layer && (
        <Metrics
          values={{
            [t('psView.sourceScale')]: `@${original.scale}x`,
            [t('psView.text')]: String(spec.texts.length),
            [t('psView.shapes')]: String(spec.boxes.length),
            [t('psView.placements')]: String(spec.assets.length),
          }}
        />
      )}
      {gap && (
        <div className="space-y-3 border-t border-line pt-4" data-slot="ps-spacing">
          <p className="truncate font-medium">
            {t('psView.distance')} · {hover?.node.name}
          </p>
          <Metrics
            values={
              'x' in gap
                ? {
                    [t('psView.horizontal')]: `${gap.x} px`,
                    [t('psView.vertical')]: `${gap.y} px`,
                  }
                : {
                    [t('psView.top')]: `${gap.top} px`,
                    [t('psView.right')]: `${gap.right} px`,
                    [t('psView.bottom')]: `${gap.bottom} px`,
                    [t('psView.left')]: `${gap.left} px`,
                  }
            }
          />
        </div>
      )}
      <Button variant="outline" size="sm" className="w-full" onClick={() => void copy()}>
        {copied ? <Check /> : <Copy />}
        {copied ? t('gallery.ps.copied') : t('psView.copySpecs')}
      </Button>
      <p className="leading-relaxed text-muted-foreground">
        {layer ? t('psView.measureHint') : t('psView.selectHint')}
      </p>
    </div>
  );
}

function Stage({
  page,
  layers,
  selected,
  hover,
  onSelect,
  onHover,
  scale,
  onError,
}: {
  page: Page;
  layers: PsLayer[];
  selected: PsLayer | null;
  hover: PsLayer | null;
  onSelect: (item: PsLayer | null) => void;
  onHover: (item: PsLayer | null) => void;
  scale: PsDesignScale;
  onError: () => void;
}) {
  const { spec } = page;
  const { t } = useTranslation();
  const view = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLButtonElement>(null);
  const [manual, setManual] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [panning, setPanning] = useState(false);
  const pendingScrollRef = useRef<{ zoom: number; left: number; top: number } | null>(null);
  const panRef = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useLayoutEffect(() => {
    const el = view.current!;
    const update = () =>
      setFit(
        Math.min(
          1,
          Math.max(1, el.clientWidth - 64) / spec.width,
          Math.max(1, el.clientHeight - 64) / spec.height
        )
      );
    const ro = new ResizeObserver(update);
    ro.observe(el);
    update();
    return () => ro.disconnect();
  }, [spec]);
  const zoom = manual ?? fit;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useLayoutEffect(() => {
    const next = pendingScrollRef.current;
    if (next && next.zoom === zoom && view.current) {
      pendingScrollRef.current = null;
      view.current.scrollLeft = next.left;
      view.current.scrollTop = next.top;
    }
  }, [zoom]);

  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const prevZoom = zoomRef.current;
      const factor = Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * 0.004);
      const nextZoom = Math.max(0.02, Math.min(4, prevZoom * factor));
      if (Math.abs(nextZoom - prevZoom) < 0.0001) return;
      const stageEl = stageRef.current;
      if (stageEl) {
        const viewRect = el.getBoundingClientRect();
        const stageRect = stageEl.getBoundingClientRect();
        const cursorInViewX = e.clientX - viewRect.left;
        const cursorInViewY = e.clientY - viewRect.top;
        const worldX = (e.clientX - stageRect.left) / prevZoom;
        const worldY = (e.clientY - stageRect.top) / prevZoom;
        const nextStageW = spec.width * nextZoom;
        const nextStageH = spec.height * nextZoom;
        const stageOffsetX = Math.max(32, (el.clientWidth - nextStageW) / 2);
        const stageOffsetY = Math.max(32, (el.clientHeight - nextStageH) / 2);
        pendingScrollRef.current = {
          zoom: nextZoom,
          left: Math.max(0, stageOffsetX + worldX * nextZoom - cursorInViewX),
          top: Math.max(0, stageOffsetY + worldY * nextZoom - cursorInViewY),
        };
      }
      setManual(nextZoom);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [spec.width, spec.height]);

  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isEditable(e.target)) {
        setSpaceHeld(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    if (!panning) return;
    const onMove = (e: globalThis.MouseEvent) => {
      const pan = panRef.current;
      const el = view.current;
      if (!pan || !el) return;
      const dx = e.clientX - pan.x;
      const dy = e.clientY - pan.y;
      if (Math.hypot(dx, dy) > 3) pan.moved = true;
      el.scrollLeft = pan.left - dx;
      el.scrollTop = pan.top - dy;
    };
    const onUp = () => {
      const pan = panRef.current;
      panRef.current = null;
      setPanning(false);
      if (pan?.moved) {
        suppressClickRef.current = true;
        queueMicrotask(() => {
          suppressClickRef.current = false;
        });
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [panning]);

  const guides = useMemo(
    () =>
      selected && hover && selected !== hover
        ? measureGuides(selected.node, hover.node, scale)
        : [],
    [selected, hover, scale]
  );

  const lastPick = useRef<{ x: number; y: number; layer: PsLayer | null } | null>(null);
  const point = (e: MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * spec.width) / rect.width,
      y: ((e.clientY - rect.top) * spec.height) / rect.height,
      displayScale: rect.width / spec.width,
    };
  };
  const bounds = (item: PsLayer) => {
    const r = item.node;
    return {
      left: `${(100 * r.x) / spec.width}%`,
      top: `${(100 * r.y) / spec.height}%`,
      width: `${(100 * r.w) / spec.width}%`,
      height: `${(100 * r.h) / spec.height}%`,
    };
  };
  const outline = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (selected) outline.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected]);
  return (
    <div className="vetd-canvas-bg flex min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-background px-3">
        <span title={spec.title} className="mr-auto min-w-0 truncate text-muted-foreground">
          {spec.title}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t('controlbar.zoomOut')}
          onClick={() => setManual(Math.max(0.02, zoom / 1.25))}
        >
          <Minus />
        </Button>
        <Button
          size="xs"
          variant="ghost"
          title={t('psView.actualPixels')}
          className="min-w-14"
          onClick={() => setManual(1)}
        >
          {Math.round(zoom * 100)}%
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t('controlbar.zoomIn')}
          onClick={() => setManual(Math.min(4, zoom * 1.25))}
        >
          <Plus />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          title={t('psView.fit')}
          aria-label={t('psView.fit')}
          onClick={() => setManual(null)}
        >
          <Maximize />
        </Button>
      </div>
      <div
        ref={view}
        className="flex min-h-0 flex-1 overflow-auto p-8"
        onMouseDown={(e) => {
          if (e.button === 1 || (e.button === 0 && spaceHeld)) {
            const el = view.current;
            if (!el) return;
            e.preventDefault();
            panRef.current = {
              x: e.clientX,
              y: e.clientY,
              left: el.scrollLeft,
              top: el.scrollTop,
              moved: false,
            };
            setPanning(true);
          }
        }}
      >
        <button
          ref={stageRef}
          type="button"
          onClick={(e) => {
            if (suppressClickRef.current || spaceHeld) return;
            const { x, y, displayScale } = point(e);
            const keyboard = e.detail === 0;
            const hits = keyboard ? layers : layersAt(layers, x, y);
            const last = lastPick.current;
            const repeat =
              keyboard ||
              (last &&
                last.layer === selected &&
                Math.hypot(x - last.x, y - last.y) * displayScale <= 2);
            const next = repeat && selected ? hits.indexOf(selected) + 1 : 0;
            const layer = hits[next] ?? hits[0] ?? null;
            lastPick.current = keyboard ? null : { x, y, layer };
            onSelect(layer);
            onHover(null);
          }}
          onMouseMove={(e) => {
            if (panning) return;
            const { x, y } = point(e);
            onHover(layersAt(layers, x, y)[0] ?? null);
          }}
          onMouseLeave={() => onHover(null)}
          className={cn(
            'relative m-auto shrink-0 border-0 p-0 shadow-md outline-none focus-visible:ring-2 focus-visible:ring-brand',
            panning ? 'cursor-grabbing' : spaceHeld ? 'cursor-grab' : 'cursor-crosshair'
          )}
          style={{ width: spec.width * zoom, height: spec.height * zoom }}
        >
          <img
            className="pointer-events-none block size-full max-w-none select-none"
            draggable={false}
            src={page.dataUrl}
            alt={spec.title}
            onError={onError}
          />
          <span className="pointer-events-none absolute inset-0 overflow-clip">
            {hover && hover !== selected && (
              <span
                style={bounds(hover)}
                className="absolute border border-dashed border-[var(--vetd-selected)] bg-[color-mix(in_oklab,var(--vetd-selected)_8%,transparent)]"
              />
            )}
            {selected && (
              <span
                ref={outline}
                style={bounds(selected)}
                className="absolute border-2 border-[var(--vetd-selected)]"
              >
                <span
                  className={cn(
                    'absolute left-0 whitespace-nowrap rounded-sm bg-foreground px-1.5 py-0.5 text-[11px] text-inverse-foreground',
                    selected.node.y * zoom > 25 ? 'bottom-full mb-1' : 'top-full mt-1',
                    selected.node.x > spec.width * 0.7 && 'right-0 left-auto'
                  )}
                >
                  {px(selected.node.w, scale)} × {px(selected.node.h, scale)}
                </span>
              </span>
            )}
          </span>
          {guides.length > 0 && (
            <span data-slot="ps-guides" className="pointer-events-none absolute inset-0">
              <svg
                aria-hidden="true"
                viewBox={`0 0 ${spec.width} ${spec.height}`}
                className="absolute inset-0 size-full overflow-visible text-destructive"
              >
                {guides.map((g) => (
                  <g key={`${g.axis}-${g.x1}-${g.y1}-${g.x2}-${g.y2}`}>
                    {g.ext && (
                      <line
                        x1={g.ext.x1}
                        y1={g.ext.y1}
                        x2={g.ext.x2}
                        y2={g.ext.y2}
                        stroke="currentColor"
                        strokeOpacity={0.55}
                        strokeWidth={1}
                        strokeDasharray="3 3"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    <line
                      x1={g.x1}
                      y1={g.y1}
                      x2={g.x2}
                      y2={g.y2}
                      stroke="currentColor"
                      strokeWidth={1.25}
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                ))}
              </svg>
              {guides.map((g) => {
                const mx = (g.x1 + g.x2) / 2;
                const my = (g.y1 + g.y2) / 2;
                return (
                  <span
                    key={`label-${g.axis}-${g.x1}-${g.y1}-${g.x2}-${g.y2}`}
                    style={{
                      left: `${(100 * mx) / spec.width}%`,
                      top: `${(100 * my) / spec.height}%`,
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-sm bg-destructive px-1 py-px text-[10px] leading-tight font-medium text-destructive-foreground shadow-xs"
                  >
                    {g.label}
                  </span>
                );
              })}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}

function ErrorState({ retry }: { retry: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="m-auto flex flex-col items-center gap-4 p-6 text-muted-foreground">
      {t('psView.readError')}
      <Button variant="outline" onClick={retry}>
        {t('psView.retry')}
      </Button>
    </div>
  );
}

function Reader({
  original,
  cwd,
  initialBoardId,
  onBoardChange,
  onBack,
  onReload,
}: {
  original: PsOriginal;
  cwd: string;
  initialBoardId: string | null;
  onBoardChange: (id: string) => void;
  onBack: () => void;
  onReload: () => void;
}) {
  const { locale, t } = useTranslation();
  const [board, setBoard] = useState(
    () => original.boards.find((b) => b.id === initialBoardId) ?? original.boards[0]
  );
  const [page, setPage] = useState<Page | null>();
  const [selected, select] = useState<PsLayer | null>(null);
  const [hover, setHover] = useState<PsLayer | null>(null);
  const [assets, setAssets] = useState(false);
  const [raw, setRaw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const canUpdate = Boolean(window.electronAPI?.design?.ps);
  const scale = raw ? 1 : original.scale;
  const layers = useMemo(() => (page ? inspectLayers(page.spec) : []), [page]);
  const groups = useMemo(() => pageAssets(layers), [layers]);
  useEffect(() => {
    if (page !== undefined) return;
    let live = true;
    void readPsBoard(original, board.id).then(
      (result) => {
        if (live) setPage(result);
      },
      () => {
        if (live) setPage(null);
      }
    );
    return () => {
      live = false;
    };
  }, [original, board.id, page]);
  const change = (item: PsBoardSummary) => {
    onBoardChange(item.id);
    setPage(undefined);
    select(null);
    setHover(null);
    setBoard(item);
  };
  const pick = useCallback((layer: PsLayer | null) => {
    select(layer);
    setAssets(false);
  }, []);
  const start = async (mode: 'code' | 'edit') => {
    if (!page || busy) return;
    setBusy(true);
    try {
      await getPluginCtx().official.navigation.open({
        target: 'new-session',
        cwd,
        psProjectId: original.projectId,
        draft: boardDraft(mode, board, original.scale, locale),
      });
    } catch (error) {
      notify({
        message: t('psView.sessionError'),
        error,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2.5">
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          disabled={busy}
          aria-label={t('psView.back')}
        >
          <ArrowLeft />
          {t('psView.gallery')}
        </Button>
        <span className="mx-1 h-4 w-px bg-border" />
        <span className="min-w-0 truncate text-[13px] font-semibold" title={original.name}>
          {original.name}
        </span>
        <span className="mr-auto shrink-0 text-muted-foreground">{t('gallery.ps.original')}</span>
        {canUpdate && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setUpdating(true)}
            title={t('psView.updateHint')}
          >
            <RefreshCw />
            {t('psView.update')}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !page}
          onClick={() => void start('edit')}
          title={t('psView.editHint')}
        >
          <PanelsTopLeft />
          {t('psView.edit')}
        </Button>
        <Button
          size="sm"
          disabled={busy || !page}
          onClick={() => void start('code')}
          title={t('psView.codeHint')}
        >
          <CodeXml />
          {t('psView.code')}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1">
        <nav className="flex w-[clamp(152px,18%,248px)] shrink-0 flex-col border-r border-line">
          <h3 className="flex h-11 shrink-0 items-center justify-between gap-2 px-4 font-semibold">
            {t('psView.boards')}
            <span className="font-normal text-muted-foreground">{original.boards.length}</span>
          </h3>
          <div className="max-h-[34%] shrink-0 overflow-auto border-b border-line px-2 pb-3">
            {original.boards.map((b) => (
              <button
                type="button"
                key={b.id}
                aria-label={b.title}
                title={b.title}
                aria-current={b === board ? 'page' : undefined}
                disabled={busy}
                onClick={() => {
                  if (b !== board) change(b);
                }}
                className={cn(
                  rowClass,
                  b === board ? 'bg-selection text-selection-foreground' : 'hover:bg-accent'
                )}
              >
                <Frame className="size-3.5 shrink-0" />
                <span className="truncate">{b.title}</span>
              </button>
            ))}
          </div>
          {page && (
            <LayerList
              key={board.id}
              layers={layers}
              selected={selected}
              onHover={setHover}
              onSelect={pick}
            />
          )}
        </nav>
        {page ? (
          <>
            <Stage
              page={page}
              layers={layers}
              selected={selected}
              hover={hover}
              onSelect={pick}
              onHover={setHover}
              scale={scale}
              onError={() => setPage(null)}
            />
            <aside className="flex w-[clamp(240px,23%,316px)] shrink-0 flex-col border-l border-line">
              <div className="flex h-11 shrink-0 items-stretch gap-5 border-b border-line px-4">
                {[t('psView.inspect'), t('psView.slices')].map((label, i) => (
                  <button
                    type="button"
                    key={label}
                    aria-label={label}
                    aria-pressed={assets === Boolean(i)}
                    onClick={() => setAssets(Boolean(i))}
                    className={cn(
                      'flex items-center gap-1.5 border-b-2 font-medium',
                      assets === Boolean(i)
                        ? 'border-brand'
                        : 'border-transparent text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {label}
                    {i === 1 && <span className="text-muted-foreground">{groups.length}</span>}
                  </button>
                ))}
              </div>
              <div
                key={assets ? 'assets' : (selected?.key ?? 'page')}
                className="vetd-gallery-scroll min-h-0 flex-1 overflow-y-auto"
              >
                {assets ? (
                  <PsSlices
                    original={original}
                    groups={groups}
                    boardId={board.id}
                    onSelect={pick}
                  />
                ) : (
                  <>
                    {original.scale !== 1 && (
                      <div className="mx-4 mt-4 flex rounded-[8px] bg-muted/60 p-0.5">
                        {[t('psView.logical'), t('psView.raw')].map((label, i) => (
                          <button
                            type="button"
                            key={label}
                            aria-pressed={raw === Boolean(i)}
                            onClick={() => setRaw(Boolean(i))}
                            className={cn(
                              'h-7 flex-1 rounded-[6px]',
                              raw === Boolean(i)
                                ? 'bg-selection text-selection-foreground'
                                : 'text-muted-foreground hover:text-foreground'
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    <Details
                      original={original}
                      spec={page.spec}
                      layer={selected}
                      hover={hover}
                      scale={scale}
                      clear={() => pick(null)}
                    />
                  </>
                )}
              </div>
            </aside>
          </>
        ) : page === null ? (
          <ErrorState retry={() => change(board)} />
        ) : (
          <span className="m-auto text-muted-foreground">{t('gallery.ps.loading')}</span>
        )}
      </div>
      {updating && (
        <PsImportDialog
          targetProject={{ projectId: original.projectId, name: original.name, cwd }}
          onClose={() => setUpdating(false)}
          onCommitted={() => {
            setUpdating(false);
            onReload();
          }}
        />
      )}
    </>
  );
}

function Project({ projectId, cwd, onBack }: Props) {
  const { t } = useTranslation();
  const [original, setOriginal] = useState<PsOriginal | null>();
  const [reloadEpoch, setReloadEpoch] = useState(0);
  const activeBoardIdRef = useRef<string | null>(null);
  const reload = useCallback(() => {
    setReloadEpoch((n) => n + 1);
    setOriginal(undefined);
  }, []);
  useEffect(() => {
    if (original !== undefined) return;
    let live = true;
    void readPsOriginal(projectId).then(
      (result) => {
        if (live) setOriginal(result);
      },
      () => {
        if (live) setOriginal(null);
      }
    );
    return () => {
      live = false;
    };
  }, [projectId, original]);
  if (original) {
    return (
      <Reader
        key={reloadEpoch}
        original={original}
        cwd={cwd}
        initialBoardId={activeBoardIdRef.current}
        onBoardChange={(id) => {
          activeBoardIdRef.current = id;
        }}
        onBack={onBack}
        onReload={reload}
      />
    );
  }
  return (
    <>
      <Button className="m-3 self-start" variant="ghost" onClick={onBack}>
        <ArrowLeft />
        {t('psView.back')}
      </Button>
      {original === null ? (
        <ErrorState retry={() => setOriginal(undefined)} />
      ) : (
        <span className="m-auto text-muted-foreground">{t('gallery.ps.loading')}</span>
      )}
    </>
  );
}

export function PsOriginalView(props: Props) {
  return (
    <section
      data-slot="ps-original"
      className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background text-[12px] text-foreground tabular-nums"
    >
      <Project key={props.projectId} {...props} />
    </section>
  );
}
