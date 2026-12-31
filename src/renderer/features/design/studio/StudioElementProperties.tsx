import { useTranslation } from '@vetta-org/plugin-sdk';
import { ArrowDown, ArrowUp, RotateCcw, Trash2 } from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import type { ElementProperties } from '../vetta/src/canvas/ElementLayers';
import { LayerAlignmentTools } from '../vetta/src/canvas/LayerAlignmentTools';
import { ToolButton } from '../vetta/src/canvas/LayerFields';
import { LayerProperties } from '../vetta/src/canvas/LayerProperties';
import type { LayerAlignment } from '../vetta/src/canvas/layer-align';
import { NoteComposer } from '../vetta/src/canvas/NoteSurface';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import { StudioSection, StudioSegmented } from './controls';

type Props = ComponentProps<typeof ElementProperties> & {
  layers?: readonly EditableLayer[];
  onAlign?(mode: LayerAlignment): void;
};

/** Rendered multi-selection only has a verified position command, never a shared style target. */
export function StudioElementProperties({
  layer,
  layers,
  item,
  actions,
  waiting,
  onAlign,
  reset,
  structure,
  editShared,
  caps,
  onReplace,
}: Props) {
  const { t } = useTranslation();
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
      ) : count > 1 ? (
        <StudioSection title={`${count} · ${t('layer.align.selection')}`}>
          {!onAlign && <span className="text-muted-foreground">{t('layer.arrangeTransform')}</span>}
        </StudioSection>
      ) : (
        <>
          {(reset || (structure && caps?.delete) || shared) && (
            <StudioSection
              title={<span title={item.source}>{layer.name || t(`layer.${layer.kind}`)}</span>}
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
