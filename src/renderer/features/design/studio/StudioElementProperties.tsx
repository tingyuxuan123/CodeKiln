import { useTranslation } from '@vetta-org/plugin-sdk';
import { ArrowDown, ArrowUp, RotateCcw, Trash2 } from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import type { ElementProperties } from '../vetta/src/canvas/ElementLayers';
import { LayerAlignmentTools } from '../vetta/src/canvas/LayerAlignmentTools';
import type { LayerBatchActions } from '../vetta/src/canvas/LayerEffects';
import { type LayerActions, ToolButton } from '../vetta/src/canvas/LayerFields';
import { LayerProperties } from '../vetta/src/canvas/LayerProperties';
import type { LayerAlignment } from '../vetta/src/canvas/layer-align';
import { NoteComposer } from '../vetta/src/canvas/NoteSurface';
import type { EditableLayer, LayerPatch } from '../vetta/src/vetd/layer-source';
import { StudioSection, StudioSegmented } from './controls';
import { drawingName } from './hand-drawn-layers';
import { useLeftRailStrings } from './left-rail-strings';

type Props = ComponentProps<typeof ElementProperties> & {
  layers?: readonly EditableLayer[];
  batch?: LayerBatchActions;
  onAlign?(mode: LayerAlignment): void;
};

// Never route multi-selection controls through the primary element's actions.
function selectionActions(
  layers: readonly EditableLayer[],
  batch: LayerBatchActions
): LayerActions {
  const patches = (patch: LayerPatch) => layers.map(({ index }) => ({ index, patch }));
  return {
    preview: (patch) => batch.preview(patch && patches(patch)),
    commit: (patch) => batch.commit(patches(patch)),
  };
}

export function StudioElementProperties({
  layer,
  layers,
  item,
  actions,
  batch,
  waiting,
  onAlign,
  reset,
  structure,
  editShared,
  caps,
  onReplace,
}: Props) {
  const { t } = useTranslation();
  const { t: rail } = useLeftRailStrings();
  const title =
    layer.name ||
    (layer.handDrawn
      ? layer.text?.trim() || drawingName(layer, item.key, item.tag, t, rail('Icon'))
      : t(`layer.${layer.kind}`));
  const [asking, setAsking] = useState(false);
  const count = layers?.length ?? 1;
  const shared =
    !!item.source &&
    !!item.tag &&
    editShared &&
    ((item.instances ?? 0) > 1 ||
      /^(?:components\/|frames\/_layout\.tsx:)/.test(item.source) ||
      caps?.direct === false);
  return (
    <>
      <LayerAlignmentTools studio count={count} onAlign={waiting ? undefined : onAlign} />
      {waiting ? (
        <p role="status" className="px-3 py-2 text-muted-foreground">
          {t('layer.waitRefresh')}
        </p>
      ) : layers && count > 1 ? (
        <>
          {!onAlign && (
            <p className="px-3 py-2 text-muted-foreground">{t('layer.arrangeTransform')}</p>
          )}
          {batch && (
            <LayerProperties
              layer={layer}
              layers={layers}
              flow={item}
              actions={selectionActions(layers, batch)}
              batch={batch}
              onAlign={onAlign}
            />
          )}
        </>
      ) : (
        <>
          {(reset || (structure && caps?.delete) || shared) && (
            <StudioSection
              title={<span title={item.source}>{title}</span>}
              actions={
                <>
                  {reset && (
                    <ToolButton name="resetElement" onClick={reset}>
                      <RotateCcw size={14} />
                    </ToolButton>
                  )}
                  {structure && caps?.delete && (
                    <>
                      <ToolButton
                        name="earlier"
                        disabled={!caps.earlier}
                        onClick={() => structure('earlier')}
                      >
                        <ArrowUp size={14} />
                      </ToolButton>
                      <ToolButton
                        name="later"
                        disabled={!caps.later}
                        onClick={() => structure('later')}
                      >
                        <ArrowDown size={14} />
                      </ToolButton>
                      <ToolButton name="delete" onClick={() => structure('delete')}>
                        <Trash2 size={14} />
                      </ToolButton>
                    </>
                  )}
                </>
              }
            >
              {shared && editShared && (
                <>
                  <StudioSegmented
                    label={t('layer.editShared')}
                    options={['onlyHere', 'editShared'].map((value) => ({
                      value,
                      label: t(`layer.${value}`),
                    }))}
                    value={asking ? 'editShared' : 'onlyHere'}
                    onChange={(value) => setAsking(value === 'editShared')}
                  />
                  {asking && (
                    <NoteComposer
                      placeholder={t('layer.sharedPlaceholder')}
                      submitLabel={t('layer.addSharedNote')}
                      onCancel={() => setAsking(false)}
                      onSubmit={(text) => {
                        editShared(text);
                        setAsking(false);
                      }}
                    />
                  )}
                </>
              )}
            </StudioSection>
          )}
          {!(asking && shared) && (
            <LayerProperties layer={layer} actions={actions} flow={item} onReplace={onReplace} />
          )}
        </>
      )}
    </>
  );
}
