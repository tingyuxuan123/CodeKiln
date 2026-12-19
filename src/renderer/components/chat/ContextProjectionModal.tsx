import type { ContextProjectionView } from '@shared/contextMemoryIpc';
import { CheckCircle2, Circle, RefreshCw, XCircle } from 'lucide-react';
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
import { Tabs, TabsList, TabsPanel, TabsTab } from '@/components/ui/tabs';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

interface ContextProjectionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
}

const TODO_ICON = {
  open: Circle,
  done: CheckCircle2,
  dropped: XCircle,
} as const;

const TODO_ICON_CLASS = {
  open: 'text-info',
  done: 'text-success',
  dropped: 'text-muted-foreground',
} as const;

export function ContextProjectionModal({
  open,
  onOpenChange,
  conversationId,
}: ContextProjectionModalProps) {
  const { t } = useI18n();
  const [projection, setProjection] = useState<ContextProjectionView | null>(null);
  const [activeTab, setActiveTab] = useState<'working' | 'blocks' | 'messages'>('working');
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
      <DialogPopup className="max-h-[84vh] max-w-[820px]">
        <DialogHeader>
          <DialogTitle>{t('Context projection')}</DialogTitle>
          <DialogDescription>
            {t(
              'Read-only view of working state, budget calibration, compression blocks, and message refs.'
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          {loading && !projection && (
            <p className="text-[calc(12.5rem/14)] text-muted-foreground">{t('Loading…')}</p>
          )}
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-[calc(12rem/14)] text-destructive"
            >
              {error}
            </div>
          )}
          {!loading && !error && !projection && (
            <p className="text-[calc(12.5rem/14)] text-muted-foreground">
              {t('No context projection available for this conversation yet.')}
            </p>
          )}
          {projection && (
            <>
              <section className="space-y-2.5" data-slot="projection-summary">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded-xl border border-line bg-card px-3.5 py-2.5">
                    <div className="text-[calc(11rem/14)] text-muted-foreground">
                      {t('Raw messages')}
                    </div>
                    <div className="mt-0.5 font-semibold text-[calc(17rem/14)] text-foreground tabular-nums">
                      {projection.rawCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-line bg-card px-3.5 py-2.5">
                    <div className="text-[calc(11rem/14)] text-muted-foreground">
                      {t('Visible messages')}
                    </div>
                    <div className="mt-0.5 font-semibold text-[calc(17rem/14)] text-foreground tabular-nums">
                      {projection.visibleCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-line bg-card px-3.5 py-2.5">
                    <div className="text-[calc(11rem/14)] text-muted-foreground">
                      {t('Active blocks')}
                    </div>
                    <div className="mt-0.5 font-semibold text-[calc(17rem/14)] text-foreground tabular-nums">
                      {projection.activeBlockCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-line bg-card px-3.5 py-2.5">
                    <div className="text-[calc(11rem/14)] text-muted-foreground">
                      {t('Superseded blocks')}
                    </div>
                    <div className="mt-0.5 font-semibold text-[calc(17rem/14)] text-foreground tabular-nums">
                      {projection.supersededBlockCount}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-muted/30 px-3 py-2 text-[calc(11.5rem/14)]">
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

              <Tabs
                value={activeTab}
                onValueChange={(value) => {
                  if (value === 'working' || value === 'blocks' || value === 'messages') {
                    setActiveTab(value);
                  }
                }}
                className="gap-3"
              >
                <TabsList aria-label={t('Context projection')}>
                  <TabsTab value="working" data-projection-tab="working">
                    {t('Working state')}
                  </TabsTab>
                  <TabsTab value="blocks" data-projection-tab="blocks">
                    {t('Compression blocks')} ({projection.blocks.length})
                  </TabsTab>
                  <TabsTab value="messages" data-projection-tab="messages">
                    {t('Raw messages')} ({projection.messages.length})
                  </TabsTab>
                </TabsList>

                <TabsPanel
                  value="working"
                  className="space-y-3"
                  data-slot="projection-working-state"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-line bg-card p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[calc(11.5rem/14)] text-muted-foreground">
                          {t('Goal')}
                        </span>
                        <Badge variant="outline" size="sm" className="font-mono">
                          r{projection.workingState.revision}
                        </Badge>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap text-[calc(12.5rem/14)] leading-relaxed text-foreground">
                        {projection.workingState.goal || t('None')}
                      </p>
                    </div>
                    <div className="rounded-xl border border-line bg-card p-3.5">
                      <div className="font-medium text-[calc(11.5rem/14)] text-muted-foreground">
                        {t('Notes')}
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap text-[calc(12.5rem/14)] leading-relaxed text-foreground">
                        {projection.workingState.notes || t('None')}
                      </p>
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-line bg-card">
                    <div className="flex items-center justify-between border-line border-b bg-muted/25 px-3.5 py-2">
                      <span className="font-medium text-[calc(12rem/14)] text-foreground">
                        {t('Todos')} ({projection.workingState.todos.length})
                      </span>
                    </div>
                    {projection.workingState.todos.length === 0 ? (
                      <p className="px-3.5 py-4 text-[calc(12rem/14)] text-muted-foreground">
                        {t('None')}
                      </p>
                    ) : (
                      <ul className="divide-y divide-line">
                        {projection.workingState.todos.map((todo) => {
                          const StatusIcon = TODO_ICON[todo.status];
                          return (
                            <li
                              key={todo.id}
                              className="flex flex-wrap items-center gap-2.5 px-3.5 py-2.5 text-[calc(12.5rem/14)]"
                            >
                              <StatusIcon
                                className={cn('size-4 shrink-0', TODO_ICON_CLASS[todo.status])}
                                aria-hidden
                              />
                              <span
                                className={cn(
                                  'min-w-0 flex-1 text-foreground',
                                  todo.status === 'dropped' && 'text-muted-foreground line-through'
                                )}
                              >
                                {todo.body}
                              </span>
                              <span className="text-[calc(11rem/14)] text-muted-foreground">
                                {t(todo.status)}
                              </span>
                              {todo.before_delivery && (
                                <Badge variant="warning" size="sm">
                                  {t('before_delivery')}
                                </Badge>
                              )}
                              <code className="font-mono text-[calc(10.5rem/14)] text-muted-foreground">
                                {todo.id}
                              </code>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </TabsPanel>

                <TabsPanel value="blocks" className="space-y-2.5" data-slot="projection-blocks">
                  {projection.blocks.length === 0 ? (
                    <p className="rounded-xl border border-line border-dashed bg-card/40 px-4 py-8 text-center text-[calc(12.5rem/14)] text-muted-foreground">
                      {t('No compression blocks recorded.')}
                    </p>
                  ) : (
                    projection.blocks.map((block) => {
                      const superseded = supersededIds.has(block.id);
                      return (
                        <details
                          key={block.id}
                          className="rounded-xl border border-line bg-card px-4 py-3 text-[calc(12rem/14)]"
                        >
                          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2.5">
                            <Badge variant="secondary" size="sm" className="font-mono">
                              {block.id}
                            </Badge>
                            <span className="font-mono text-[calc(11rem/14)] text-muted-foreground tabular-nums">
                              {block.start_ref} → {block.end_ref}
                            </span>
                            <span
                              className={cn(
                                'inline-flex items-center gap-1.5 font-medium text-[calc(11.5rem/14)]',
                                superseded ? 'text-muted-foreground' : 'text-success'
                              )}
                            >
                              <span aria-hidden className="size-1.5 rounded-full bg-current" />
                              <span>{superseded ? t('Superseded') : t('Active')}</span>
                            </span>
                            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                              {block.topic}
                            </span>
                            {block.supersedes.length > 0 && (
                              <span className="font-mono text-[calc(10.5rem/14)] text-muted-foreground">
                                {t('Supersedes')}: {block.supersedes.join(', ')}
                              </span>
                            )}
                          </summary>
                          <p className="mt-3 whitespace-pre-wrap rounded-lg border border-line bg-muted/35 p-3 font-mono text-[calc(11.5rem/14)] leading-relaxed text-foreground">
                            {block.summary}
                          </p>
                        </details>
                      );
                    })
                  )}
                </TabsPanel>

                <TabsPanel value="messages" data-slot="projection-messages">
                  {projection.messages.length === 0 ? (
                    <p className="rounded-xl border border-line border-dashed bg-card/40 px-4 py-8 text-center text-[calc(12.5rem/14)] text-muted-foreground">
                      {t('No raw messages recorded.')}
                    </p>
                  ) : (
                    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
                      {projection.messages.map((msg) => (
                        <li
                          key={msg.ref}
                          className="flex flex-col gap-1 px-3.5 py-2.5 text-[calc(12rem/14)]"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="font-medium font-mono text-[calc(11.5rem/14)] text-foreground">
                              {msg.ref}
                            </code>
                            <Badge variant="secondary" size="sm">
                              {msg.role}
                            </Badge>
                            <span
                              className={cn(
                                'inline-flex items-center gap-1.5 text-[calc(11rem/14)]',
                                msg.archived ? 'text-muted-foreground' : 'text-info'
                              )}
                            >
                              <span aria-hidden className="size-1.5 rounded-full bg-current" />
                              <span>{msg.archived ? t('Archived') : t('Visible')}</span>
                            </span>
                            {msg.blockId && (
                              <Badge variant="outline" size="sm" className="font-mono">
                                {msg.blockId}
                              </Badge>
                            )}
                          </div>
                          <p className="line-clamp-2 break-words text-[calc(12rem/14)] text-muted-foreground">
                            {msg.preview || t('Empty message')}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </TabsPanel>
              </Tabs>
            </>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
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
