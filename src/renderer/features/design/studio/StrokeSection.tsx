import { useTranslation } from '@vetta-org/plugin-sdk';
import { useState } from 'react';
import { ColorField, control, NumberField } from '../vetta/src/canvas/LayerFields';
import { parseStroke } from '../vetta/src/vetd/layer-style';
import { type EdgeMode, EdgeModes, type LayerControlProps } from './AutoLayoutSection';
import { useStudioStrings } from './useStudioStrings';

const sides = ['borderTop', 'borderRight', 'borderBottom', 'borderLeft'] as const;
const names = ['Top stroke', 'Right stroke', 'Bottom stroke', 'Left stroke'];
const empty = { width: 0, kind: 'solid', color: '#000000' };
const stroke = ({ width, kind, color }: typeof empty) =>
  width === 0 ? 'none' : `${width}px ${kind} ${color}`;

export function StrokeSection({ layer: { style }, actions }: LayerControlProps) {
  const { t: vt } = useTranslation();
  const { t } = useStudioStrings();
  const outline = parseStroke(style.outline);
  const border = parseStroke(style.border);
  const hasSides = sides.some((key) => style[key] !== undefined);
  const edges = sides.map(
    (key) => (style[key] === undefined ? border : parseStroke(style[key])) ?? empty
  );
  const source = outline ?? edges.find((edge) => edge.width > 0) ?? border ?? empty;
  const { width, kind, color } = source;
  const [mode, setMode] = useState<EdgeMode>(hasSides && !outline ? 'side' : 'all');
  const uniform = (value: typeof empty, outside = !!outline) => {
    const css = stroke(value);
    const fields = outside
      ? { outline: css, ...(border || hasSides || !outline ? { border: 'none' } : {}) }
      : { border: css, ...(outline ? { outline: 'none' } : {}) };
    return {
      style: {
        ...fields,
        ...(hasSides && Object.fromEntries(sides.map((side) => [side, outside ? 'none' : css]))),
      },
    };
  };
  const edgeWidth = (keys: number[], width: number) => ({
    style: Object.fromEntries(
      keys.map((index) => [
        sides[index],
        stroke({ ...(edges[index].width ? edges[index] : source), width }),
      ])
    ),
  });
  const paint = (change: Partial<typeof empty>) => {
    if (outline || !hasSides || !edges.some((edge) => edge.width))
      return uniform({ ...source, width: width || 1, ...change });
    // Update the active sides only; recoloring a single bottom rule must not add a full border.
    return {
      style: Object.fromEntries(
        edges.flatMap((edge, index) =>
          edge.width ? [[sides[index], stroke({ ...edge, ...change })]] : []
        )
      ),
    };
  };
  return (
    <section className="grid grid-cols-2 gap-2">
      <h4 className="self-center font-medium">{vt('layer.stroke')}</h4>
      <select
        className={`${control} text-xs`}
        aria-label={vt('layer.strokePosition')}
        value={outline ? 'outside' : 'inside'}
        onChange={(e) => {
          setMode('all');
          actions.commit(
            uniform({ ...source, width: width || 1 }, e.currentTarget.value === 'outside')
          );
        }}
      >
        <option value="inside">{vt('layer.strokeInside')}</option>
        <option value="outside">{vt('layer.strokeOutside')}</option>
      </select>
      {!outline && (
        <div className="col-span-2 flex items-center justify-between">
          <span className="text-muted-foreground">{vt('layer.strokeWidth')}</span>
          <EdgeModes name="stroke" mode={mode} set={setMode} />
        </div>
      )}
      {outline || mode === 'all' ? (
        <NumberField
          name="strokeWidth"
          value={!outline && edges.some((edge) => edge.width !== width) ? null : width}
          actions={actions}
          patch={(width) => uniform({ ...source, width })}
          unit="px"
        />
      ) : (
        <div className="col-span-2 grid grid-cols-2 gap-2">
          {(mode === 'side'
            ? [[0], [1], [2], [3]]
            : [
                [1, 3],
                [0, 2],
              ]
          ).map((keys) => {
            const index = keys[0];
            return (
              <NumberField
                key={index}
                name={sides[index]}
                label={t(
                  mode === 'side' ? names[index] : index ? 'Horizontal stroke' : 'Vertical stroke'
                )}
                short={mode === 'side' ? ['↑', '→', '↓', '←'][index] : index ? '↔' : '↕'}
                unit="px"
                actions={actions}
                value={
                  keys.every((i) => edges[i].width === edges[index].width)
                    ? edges[index].width
                    : null
                }
                patch={(width) => edgeWidth(keys, width)}
              />
            );
          })}
        </div>
      )}
      <select
        className={`${control} text-xs ${mode !== 'all' ? 'col-span-2' : ''}`}
        aria-label={vt('layer.strokeStyle')}
        value={kind}
        onChange={(e) => actions.commit(paint({ kind: e.currentTarget.value }))}
      >
        {['solid', 'dashed', 'dotted'].map((value) => (
          <option key={value} value={value}>
            {vt(`layer.${value}`)}
          </option>
        ))}
      </select>
      <div className="col-span-2">
        <ColorField
          name="strokeColor"
          value={color}
          actions={actions}
          patch={(color) => paint({ color })}
        />
      </div>
    </section>
  );
}
