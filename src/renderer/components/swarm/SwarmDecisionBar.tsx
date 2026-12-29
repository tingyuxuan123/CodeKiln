import type { SwarmViewSnapshot } from '@shared/swarm';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useI18n } from '@/i18n';
import { PixelBee } from './PixelBee';
import { SWARM_COORDINATOR_COLOR, swarmWorkerColor } from './pixelBeeData';

export interface SwarmDecisionBarProps {
  readonly conversationId: string;
  readonly view: SwarmViewSnapshot;
  readonly onOpenPanel: () => void;
}

export function SwarmDecisionBar({ conversationId, view, onOpenPanel }: SwarmDecisionBarProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, number[]>>({});

  const runAction = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (!res.ok) setError(res.error ?? t('Action failed'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (view.phase === 'paused' && view.pauseReason === 'app-restart') {
    return (
      <div
        role="region"
        data-swarm-decision-bar="restart"
        className="mb-2 flex flex-col gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-card-foreground shadow-xs"
      >
        <div className="flex items-center gap-2.5">
          <PixelBee kind="queen" color={SWARM_COORDINATOR_COLOR} state="paused" size={24} />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-[calc(13rem/14)] text-foreground">
              {t('Swarm paused after restart')}
            </div>
            <div className="text-[12px] text-muted-foreground">
              {t('Workers stay paused until you resume, or send a new message to redirect.')}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void runAction(() => window.electronAPI.swarm.end(conversationId))}
            >
              {t('End Swarm')}
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void runAction(() => window.electronAPI.swarm.resume(conversationId, 'continue'))
              }
            >
              {t('Continue')}
            </Button>
          </div>
        </div>
        {error && <div className="text-[12px] text-destructive">{error}</div>}
      </div>
    );
  }

  if (view.phase === 'ending' && view.unlandedMembers.length > 0) {
    const workerByName = new Map(view.workers.map((w) => [w.name, w]));
    const conflictKey = (seq: number) => `${conversationId}:${view.swarmId}:${seq}`;
    const hasSelection = view.workers.some(
      (w) => w.wholeFileConflict && choices[conflictKey(w.wholeFileConflict.seq)]?.length
    );
    return (
      <div
        role="region"
        data-swarm-decision-bar="unlanded"
        className="mb-2 flex flex-col gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 text-card-foreground shadow-xs"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <PixelBee kind="queen" color={SWARM_COORDINATOR_COLOR} state="waiting" size={24} />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-[calc(13rem/14)] text-foreground">
              {t('Unlanded worker changes remain')}
            </div>
            <div className="text-[12px] text-muted-foreground">
              {t('Choose whether to land or discard each worker copy before finishing.')}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="ghost" disabled={busy} onClick={onOpenPanel}>
              {t('Inspect')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || hasSelection}
              onClick={() =>
                void runAction(() =>
                  window.electronAPI.swarm.end(conversationId, { action: 'discard-all' })
                )
              }
            >
              {t('Discard all')}
            </Button>
            <Button
              size="sm"
              disabled={busy || hasSelection}
              onClick={() =>
                void runAction(() =>
                  window.electronAPI.swarm.end(conversationId, { action: 'land-all' })
                )
              }
            >
              {t('Land all')}
            </Button>
          </div>
        </div>

        <ul className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
          {view.unlandedMembers.map((memberName) => {
            const worker = workerByName.get(memberName);
            const color = worker ? swarmWorkerColor(worker.colorIndex) : SWARM_COORDINATOR_COLOR;
            const fileCount = worker?.unlandedFiles ?? 0;
            const conflict = worker?.wholeFileConflict;
            const key = conflictKey(conflict?.seq ?? 0);
            const indices = choices[key] ?? [];
            const resolving = Boolean(
              conflict && worker && ['working', 'waiting', 'queued'].includes(worker.state.kind)
            );
            return (
              <li key={memberName} className="flex flex-wrap items-center gap-2 text-[12px]">
                <PixelBee kind="worker" color={color} staticIcon size={18} />
                <span className="font-mono font-medium text-foreground">@{memberName}</span>
                {fileCount > 0 && (
                  <span className="text-muted-foreground">
                    {fileCount} {t('files changed')}
                  </span>
                )}
                <div className="ml-auto flex items-center gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || resolving || indices.length > 0}
                    onClick={() =>
                      void runAction(() =>
                        window.electronAPI.swarm.end(conversationId, {
                          action: 'resolve-one',
                          worker: memberName,
                          choice: 'discard',
                        })
                      )
                    }
                  >
                    {t('Discard')}
                  </Button>
                  <Button
                    size="xs"
                    disabled={busy || resolving}
                    onClick={() =>
                      void runAction(() =>
                        window.electronAPI.swarm.end(conversationId, {
                          action: 'resolve-one',
                          worker: memberName,
                          choice: 'land',
                          ...(conflict && indices.length
                            ? { keep: { swarmId: view.swarmId, seq: conflict.seq, indices } }
                            : {}),
                        })
                      )
                    }
                  >
                    {t('Land')}
                  </Button>
                </div>
                {conflict && (
                  <fieldset className="min-w-0 basis-full space-y-1.5 pl-5 text-muted-foreground">
                    <legend>
                      {resolving
                        ? t('Worker is resolving conflicts…')
                        : t(
                            'Keep the workspace version of selected files, then land this worker’s other changes.'
                          )}
                    </legend>
                    {conflict.files.map((file, index) => (
                      <div key={file} className="flex min-w-0 items-center gap-2">
                        <Checkbox
                          id={`${key}-${index}`}
                          aria-label={file}
                          disabled={busy || resolving}
                          checked={indices.includes(index)}
                          onCheckedChange={(checked) =>
                            setChoices((current) => {
                              const selected = current[key] ?? [];
                              return {
                                ...current,
                                [key]: checked
                                  ? [...selected, index]
                                  : selected.filter((i) => i !== index),
                              };
                            })
                          }
                        />
                        <label
                          htmlFor={`${key}-${index}`}
                          className="break-all font-mono text-foreground"
                        >
                          {file}
                        </label>
                      </div>
                    ))}
                  </fieldset>
                )}
              </li>
            );
          })}
        </ul>
        {error && <div className="text-[12px] text-destructive">{error}</div>}
      </div>
    );
  }

  return null;
}
