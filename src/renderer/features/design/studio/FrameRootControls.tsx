import { useTranslation } from '@vetta-org/plugin-sdk';
import { useEffect, useMemo, useState } from 'react';
import { ColorField, type LayerActions } from '../vetta/src/canvas/LayerFields';
import { notify } from '../vetta/src/plugin-context';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { AutoLayoutSection } from './AutoLayoutSection';
import { frameRoot } from './frame-root';

export function FrameRootControls({
  session,
  id,
  revision,
  onEdit,
}: {
  session: DesignSession;
  id: string;
  revision: number;
  onEdit(): void;
}) {
  const { t } = useTranslation();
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
  if (!root || !source) return null;
  const actions: LayerActions = {
    preview() {},
    commit(change) {
      if (busy || !change.style) return;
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
  const background = root.layer.style.background ?? root.layer.style.backgroundColor;
  return (
    <fieldset
      disabled={busy}
      data-frame-root=""
      className="flex min-w-0 flex-col gap-3 border-t border-border/60 pt-3 disabled:opacity-60"
    >
      <h3 className="font-medium">{t('layer.background')}</h3>
      <ColorField
        name="background"
        value={typeof background === 'string' ? background : ''}
        patch={(value) => ({ style: { background: value } })}
        actions={actions}
      />
      <AutoLayoutSection layer={root.layer} actions={actions} />
    </fieldset>
  );
}
