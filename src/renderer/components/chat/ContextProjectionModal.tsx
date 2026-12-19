import type { ContextProjectionView } from '@shared/contextMemoryIpc';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/i18n';

interface ContextProjectionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
}

const TODO_BADGE_VARIANT = {
  open: 'info',
  done: 'success',
  dropped: 'outline',
} as const;

export function ContextProjectionModal({
  open,
  onOpenChange,
  conversationId,
}: ContextProjectionModalProps) {
  const { t } = useI18n();
  const [projection, setProjection] = useState<ContextProjectionView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!conversationId) return;
    setLoading(true);
    setError(null);
    try {
      const result = await window.electronAPI.contextEngine.projection(conversationId);
      if (!result.ok) {
        setError(result.error);
        setProjection(null);
      } else {
        setProjection(result.projection);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProjection(null);
    } finally {
      setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  const supersededIds = useMemo(() => {
    const ids = new Set<string>();
    for (const block of projection?.blocks ?? []) {
      for (const id of block.supersedes) ids.add(id);
    }
    return ids;
  }, [projection?.blocks]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-[780px] max-h-[85vh]">
        <DialogHeader>
          <DialogTitle>{t('Context projection')}</DialogTitle>
          <DialogDescription>
            {t(
              'Read-only view of working state, budget calibration, compression blocks, and message refs.'
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-5">
          {loading && !projection && (
            <p className="text-muted-foreground text-[calc(12rem/14)]">{t('Loading…')}</p>
          )}
          {error && (
            <div className="rounded-[6px] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[calc(12rem/14)] text-destructive">
              {error}
            </div>
          )}
          {!loading && !error && !projection && (
            <p className="text-muted-foreground text-[calc(12rem/14)]">
              {t('No context projection available for this conversation yet.')}
            </p>
          )}
          {projection && (
            <>
              <section className="space-y-2" data-slot="projection-summary">
                <h3 className="font-semibold text-[calc(12.5rem/14)] text-foreground">
                  {t('Summary & budget calibration')}
                </h3>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-[6px] border border-border bg-muted/35 px-2.5 py-2">
                    <div className="text-[calc(10.5rem/14)] text-muted-foreground">
                      {t('Raw messages')}
                    </div>
                    <div className="font-semibold text-[calc(13rem/14)] tabular-nums">
                      {projection.rawCount}
                    </div>
                  </div>
                  <div className="rounded-[6px] border border-border bg-muted/35 px-2.5 py-2">
                    <div className="text-[calc(10.5rem/14)] text-muted-foreground">
                      {t('Visible messages')}
                    </div>
                    <div className="font-semibold text-[calc(13rem/14)] tabular-nums">
                      {projection.visibleCount}
                    </div>
                  </div>
                  <div className="rounded-[6px] border border-border bg-muted/35 px-2.5 py-2">
                    <div className="text-[calc(10.5rem/14)] text-muted-foreground">
                      {t('Active blocks')}
                    </div>
                    <div className="font-semibold text-[calc(13rem/14)] tabular-nums">
                      {projection.activeBlockCount}
                    </div>
                  </div>
                  <div className="rounded-[6px] border border-border bg-muted/35 px-2.5 py-2">
                    <div className="text-[calc(10.5rem/14)] text-muted-foreground">
                      {t('Superseded blocks')}
                    </div>
                    <div className="font-semibold text-[calc(13rem/14)] tabular-nums">
                      {projection.supersededBlockCount}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 rounded-[6px] border border-border bg-background px-3 py-2 text-[calc(11.5rem/14)]">
                  <Badge variant={projection.calibration.calibrated ? 'success' : 'outline'}>
                    {projection.calibration.calibrated ? t('Calibrated') : t('Uncalibrated')}
                  </Badge>
                  <span className="text-muted-foreground tabular-nums">
                    {t('Samples')}: {projection.calibration.sampleCount}
                  </span>
                  {projection.calibration.lastActual !== undefined && (
                    <span className="text-muted-foreground tabular-nums">
                      {t('Last actual')}: {projection.calibration.lastActual}
                    </span>
                  )}
                  {projection.calibration.lastLocal !== undefined && (
                    <span className="text-muted-foreground tabular-nums">
                      {t('Last local')}: {projection.calibration.lastLocal}
                    </span>
                  )}
                </div>
              </section>

              <section className="space-y-2" data-slot="projection-working-state">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-[calc(12.5rem/14)] text-foreground">
                    {t('Working state')}
                  </h3>
                  <Badge variant="outline" size="sm">
                    r{projection.workingState.revision}
                  </Badge>
                </div>
                <div className="space-y-2 rounded-[6px] border border-border bg-muted/20 p-3 text-[calc(12rem/14)]">
                  <div>
                    <div className="text-[calc(10.5rem/14)] font-medium text-muted-foreground">
                      {t('Goal')}
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap text-foreground">
                      {projection.workingState.goal || t('None')}
                    </p>
                  </div>
                  <div>
                    <div className="text-[calc(10.5rem/14)] font-medium text-muted-foreground">
                      {t('Notes')}
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap text-foreground">
                      {projection.workingState.notes || t('None')}
                    </p>
                  </div>
                  <div>
                    <div className="text-[calc(10.5rem/14)] font-medium text-muted-foreground">
                      {t('Todos')} ({projection.workingState.todos.length})
                    </div>
                    {projection.workingState.todos.length === 0 ? (
                      <p className="mt-0.5 text-muted-foreground">{t('None')}</p>
                    ) : (
                      <ul className="mt-1 space-y-1.5">
                        {projection.workingState.todos.map((todo) => (
                          <li
                            key={todo.id}
                            className="flex flex-wrap items-start gap-2 rounded-[5px] border border-border bg-background px-2.5 py-1.5"
                          >
                            <code className="text-[calc(10.5rem/14)] text-muted-foreground">
                              {todo.id}
                            </code>
                            <span className="min-w-0 flex-1 text-foreground">{todo.body}</span>
                            <Badge variant={TODO_BADGE_VARIANT[todo.status]} size="sm">
                              {t(todo.status)}
                            </Badge>
                            {todo.before_delivery && (
                              <Badge variant="warning" size="sm">
                                {t('before_delivery')}
                              </Badge>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </section>

              <section className="space-y-2" data-slot="projection-blocks">
                <h3 className="font-semibold text-[calc(12.5rem/14)] text-foreground">
                  {t('Compression blocks')} ({projection.blocks.length})
                </h3>
                {projection.blocks.length === 0 ? (
                  <p className="text-muted-foreground text-[calc(12rem/14)]">
                    {t('No compression blocks recorded.')}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {projection.blocks.map((block) => {
                      const superseded = supersededIds.has(block.id);
                      return (
                        <details
                          key={block.id}
                          className="rounded-[6px] border border-border bg-muted/20 px-3 py-2 text-[calc(12rem/14)]"
                        >
                          <summary className="flex cursor-pointer flex-wrap items-center gap-2 list-none">
                            <code className="font-medium text-foreground">{block.id}</code>
                            <span className="text-muted-foreground tabular-nums">
                              {block.start_ref}..{block.end_ref}
                            </span>
                            <Badge variant={superseded ? 'outline' : 'success'} size="sm">
                              {superseded ? t('Superseded') : t('Active')}
                            </Badge>
                            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                              {block.topic}
                            </span>
                            {block.supersedes.length > 0 && (
                              <span className="text-[calc(10.5rem/14)] text-muted-foreground">
                                {t('Supersedes')}: {block.supersedes.join(', ')}
                              </span>
                            )}
                          </summary>
                          <pre className="mt-2 whitespace-pre-wrap rounded-[5px] border border-border bg-background p-2.5 font-mono text-[calc(11.5rem/14)] leading-relaxed text-foreground">
                            {block.summary}
                          </pre>
                        </details>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="space-y-2" data-slot="projection-messages">
                <h3 className="font-semibold text-[calc(12.5rem/14)] text-foreground">
                  {t('Raw messages')} ({projection.messages.length})
                </h3>
                {projection.messages.length === 0 ? (
                  <p className="text-muted-foreground text-[calc(12rem/14)]">
                    {t('No raw messages recorded.')}
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {projection.messages.map((msg) => (
                      <li
                        key={msg.ref}
                        className="flex flex-col gap-1 rounded-[6px] border border-border bg-background px-2.5 py-2 text-[calc(11.5rem/14)]"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="font-medium text-foreground">{msg.ref}</code>
                          <Badge variant="secondary" size="sm">
                            {msg.role}
                          </Badge>
                          <Badge variant={msg.archived ? 'outline' : 'info'} size="sm">
                            {msg.archived ? t('Archived') : t('Visible')}
                          </Badge>
                          {msg.blockId && (
                            <Badge variant="outline" size="sm">
                              {msg.blockId}
                            </Badge>
                          )}
                        </div>
                        <p className="line-clamp-2 break-words text-muted-foreground">
                          {msg.preview || t('Empty message')}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="size-3.5" />
            {t('Refresh')}
          </Button>
          <Button size="sm" onClick={() => onOpenChange(false)}>
            {t('Close')}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
