import { useTranslation } from '@vetta-org/plugin-sdk';
import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { LayerActions } from '../vetta/src/canvas/LayerFields';
import { FillFields } from '../vetta/src/canvas/LayerPaintFields';
import { notify } from '../vetta/src/plugin-context';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { AutoLayoutSection } from './AutoLayoutSection';
import { StudioSection, StudioSwitch } from './controls';
import { useControlStrings } from './controls/strings';
import { frameRoot } from './frame-root';
import { StudioInspectorActionContext } from './StudioShell';

export function FrameRootControls({
  session,
  id,
  editable,
  revision,
  onEdit,
}: {
  session: DesignSession;
  id: string;
  editable: boolean;
  revision: number;
  onEdit(): void;
}) {
  const { t } = useTranslation();
  const tr = useControlStrings();
  const { layoutRequest } = useContext(StudioInspectorActionContext);
  const handled = useRef(layoutRequest);
  const [source, setSource] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: source may change through iframe HMR or undo without changing id.
  useEffect(() => {
    let current = true;
    void session
      .readFrameSource(id)
      .then((text) => {
        if (current) setSource(text);
      })
      .catch(() => {
        if (current) setSource(undefined);
      });
    return () => {
      current = false;
    };
  }, [session, id, revision, generation]);
  const root = useMemo(() => (source ? frameRoot(id, source) : null), [id, source]);
  const actions: LayerActions = {
    preview() {},
    commit(change) {
      if (!editable || busy || !change.style || !source || !root) return;
      const next = root.apply(change.style);
      if (!next) {
        notify({ variant: 'warning', message: t('layer.invalid') });
        return;
      }
      if (next === source) return;
      setBusy(true);
      void session
        .saveLayerEdit(id, source, next)
        .then((saved) => {
          if (!saved) notify({ variant: 'warning', message: t('layer.conflict') });
          else onEdit();
        })
        .catch((error) => notify({ message: t('layer.failed'), error }))
        .finally(() => {
          setBusy(false);
          setGeneration((n) => n + 1);
        });
    },
  };
  const activate = useEffectEvent(() => {
    const enabled = ['flex', 'inline-flex'].includes(String(root?.layer.style.display));
    actions.commit({ style: { display: enabled ? 'block' : 'flex' } });
  });
  useEffect(() => {
    if (layoutRequest === handled.current) return;
    if (!editable || busy) {
      handled.current = layoutRequest;
      return;
    }
    if (!root) return;
    handled.current = layoutRequest;
    activate();
  }, [layoutRequest, root, busy, editable]);
  if (!root || !source) return null;
  const background = root.layer.style.background ?? root.layer.style.backgroundColor;
  return (
    <fieldset
      disabled={busy}
      data-frame-root=""
      className="flex min-w-0 flex-col disabled:opacity-60"
    >
      <div className="flex items-center justify-between px-3 pb-2.5">
        {tr('Clip content')}
        <StudioSwitch
          label={tr('Clip content')}
          checked={root.layer.style.overflow === 'hidden'}
          onChange={(checked) =>
            actions.commit({ style: { overflow: checked ? 'hidden' : 'visible' } })
          }
        />
      </div>
      <StudioSection>
        <AutoLayoutSection layer={root.layer} actions={actions} />
      </StudioSection>
      <StudioSection>
        <FillFields css={typeof background === 'string' ? background : 'none'} actions={actions} />
      </StudioSection>
    </fieldset>
  );
}
