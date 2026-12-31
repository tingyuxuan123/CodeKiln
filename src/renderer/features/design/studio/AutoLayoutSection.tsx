import { useTranslation } from '@vetta-org/plugin-sdk';
import {
  ArrowDown,
  ArrowRight,
  FlipHorizontal,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Plus,
  Rows3,
  Scaling,
  Scan,
  WrapText,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { type LayerActions, LayerChoice, NumberField } from '../vetta/src/canvas/LayerFields';
import type { EditableLayer, LayerStyle } from '../vetta/src/vetd/layer-source';
import { StudioSegmented } from './controls';
import { useIsStudio } from './ThemeTokensContext';
import { useStudioStrings } from './useStudioStrings';

export type LayerControlProps = { layer: EditableLayer; actions: LayerActions };
export const optionClass =
  'inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-[var(--vetd-selected)] aria-pressed:bg-selection aria-pressed:text-selection-foreground';

export function SizeModes({
  layer,
  actions,
  widthMode,
  heightMode,
}: LayerControlProps & { widthMode?: string; heightMode?: string }) {
  const { t } = useStudioStrings();
  const studio = useIsStudio();
  const Modes = studio ? StudioSegmented : LayerChoice;
  return (
    <>
      {(['width', 'height'] as const).map((axis) => {
        const width = axis === 'width';
        const size = layer.style[axis];
        const mode =
          (width ? widthMode : heightMode) ?? (typeof size === 'number' ? 'fixed' : size);
        return (
          <Modes
            key={axis}
            label={t(width ? 'Width mode' : 'Height mode')}
            value={String(mode)}
            options={[
              {
                value: 'fixed',
                label: t(width ? 'Fixed width' : 'Fixed height'),
                icon: <LockKeyhole size={12} />,
              },
              { value: '100%', label: t('Fill container'), icon: <Maximize2 size={12} /> },
              { value: 'fit-content', label: t('Fit content'), icon: <Minimize2 size={12} /> },
              { value: 'auto', label: t('Auto'), icon: <Scaling size={12} /> },
            ]}
            onChange={(next) => {
              actions.commit({ style: { [axis]: next === 'fixed' ? size : next } });
            }}
          />
        );
      })}
    </>
  );
}

export type EdgeMode = 'all' | 'axis' | 'side';
export function EdgeModes({
  name,
  mode,
  set,
}: {
  name: 'stroke' | 'padding';
  mode: EdgeMode;
  set(mode: EdgeMode): void;
}) {
  const { t: vt } = useTranslation();
  const { t } = useStudioStrings();
  const text =
    name === 'stroke'
      ? { all: t('Uniform stroke'), axis: t('Stroke by axis'), side: t('Stroke by side') }
      : { all: t('Uniform padding'), axis: t('Padding by axis'), side: vt('layer.splitPadding') };
  return (
    <div className="flex items-center gap-0.5">
      {(
        [
          ['all', Rows3],
          ['axis', FlipHorizontal],
          ['side', Scan],
        ] as const
      ).map(([value, Icon]) => (
        <button
          key={value}
          type="button"
          aria-pressed={mode === value}
          title={text[value]}
          className={optionClass}
          aria-label={text[value]}
          onClick={() => set(mode === value ? 'all' : value)}
        >
          <Icon size={14} />
        </button>
      ))}
    </div>
  );
}

const sides = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const;
function PaddingFields({ layer: { style }, actions }: LayerControlProps) {
  const { t } = useStudioStrings();
  const values = sides.map((name) => style[name] ?? style.padding ?? 0);
  const mixed = new Set(values).size > 1;
  const [mode, set] = useState<EdgeMode>(mixed ? 'side' : 'all');
  return (
    <div className="grid grid-cols-2 gap-1.5">
      <div className="col-span-2 flex items-center justify-between gap-1">
        {mode === 'all' ? (
          <NumberField
            name="padding"
            value={mixed ? null : values[0]}
            actions={actions}
            patch={(size) => ({ style: Object.fromEntries(sides.map((side) => [side, size])) })}
          />
        ) : (
          <span className="text-muted-foreground">{t('Padding')}</span>
        )}
        <EdgeModes name="padding" mode={mode} set={set} />
      </div>
      {mode === 'side' &&
        sides.map((name, i) => (
          <NumberField
            key={name}
            name={name}
            value={values[i]}
            actions={actions}
            patch={(n) => ({ style: { [name]: n } })}
          />
        ))}
      {mode === 'axis' &&
        [1, 0].map((i) => (
          <NumberField
            key={i}
            name={i ? 'paddingX' : 'paddingY'}
            label={t(i ? 'Horizontal padding' : 'Vertical padding')}
            short={i ? '↔' : '↕'}
            value={values[i] === values[i + 2] ? values[i] : null}
            actions={actions}
            patch={(n) => ({ style: { [sides[i]]: n, [sides[i + 2]]: n } })}
          />
        ))}
    </div>
  );
}

const positions = ['flex-start', 'center', 'flex-end'];
const labels = [
  'Align top left',
  'Align top center',
  'Align top right',
  'Align middle left',
  'Align middle center',
  'Align middle right',
  'Align bottom left',
  'Align bottom center',
  'Align bottom right',
];
function AlignmentGrid({ style, apply }: { style: LayerStyle; apply(style: LayerStyle): void }) {
  const { t } = useStudioStrings();
  const column = String(style.flexDirection).startsWith('column');
  const reverse = String(style.flexDirection).endsWith('reverse');
  return (
    <div className="grid size-[72px] shrink-0 grid-cols-3 rounded-md bg-muted/65">
      {labels.map((name, index) => {
        const row = Math.floor(index / 3),
          col = index % 3;
        const main = column ? row : col,
          cross = column ? col : row;
        const justifyContent = positions[reverse ? 2 - main : main];
        const alignItems = positions[style.flexWrap === 'wrap-reverse' ? 2 - cross : cross];
        const active =
          (style.justifyContent ?? 'flex-start') === justifyContent &&
          style.alignItems === alignItems;
        return (
          <button
            key={name}
            type="button"
            className={`${optionClass} group`}
            aria-label={t(name)}
            title={t(name)}
            aria-pressed={active}
            onClick={() => apply({ justifyContent, alignItems })}
          >
            <span
              className={
                active
                  ? 'size-2 rounded-sm bg-current'
                  : 'size-1 rounded-full bg-current opacity-60 group-hover:opacity-100'
              }
            />
          </button>
        );
      })}
    </div>
  );
}

export function AutoLayoutSection({
  layer,
  actions,
  flow,
}: LayerControlProps & { flow?: boolean }) {
  const { t } = useStudioStrings();
  const { style } = layer;
  const flex = style.display === 'flex' || style.display === 'inline-flex';
  const apply = (next: LayerStyle) => actions.commit({ style: next });
  const spread = style.justifyContent === 'space-between';
  const wrap = style.flexWrap === 'wrap' || style.flexWrap === 'wrap-reverse';
  const studio = useIsStudio();
  return (
    <section className="flex flex-col gap-2 text-xs">
      <div className="flex items-center gap-1">
        <h4 className="mr-auto whitespace-nowrap font-medium">{t('Auto layout')}</h4>
        {flex && (
          <>
            {studio ? (
              <StudioSegmented
                label={t('Auto layout')}
                value={String(style.flexDirection ?? 'row').startsWith('column') ? 'column' : 'row'}
                className="w-[56px]"
                options={[
                  { value: 'row', label: t('Horizontal layout'), icon: <ArrowRight size={14} /> },
                  { value: 'column', label: t('Vertical layout'), icon: <ArrowDown size={14} /> },
                ]}
                onChange={(flexDirection) => apply({ flexDirection })}
              />
            ) : (
              (
                [
                  ['row', 'Horizontal layout', ArrowRight],
                  ['column', 'Vertical layout', ArrowDown],
                ] as const
              ).map(([value, label, Icon]) => (
                <button
                  type="button"
                  key={value}
                  className={optionClass}
                  title={t(label)}
                  aria-label={t(label)}
                  aria-pressed={String(style.flexDirection ?? 'row').startsWith(value)}
                  onClick={() => apply({ flexDirection: value })}
                >
                  <Icon size={14} />
                </button>
              ))
            )}
            <button
              type="button"
              aria-label={t('Wrap items')}
              title={t('Wrap items')}
              className={optionClass}
              aria-pressed={wrap}
              onClick={() => apply({ flexWrap: wrap ? 'nowrap' : 'wrap' })}
            >
              <WrapText size={14} />
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={t(flex ? 'Remove auto layout' : 'Enable auto layout')}
          className={optionClass}
          onClick={() => apply({ display: flex ? 'block' : 'flex' })}
        >
          {flex ? <X size={14} /> : <Plus size={14} />}
        </button>
      </div>
      {flex && (
        <div className="flex items-center gap-2">
          <AlignmentGrid style={style} apply={apply} />
          <div className="grid min-w-0 flex-1 gap-1.5">
            <LayerChoice
              label={t('Gap mode')}
              value={spread ? 'space-between' : 'fixed'}
              options={[
                { value: 'fixed', label: t('Fixed gap') },
                { value: 'space-between', label: t('Space between') },
              ]}
              onChange={(value) =>
                apply({ justifyContent: value === 'fixed' ? 'flex-start' : 'space-between' })
              }
            />
            {wrap ? (
              <div className="grid grid-cols-2 gap-1">
                {['columnGap', 'rowGap'].map((name, i) => (
                  <NumberField
                    key={name}
                    name={name}
                    label={t(i ? 'Row gap' : 'Column gap')}
                    short={i ? '↕' : '↔'}
                    value={style[name] ?? style.gap ?? 0}
                    actions={actions}
                    patch={(n) => ({ style: { [name]: n } })}
                  />
                ))}
              </div>
            ) : (
              <NumberField
                name="gap"
                label={t('Gap')}
                value={
                  style.gap ??
                  (String(style.flexDirection).startsWith('column')
                    ? style.rowGap
                    : style.columnGap) ??
                  0
                }
                actions={actions}
                patch={(gap) => {
                  const next: LayerStyle =
                    style.columnGap !== undefined || style.rowGap !== undefined
                      ? { columnGap: gap, rowGap: gap }
                      : { gap };
                  return { style: next };
                }}
              />
            )}
          </div>
        </div>
      )}
      {(flex || flow) && <PaddingFields layer={layer} actions={actions} />}
      <details>
        <summary className="cursor-pointer py-0.5 text-[11px] text-muted-foreground hover:text-foreground">
          {t('Limits and flex')}
        </summary>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          {(
            [
              ['minWidth', 'Minimum width', 'W ≥'],
              ['maxWidth', 'Maximum width', 'W ≤'],
              ['minHeight', 'Minimum height', 'H ≥'],
              ['maxHeight', 'Maximum height', 'H ≤'],
              ['flexGrow', 'Flex grow', '↔ +'],
              ['flexShrink', 'Flex shrink', '↔ −'],
            ] as const
          ).map(([name, label, short]) => (
            <NumberField
              key={name}
              name={name}
              label={t(label)}
              short={short}
              value={style[name] ?? (name === 'flexGrow' ? 0 : name === 'flexShrink' ? 1 : '')}
              actions={actions}
              patch={(n) => ({ style: { [name]: n } })}
            />
          ))}
          <div className="col-span-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            {t('Item alignment')}
            <LayerChoice
              value={String(style.alignSelf ?? 'auto')}
              label={t('Item alignment')}
              onChange={(alignSelf) => apply({ alignSelf })}
              options={(
                [
                  ['auto', 'Auto'],
                  ['flex-start', 'Align start'],
                  ['center', 'Middle'],
                  ['flex-end', 'Align end'],
                  ['stretch', 'Stretch'],
                  ['baseline', 'Baseline'],
                ] as const
              ).map(([value, name]) => ({ value, label: t(name) }))}
            />
          </div>
        </div>
      </details>
    </section>
  );
}
