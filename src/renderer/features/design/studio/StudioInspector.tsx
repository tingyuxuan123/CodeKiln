import { useTranslation } from '@vetta-org/plugin-sdk';
import { ArrowLeftRight, ChevronRight, Copy, ImagePlus, RotateCcw, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { LayerAlignmentTools } from '../vetta/src/canvas/LayerAlignmentTools';
import { alignLayers, type LayerAlignment } from '../vetta/src/canvas/layer-align';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { frameRadius, type VetdFrameEntry } from '../vetta/src/vetd/manifest-types';
import { formatSize, SIZE_CATEGORIES, type SizePreset } from '../vetta/src/vetd/size-presets';
import {
  StudioColorRow,
  StudioNumberPill,
  StudioSection,
  StudioSegmented,
  StudioSelect,
  StudioSwitch,
  studioPill,
} from './controls';
import { useControlStrings } from './controls/strings';
import { FrameRootControls } from './FrameRootControls';
import { SplitHandle, StudioButton, useStudioShell } from './StudioShell';
import { useThemeTokens } from './ThemeTokensContext';
import { useStudioStrings } from './useStudioStrings';

export interface CanvasOptions {
  grid: 'dots' | 'pixels' | 'none';
  background: string;
  snap: boolean;
  preset?: SizePreset;
}
export const defaultOptions: CanvasOptions = { grid: 'none', background: '', snap: true };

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
  onShowVariables?(): void;
}

const presets = SIZE_CATEGORIES.flatMap((category) => category.presets);
const presetOptions = SIZE_CATEGORIES.flatMap((category) =>
  category.presets.map((p) => ({
    value: p.id,
    label: `${p.name} · ${formatSize(p)}`,
    group: category.id,
  }))
);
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
    <StudioSelect
      className="flex-1"
      label={label}
      value={value?.id ?? ''}
      options={presetOptions}
      placeholder={t('Custom')}
      onChange={(id) => {
        const match = presets.find((p) => p.id === id);
        if (match) onPick(match);
      }}
    />
  );
}

const geometryFields = ['x', 'y', 'width', 'height', 'radius'] as const;
function frameDraft(frame: VetdFrameEntry, key: (typeof geometryFields)[number], next: number) {
  if (!Number.isFinite(next) || Math.abs(next) > 1e6) return null;
  if (key === 'width' || key === 'height') {
    if (next < 1 || next > 16384 || Math.round(next) === frame[key]) return null;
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
  const tr = useControlStrings();
  const { session, onPreviewFrame, onResize, expandable, onToggleExpanded, actions } = props;
  const { id, width, height, title } = frame;
  const radius = frameRadius(frame);
  return (
    <>
      <StudioSection>
        <input
          key={title}
          className={`${studioPill} w-full select-text font-medium`}
          aria-label={t('Rename')}
          defaultValue={title}
          onKeyDown={(e) => {
            if (
              e.nativeEvent.isComposing ||
              e.keyCode === 229 ||
              !['Enter', 'Escape'].includes(e.key)
            )
              return;
            e.stopPropagation();
            e.preventDefault();
            if (e.key === 'Escape') e.currentTarget.value = title;
            e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const next = e.currentTarget.value.trim();
            if (next && next !== title) props.onRename(id, next);
            else e.currentTarget.value = title;
          }}
        />
        <div className="flex items-center gap-1.5">
          <Presets
            label={t('Artboard size')}
            value={presets.find((p) => p.width === width && p.height === height)}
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
            const prefix = key.charAt(0).toUpperCase();
            const dimension = key === 'width' || key === 'height';
            return (
              <StudioNumberPill
                key={`${key}:${value}`}
                numericOnly
                disabled={!props.editable}
                value={value}
                prefix={prefix}
                label={key === 'radius' ? t('Corner radius') : prefix}
                min={dimension ? 1 : key === 'radius' ? 0 : -1e6}
                max={dimension ? 16384 : key === 'radius' ? Math.min(width, height) / 2 : 1e6}
                onPreview={(next) =>
                  onPreviewFrame(next === null ? null : frameDraft(frame, key, next))
                }
                onChange={(n) => {
                  const next = frameDraft(frame, key, n);
                  if (!props.editable || !next) return;
                  if (dimension) onResize(id, { width: next.width, height: next.height }, radius);
                  else
                    session.updateFramePlacement(
                      id,
                      { [key]: next[key] },
                      key === 'radius' ? 'radius' : 'move'
                    );
                }}
              />
            );
          })}
          {expandable && (
            <div
              className="flex items-center justify-between gap-1 text-[11px]"
              title={vt(frame.expanded ? 'layer.collapseHeight' : 'layer.expandHeight')}
            >
              <span className="truncate">{tr('Expand long page')}</span>
              <StudioSwitch
                label={vt(frame.expanded ? 'layer.collapseHeight' : 'layer.expandHeight')}
                checked={!!frame.expanded}
                onChange={() => onToggleExpanded(id)}
              />
            </div>
          )}
        </div>
      </StudioSection>
      <FrameRootControls
        id={id}
        session={session}
        editable={props.editable}
        revision={props.sourceRevision}
        onEdit={() => props.onRootEdit(id)}
      />
      {actions && (
        <div
          data-studio-artboard-actions=""
          className="flex items-center justify-around border-t border-border/60 px-3 py-2"
        >
          <StudioButton
            title={t('Ask AI to edit')}
            disabled={!props.editable}
            onClick={actions.onAsk}
          >
            <Sparkles size={15} />
          </StudioButton>
          <StudioButton
            title={vt('canvas.assets.fill')}
            disabled={!props.editable || !actions.canFill}
            onClick={actions.onFill}
          >
            <ImagePlus size={15} />
          </StudioButton>
          <StudioButton title={vt('canvas.frame.menu.copyImage')} onClick={actions.onCopy}>
            <Copy size={15} />
          </StudioButton>
        </div>
      )}
    </>
  );
}

// These are selectable document data colors, not inspector surface colors.
const swatches = [
  ['Light gray', 238],
  ['Pure white', 255],
  ['Dark gray', 51],
] as const;
const gray = (level: number) => `#${level.toString(16).repeat(3)}`;
function CanvasSection({ session, options, onOptions, onShowVariables }: InspectorProps) {
  const { t } = useStudioStrings();
  const tr = useControlStrings();
  const { colors } = useThemeTokens();
  const setColor = (background: string) => onOptions({ ...options, background });
  const size = session.manifest.defaultFrameSize;
  return (
    <>
      <h2 className="flex h-10 items-center px-3 font-medium">{tr('Canvas')}</h2>
      <StudioSection
        title={t('Background')}
        actions={
          <>
            {swatches.map(([name, level]) => (
              <button
                type="button"
                key={name}
                aria-label={tr(name)}
                title={tr(name)}
                onClick={() => setColor(gray(level))}
                className="mx-0.5 size-4 rounded-[4px] border border-border hover:ring-1 hover:ring-brand"
                style={{ backgroundColor: gray(level) }}
              />
            ))}
            <StudioButton title={t('Reset')} onClick={() => setColor('')}>
              <RotateCcw size={13} />
            </StudioButton>
          </>
        }
      >
        <StudioColorRow
          label={t('Background')}
          value={options.background || gray(238)}
          onChange={setColor}
        />
      </StudioSection>
      <StudioSection title={t('Canvas grid')}>
        <StudioSegmented
          label={t('Canvas grid')}
          value={options.grid}
          options={
            [
              { value: 'none', label: t('Off') },
              { value: 'dots', label: t('Dot grid') },
              { value: 'pixels', label: t('Pixel grid') },
            ] as const
          }
          onChange={(grid) => onOptions({ ...options, grid })}
        />
        <div className="mt-1 flex items-center justify-between">
          {t('Snap to objects')}
          <StudioSwitch
            label={t('Snap to objects')}
            checked={options.snap}
            onChange={(snap) => onOptions({ ...options, snap })}
          />
        </div>
      </StudioSection>
      <StudioSection title={t('Default artboard')}>
        <div className="flex">
          <Presets
            value={
              options.preset ??
              presets.find((p) => p.width === size?.width && p.height === size.height)
            }
            label={t('Default artboard')}
            onPick={(preset) => onOptions({ ...options, preset })}
          />
        </div>
      </StudioSection>
      <StudioSection
        title={t('Document colors')}
        actions={
          onShowVariables && (
            <button
              type="button"
              data-open-variables=""
              aria-label={t('Document colors')}
              onClick={onShowVariables}
              className="rounded p-1 text-muted-foreground hover:bg-accent"
            >
              <ChevronRight size={14} />
            </button>
          )
        }
      >
        {!!colors.length && (
          <button
            type="button"
            aria-label={t('Document colors')}
            className="grid grid-cols-8 gap-1.5"
            onClick={onShowVariables}
          >
            {colors.slice(0, 16).map((color) => (
              <span
                key={color.name}
                title={color.name}
                className="aspect-square rounded-[5px] border border-border"
                style={{ backgroundColor: color.value }}
              />
            ))}
          </button>
        )}
      </StudioSection>
    </>
  );
}

function alignFrames({ session, selection }: InspectorProps, mode: LayerAlignment) {
  if (selection.length < 2) return;
  const items = selection.map(({ x, y, width, height }, index) => ({
    index,
    line: 0,
    kind: 'shape' as const,
    style: { left: x, top: y, width, height },
  }));
  const changes = new Map<string, { x?: number; y?: number }>();
  for (const { index, patch } of alignLayers(items, selection[0], mode)) {
    const frame = selection[index];
    const { left, top } = patch.style ?? {};
    if (typeof left === 'number' && Number.isFinite(left) && left !== frame.x)
      changes.set(frame.id, { x: left });
    if (typeof top === 'number' && Number.isFinite(top) && top !== frame.y)
      changes.set(frame.id, { y: top });
  }
  if (changes.size) session.updateFramePlacements(changes);
}

export function StudioInspector(props: InspectorProps) {
  const { t } = useStudioStrings();
  const shell = useStudioShell();
  const { selection, layer, layerSlot, editable } = props;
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
        reset={260}
        onChange={(n) => shell.resize('right', n)}
      />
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
          {!!selection.length && (
            <LayerAlignmentTools
              studio
              count={selection.length}
              onAlign={
                selection.length > 1 && editable ? (mode) => alignFrames(props, mode) : undefined
              }
            />
          )}
          {frame ? (
            <FrameSection key={frame.id} frame={frame} props={props} />
          ) : selection.length ? (
            <StudioSection
              title={t('Selected artboards: {{count}}', { count: selection.length })}
            />
          ) : (
            <CanvasSection {...props} />
          )}
        </fieldset>
      )}
      {frame && props.footer}
    </aside>
  );
}
