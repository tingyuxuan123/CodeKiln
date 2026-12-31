import { useTranslation } from '@vetta-org/plugin-sdk';
import { ArrowLeftRight, Copy, Frame, ImagePlus, SlidersHorizontal, Sparkles } from 'lucide-react';
import { type ReactNode, useCallback } from 'react';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { frameRadius, type VetdFrameEntry } from '../vetta/src/vetd/manifest-types';
import { formatSize, SIZE_CATEGORIES, type SizePreset } from '../vetta/src/vetd/size-presets';
import { FrameRootControls } from './FrameRootControls';
import { SplitHandle, StudioButton, useStudioShell } from './StudioShell';
import { ThemeTokensPanel } from './ThemeTokensPanel';
import { useStudioStrings } from './useStudioStrings';

export interface CanvasOptions {
  grid: 'dots' | 'pixels' | 'none';
  background: string;
  snap: boolean;
  preset?: SizePreset;
}
export const defaultOptions: CanvasOptions = { grid: 'dots', background: '', snap: true };
const field =
  'h-[28px] min-w-0 rounded-[6px] border border-transparent bg-muted/60 px-2 tabular-nums outline-none focus:border-ring';
const presets = SIZE_CATEGORIES.flatMap((category) => category.presets);
function Presets({
  value,
  onPick,
  label,
}: {
  value?: SizePreset;
  onPick(preset: SizePreset): void;
  label: string;
}) {
  const { t } = useStudioStrings();
  return (
    <select
      className={`${field} flex-1 truncate`}
      value={value?.id ?? ''}
      aria-label={label}
      onChange={(event) => {
        const match = presets.find((p) => p.id === event.currentTarget.value);
        if (match) onPick(match);
      }}
    >
      <option value="" disabled>
        {t('Custom')}
      </option>
      {SIZE_CATEGORIES.map((category) => (
        <optgroup key={category.id} label={category.id}>
          {category.presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {formatSize(p)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

interface InspectorProps {
  session: DesignSession;
  options: CanvasOptions;
  onOptions(value: CanvasOptions): void;
  editable: boolean;
  selection: VetdFrameEntry[];
  layer: boolean;
  layerSlot(node: HTMLDivElement | null): void;
  onRename(id: string, value: string): void;
  onPreviewFrame(frame: VetdFrameEntry | null): void;
  onResize(id: string, size: { width: number; height: number }, radius: number): void;
  onToggleExpanded(id: string): void;
  sourceRevision: number;
  onRootEdit(id: string): void;
  actions?: { onCopy(): void; onFill(): void; onAsk(): void; canFill: boolean };
  expandable: boolean;
  footer?: ReactNode;
}

function settle(event: React.KeyboardEvent<HTMLInputElement>, initial: string) {
  if (
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    !['Enter', 'Escape'].includes(event.key)
  )
    return;
  event.stopPropagation();
  event.preventDefault();
  if (event.key === 'Escape') event.currentTarget.value = initial;
  event.currentTarget.blur();
}

const geometryFields = ['x', 'y', 'width', 'height', 'radius'] as const;

function frameDraft(frame: VetdFrameEntry, key: (typeof geometryFields)[number], next: number) {
  if (!Number.isFinite(next) || Math.abs(next) > 1e6) return null;
  if (key === 'width' || key === 'height') {
    if (next < 1 || next > 16384 || Math.round(next) === frame[key]) return null;
    // Match applySize: resizing an expanded page returns to its standard viewport.
    return { ...frame, [key]: Math.round(next), radius: frameRadius(frame), expanded: undefined };
  }
  if (key === 'radius') {
    if (next < 0 || next > Math.min(frame.width, frame.height) / 2 || next === frameRadius(frame))
      return null;
  } else if (next === frame[key]) return null;
  return { ...frame, [key]: next };
}

function FrameSection({ frame, props }: { frame: VetdFrameEntry; props: InspectorProps }) {
  const { t } = useStudioStrings();
  const { t: vt } = useTranslation();
  const { session, onRename, onPreviewFrame, onResize, expandable, onToggleExpanded } = props;
  const { id, width, height, title } = frame;
  const radius = frameRadius(frame);
  const preset = presets.find((p) => p.width === width && p.height === height);
  // Replacing a focused number field can skip blur. Clear its preview when the
  // committed geometry changes or this keyed section leaves the inspector.
  const bindField = useCallback(
    (input: HTMLInputElement | null) => {
      if (!input) onPreviewFrame(null);
    },
    [onPreviewFrame]
  );
  return (
    <section className="flex flex-col gap-3 p-3">
      <input
        key={title}
        className={`${field} w-full font-medium`}
        aria-label={t('Rename')}
        defaultValue={title}
        onKeyDown={(event) => settle(event, title)}
        onBlur={(event) => {
          const next = event.currentTarget.value.trim();
          if (next && next !== title) onRename(id, next);
          else event.currentTarget.value = title;
        }}
      />
      <div className="flex items-center gap-1">
        <Presets
          label={t('Artboard size')}
          value={preset}
          onPick={(p) => onResize(id, { width: p.width, height: p.height }, p.radius ?? 0)}
        />
        <StudioButton
          title={t('Swap width and height')}
          onClick={() => onResize(id, { width: height, height: width }, radius)}
        >
          <ArrowLeftRight size={14} />
        </StudioButton>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {geometryFields.map((key) => {
          const value = key === 'radius' ? radius : frame[key];
          const name = key === 'radius' ? t('Corner radius') : key.charAt(0).toUpperCase();
          return (
            <label
              key={key}
              className="flex min-w-0 items-center gap-1.5 rounded-[6px] bg-muted/60 pl-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring"
            >
              {key === 'radius' ? 'R' : name}
              <input
                key={value}
                ref={bindField}
                type="number"
                aria-label={name}
                defaultValue={value}
                className="h-[28px] min-w-0 flex-1 bg-transparent tabular-nums text-foreground outline-none"
                onChange={(event) =>
                  onPreviewFrame(frameDraft(frame, key, event.currentTarget.valueAsNumber))
                }
                onKeyDown={(event) => settle(event, String(value))}
                onBlur={(event) => {
                  onPreviewFrame(null);
                  const next = frameDraft(frame, key, event.currentTarget.valueAsNumber);
                  if (!next || !props.editable) {
                    event.currentTarget.value = String(value);
                    return;
                  }
                  if (key === 'width' || key === 'height')
                    onResize(id, { width: next.width, height: next.height }, radius);
                  else
                    session.updateFramePlacement(
                      id,
                      { [key]: next[key] },
                      key === 'radius' ? 'radius' : 'move'
                    );
                }}
              />
            </label>
          );
        })}
      </div>
      {expandable && (
        <button
          type="button"
          className="h-[28px] rounded-[6px] bg-muted hover:bg-accent"
          onClick={() => onToggleExpanded(id)}
        >
          {vt(frame.expanded ? 'layer.collapseHeight' : 'layer.expandHeight')}
        </button>
      )}
      <FrameRootControls
        session={session}
        id={id}
        revision={props.sourceRevision}
        onEdit={() => props.onRootEdit(id)}
      />
    </section>
  );
}

export function StudioInspector(props: InspectorProps) {
  const { t } = useStudioStrings();
  const shell = useStudioShell();
  const { session, selection, layer, options, onOptions, layerSlot, editable } = props;
  const { t: vt } = useTranslation();
  if (!shell?.right) return null;
  const frame = selection.length === 1 ? selection[0] : undefined;
  return (
    <aside
      data-studio-inspector=""
      className="relative flex min-h-0 shrink-0 flex-col border-l border-border bg-background text-xs"
      style={{ width: shell.right }}
    >
      <SplitHandle
        side="left"
        label={t('Resize inspector')}
        value={shell.right}
        reset={280}
        onChange={(n) => shell.resize('right', n)}
      />
      <h2 className="flex h-[40px] shrink-0 items-center gap-2 border-b border-border/60 px-3 font-semibold">
        {frame ? <Frame size={14} /> : <SlidersHorizontal size={14} />}
        {layer
          ? t('Properties')
          : frame
            ? t('Artboard')
            : selection.length
              ? t('Selected artboards: {{count}}', { count: selection.length })
              : t('Canvas settings')}
        {props.actions && (
          <span data-studio-artboard-actions="" className="ml-auto flex gap-1">
            <StudioButton
              title={t('Ask AI to edit')}
              disabled={!editable}
              onClick={props.actions.onAsk}
            >
              <Sparkles size={14} />
            </StudioButton>
            <StudioButton
              title={vt('canvas.assets.fill')}
              disabled={!editable || !props.actions.canFill}
              onClick={props.actions.onFill}
            >
              <ImagePlus size={14} />
            </StudioButton>
            <StudioButton title={vt('canvas.frame.menu.copyImage')} onClick={props.actions.onCopy}>
              <Copy size={14} />
            </StudioButton>
          </span>
        )}
      </h2>
      <div
        ref={layerSlot}
        data-studio-layer-inspector=""
        hidden={!layer}
        className="min-h-0 flex-1"
      />
      {!layer && (
        <fieldset
          disabled={!editable}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain disabled:opacity-60"
        >
          {frame ? (
            <FrameSection key={frame.id} frame={frame} props={props} />
          ) : (
            <>
              <section className="flex flex-col gap-3 border-b border-border/60 p-3">
                <div className="flex items-center gap-2">
                  <label className="flex flex-1 items-center justify-between gap-2">
                    {t('Background')}
                    <input
                      type="color"
                      aria-label={t('Background')}
                      value={options.background || '#eeeeee'}
                      className="h-6 w-9 cursor-pointer bg-transparent"
                      onChange={(e) => onOptions({ ...options, background: e.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => onOptions({ ...options, background: '' })}
                  >
                    {t('Reset')}
                  </button>
                </div>
                <label className="flex items-center justify-between gap-3">
                  {t('Canvas grid')}
                  <select
                    className={field}
                    value={options.grid}
                    onChange={(event) => {
                      const grid = event.target.value;
                      if (grid === 'dots' || grid === 'pixels' || grid === 'none')
                        onOptions({ ...options, grid });
                    }}
                  >
                    <option value="dots">{t('Dot grid')}</option>
                    <option value="pixels">{t('Pixel grid')}</option>
                    <option value="none">{t('Off')}</option>
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3">
                  {t('Snap to objects')}
                  <input
                    type="checkbox"
                    checked={options.snap}
                    onChange={(e) => onOptions({ ...options, snap: e.target.checked })}
                  />
                </label>
              </section>
              <section className="flex flex-col gap-2 border-b border-border/60 p-3">
                <h3 className="font-medium">{t('Default artboard')}</h3>
                <Presets
                  value={
                    options.preset ??
                    presets.find(
                      (p) =>
                        p.width === session.manifest.defaultFrameSize?.width &&
                        p.height === session.manifest.defaultFrameSize.height
                    )
                  }
                  label={t('Default artboard')}
                  onPick={(preset) => onOptions({ ...options, preset })}
                />
              </section>
              <div className="p-3">
                <ThemeTokensPanel session={session} />
              </div>
            </>
          )}
        </fieldset>
      )}
      {frame && props.footer}
    </aside>
  );
}
