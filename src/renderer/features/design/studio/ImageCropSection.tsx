import {
  defaultFilters,
  formatFilters,
  type ImageFilters,
  parseFilters,
} from '@design-engine/src/layer-style';
import { useTranslation } from '@vetta-org/plugin-sdk';
import { Crop } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { NumberField } from '../vetta/src/canvas/LayerFields';
import type { LayerControlProps } from './AutoLayoutSection';
import { StudioSegmented } from './controls';
import { StudioInspectorActionContext } from './StudioShell';
import { useIsStudio } from './ThemeTokensContext';
import { useStudioStrings } from './useStudioStrings';

const adjustments = [
  ['brightness', 'Brightness', 0, 400],
  ['contrast', 'Contrast', 0, 400],
  ['saturate', 'Saturation', 0, 400],
  ['grayscale', 'Grayscale', 0, 100],
  ['hue-rotate', 'Hue', -360, 360],
] as const;

function ImageAdjustments({ layer, actions }: LayerControlProps) {
  const { t } = useStudioStrings();
  const base = parseFilters(String(layer.style.filter ?? 'none'));
  const [draft, setDraft] = useState<ImageFilters | null>(null);
  const pending = useRef<ImageFilters | null>(null);
  if (!base) return null;
  const active = draft ?? base;
  const finish = (commit: boolean) => {
    const next = pending.current;
    pending.current = null;
    setDraft(null);
    if (!next) return;
    if (commit) actions.commit({ style: { filter: formatFilters(next) } });
    else actions.preview(null);
  };
  return (
    <details>
      <summary className="cursor-pointer py-1 text-xs font-medium">
        {t('Image adjustments')}
      </summary>
      <div className="flex flex-col gap-2 pt-1">
        {adjustments.map(([key, label, min, max]) => (
          <label
            key={key}
            className="grid grid-cols-[4.5rem_minmax(0,1fr)_40px] items-center gap-1 text-[11px]"
          >
            <span>{t(label)}</span>
            <input
              type="range"
              min={min}
              max={max}
              value={active[key]}
              aria-label={t(label)}
              className="min-w-0 accent-[var(--vetd-selected)]"
              onChange={(event) => {
                const next = { ...active, [key]: Number(event.currentTarget.value) };
                pending.current = next;
                setDraft(next);
                actions.preview({ style: { filter: formatFilters(next) } });
              }}
              onPointerUp={() => finish(true)}
              onPointerCancel={() => finish(false)}
              onBlur={() => finish(true)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  finish(false);
                }
              }}
              onKeyUp={() => finish(true)}
            />
            <span className="text-right tabular-nums text-muted-foreground">
              {Math.round(active[key])}
              {key === 'hue-rotate' ? '°' : '%'}
            </span>
          </label>
        ))}
        <button
          type="button"
          aria-label={t('Reset')}
          className="self-end rounded px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => {
            finish(false);
            actions.commit({
              style: { filter: formatFilters({ ...defaultFilters, blur: base.blur }) },
            });
          }}
        >
          {t('Reset')}
        </button>
      </div>
    </details>
  );
}

const clamp = (value: number) => Math.min(100, Math.max(0, Number(value.toFixed(2))));
const crop = (x: number, y: number) => ({
  style: { objectFit: 'cover', objectPosition: `${x}% ${y}%` },
});

/** The overlay lives in the existing transformed selection box, so pan and zoom need no duplicate geometry. */
export function ImageCropSection({ layer, actions }: LayerControlProps) {
  const { t } = useStudioStrings();
  const [target, setTarget] = useState<Element | null>(null);
  const [open, setOpen] = useState(false);
  const studio = useIsStudio();
  const { t: vt } = useTranslation();
  const { cropRequest } = useContext(StudioInspectorActionContext);
  const handled = useRef(cropRequest);
  useEffect(() => {
    if (!studio || cropRequest === handled.current) return;
    handled.current = cropRequest;
    setOpen(true);
  }, [cropRequest, studio]);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const [x, y] = String(layer.style.objectPosition ?? '50% 50%')
    .split(/ +/)
    .map((value) => (value.endsWith('%') ? Number.parseFloat(value) : 50));
  const [draft, setDraft] = useState<[number, number] | null>(null);
  const current = useRef(actions);
  current.current = actions;
  useEffect(() => {
    if (!open) return;
    const boxes = document.querySelectorAll(
      `[data-layer-surface] [data-layer-selection="${layer.index}"]`
    );
    if (boxes.length === 1) setTarget(boxes[0]);
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setDraft(null);
    };
    window.addEventListener('keydown', onEscape, true);
    return () => {
      window.removeEventListener('keydown', onEscape, true);
      if (drag.current) current.current.preview(null);
      drag.current = null;
      setTarget(null);
    };
  }, [open, layer.index]);
  return (
    <>
      {studio ? (
        <StudioSegmented
          label={vt('layer.objectFit')}
          value={open ? 'crop' : String(layer.style.objectFit ?? (layer.crop ? 'crop' : 'fill'))}
          options={[
            ...['cover', 'contain', 'fill'].map((value) => ({
              value,
              label: vt(`layer.objectFit.${value}`),
            })),
            {
              value: 'crop',
              label: t(open ? 'Finish cropping' : 'Crop image'),
              icon: <Crop size={14} />,
            },
          ]}
          onChange={(value) => {
            if (value === 'crop') setOpen(!open);
            else {
              setOpen(false);
              actions.commit({ style: { objectFit: value } });
            }
          }}
        />
      ) : (
        <button
          type="button"
          className="flex h-7 items-center justify-center gap-1.5 rounded-md bg-muted/65 hover:bg-accent aria-pressed:bg-selection aria-pressed:text-selection-foreground"
          aria-label={t(open ? 'Finish cropping' : 'Crop image')}
          aria-pressed={open}
          onClick={() => setOpen(!open)}
        >
          <Crop size={14} />
          {t(open ? 'Finish cropping' : 'Crop image')}
        </button>
      )}
      {open && (
        <div className="grid grid-cols-2 gap-1">
          <NumberField
            name="left"
            short="X"
            value={draft?.[0] ?? x}
            unit="%"
            actions={actions}
            patch={(n) => crop(clamp(n), y)}
          />
          <NumberField
            name="top"
            short="Y"
            value={draft?.[1] ?? y}
            unit="%"
            actions={actions}
            patch={(n) => crop(x, clamp(n))}
          />
        </div>
      )}
      {open &&
        target &&
        createPortal(
          <button
            type="button"
            data-layer-menu=""
            className="pointer-events-auto absolute inset-0 z-10 cursor-move touch-none border border-dashed border-[var(--vetd-selected)] bg-transparent"
            aria-label={t('Drag to reposition the image')}
            title={t('Drag to reposition the image')}
            onPointerDown={(event) => {
              event.stopPropagation();
              if (event.button !== 0 || drag.current) return;
              event.currentTarget.setPointerCapture?.(event.pointerId);
              drag.current = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                left: x,
                top: y,
              };
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start || start.id !== event.pointerId) return;
              event.stopPropagation();
              const { width, height } = event.currentTarget.getBoundingClientRect();
              if (!width || !height) return;
              const next: [number, number] = [
                clamp(start.left - (100 * (event.clientX - start.x)) / width),
                clamp(start.top - (100 * (event.clientY - start.y)) / height),
              ];
              setDraft(next);
              actions.preview(crop(...next));
            }}
            onPointerUp={(event) => {
              if (drag.current?.id !== event.pointerId) return;
              event.stopPropagation();
              drag.current = null;
              actions.commit(crop(...(draft ?? ([x, y] as const))));
              setDraft(null);
            }}
            onLostPointerCapture={() => {
              if (drag.current) {
                drag.current = null;
                setDraft(null);
                actions.preview(null);
              }
            }}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => {
              event.stopPropagation();
              setOpen(false);
            }}
          />,
          target
        )}
      <ImageAdjustments layer={layer} actions={actions} />
    </>
  );
}
