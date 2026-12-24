import { fileChangeStats } from '@shared/fileChangeStats';
import type { TurnDiffResult } from '@shared/types/fileChanges';
import { useEffect, useMemo, useState } from 'react';
import type { TurnFileChange } from './turnFileChanges';

/** Cards only need a historical read for repeated changes with truncated endpoints.
 * Discard the full response after counting; only the open review keeps large texts. */
export function useTurnDiffFiles(
  conversationId: string,
  files: TurnFileChange[],
  mode: 'stats' | 'review'
) {
  const request = useMemo(() => {
    const pending = files.filter(
      (file) => file.refs && (mode === 'review' || file.refs.length > 1 || file.partialTurn)
    );
    if (!pending.length) return null;
    return { conversationId, files: pending.map((file) => file.refs ?? []), pending };
  }, [conversationId, files, mode]);
  const [loaded, setLoaded] = useState<{ request: typeof request; files: TurnFileChange[] }>();

  useEffect(() => {
    if (!request) return;
    let active = true;
    const finish = (result: TurnDiffResult) => {
      if (!active) return;
      active = false;
      clearTimeout(timeout);
      const resolved = new Map<TurnFileChange, TurnFileChange>();
      if (result.ok) {
        request.pending.forEach((file, index) => {
          const snapshot = result.files[index];
          if (!snapshot) return;
          const stats =
            mode === 'stats' ||
            file.partialTurn ||
            !file.firstChangedLine ||
            file.refs?.length !== 1
              ? fileChangeStats(snapshot.oldText, snapshot.newText)
              : undefined;
          resolved.set(file, {
            ...file,
            ...stats,
            largeRewrite: stats ? stats.largeRewrite : file.largeRewrite,
            ...(mode === 'review' ? { snapshot } : {}),
          });
        });
      }
      setLoaded({ request, files: files.map((file) => resolved.get(file) ?? file) });
    };
    const timeout = setTimeout(() => finish({ ok: false }), 15_000);
    void Promise.resolve()
      .then(() =>
        window.electronAPI.agent.readTurnDiff({
          conversationId: request.conversationId,
          files: request.files,
        })
      )
      .then(finish, () => finish({ ok: false }));
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [request, files, mode]);
  return request && loaded?.request === request
    ? { files: loaded.files, loading: false }
    : { files, loading: !!request };
}
