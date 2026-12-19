import type { ContextProjectionView } from '@shared/contextMemoryIpc';
import { RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ContextProjectionModal } from '@/components/chat/ContextProjectionModal';
import { formatTokenCount } from '@/components/chat/contextProjectionLayout';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSessionsStore } from '@/stores/sessions';
import { computeStats } from '@/stores/sessions/stats';
import { ContextMapView } from './ContextMapView';
import type { ContextMapClass } from './contextMapTreemap';

/**
 * Right SidePanel "Context & todos" tab modeled after ruagent's ContextTab.
 * Adapts smoothly from single-column narrow inspector to balanced two-column layout when wide.
 */
export function ContextSideView({ conversationId }: { conversationId: string }) {
  const { t } = useI18n();
  const conversation = useSessionsStore((s) => s.conversations[conversationId]);
  const occupancy = conversation?.occupancy;
  const messages = conversation?.messages;
  const messageCount = messages?.length ?? 0;
  const started = conversation?.started === true;
  const status = conversation?.status;
  const unstarted = Boolean(conversation && !started && messageCount === 0 && !occupancy);
  const estimatedWindow = conversation?.contextWindowEstimated === true;
  const sessionStats = useMemo(() => (messages ? computeStats(messages) : undefined), [messages]);
  const [projection, setProjection] = useState<ContextProjectionView | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [initialBlockId, setInitialBlockId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (unstarted) {
      setError(null);
      setProjection(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await window.electronAPI.contextEngine.projection(conversationId);
      if (!res.ok) {
        if (res.error === 'Conversation not found' && messageCount === 0) {
          setError(null);
          setProjection(null);
        } else {
          setError(res.error);
          setProjection(null);
        }
      } else {
        setProjection(res.projection);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [conversationId, unstarted, messageCount]);

  // Auto-refresh projection when a session starts, messages arrive, or a turn settles.
  useEffect(() => {
    void started;
    void messageCount;
    void status;
    void load();
  }, [load, started, messageCount, status]);

  const mapClasses = useMemo<ContextMapClass[]>(() => {
    if (occupancy?.buckets) {
      const b = occupancy.buckets;
      return [
        {
          key: 'policy',
          label: t('System & policy'),
          tokens: (b.system ?? 0) + (b.instructions ?? 0) + (b.skills ?? 0),
        },
        { key: 'tools', label: t('Tool definitions'), tokens: b.tools ?? 0 },
        { key: 'memory', label: t('Memory'), tokens: b.projectMemory ?? 0 },
        { key: 'history', label: t('History & summary'), tokens: b.compaction ?? 0 },
        { key: 'conversation', label: t('Conversation'), tokens: b.conversation ?? 0 },
        { key: 'runtime', label: t('Runtime & reminders'), tokens: b.reminders ?? 0 },
      ];
    }
    if (projection) {
      return [
        { key: 'conversation', label: t('Conversation'), tokens: projection.projectedTokens },
      ];
    }
    return [];
  }, [occupancy?.buckets, projection, t]);

  const working = projection?.workingState;
  const todos = working?.todos ?? [];
  const hasMapData = Boolean(occupancy || (projection && projection.projectedTokens > 0));

  return (
    <div
      className="@container flex h-full min-h-0 flex-col bg-background"
      data-slot="context-side-view"
    >
      <div className="flex h-8 shrink-0 items-center justify-end gap-1 border-line border-b px-2.5">
        <button
          type="button"
          data-open-context-visualizer=""
          onClick={() => {
            setInitialBlockId(null);
            setModalOpen(true);
          }}
          className="inline-flex h-6 items-center rounded-[4px] px-2 text-[calc(11.5rem/14)] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {t('View context')}
        </button>
        <button
          type="button"
          aria-label={t('Refresh')}
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex size-6 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          <RotateCw className={cn('size-3', loading && 'animate-spin')} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && <p className="px-4 pt-3 text-[calc(11.5rem/14)] text-destructive">{error}</p>}

        {/* Narrow (<680px): single clean vertical column; Wide (>=680px): balanced two-column grid */}
        <div className="grid grid-cols-1 divide-y divide-line @min-[680px]:grid-cols-[minmax(0,1.25fr)_minmax(260px,0.75fr)] @min-[680px]:divide-x @min-[680px]:divide-y-0">
          {/* Primary column: Context composition treemap */}
          <section className="space-y-3 px-4 py-3.5">
            <h3 className="font-medium text-[calc(11.5rem/14)] text-muted-foreground">
              {t('Context composition')}
            </h3>
            {hasMapData ? (
              <ContextMapView
                estimate={occupancy?.used ?? projection?.projectedTokens ?? 0}
                capacity={occupancy?.contextWindow ?? 0}
                estimatedWindow={estimatedWindow}
                lastActualInput={projection?.calibration.lastActual}
                cacheHitPercent={sessionStats?.cacheHitPercent ?? null}
                classes={mapClasses}
              />
            ) : (
              <p className="text-[calc(12rem/14)] text-muted-foreground">
                {loading
                  ? t('Loading…')
                  : unstarted
                    ? t('Send a message to start tracking context.')
                    : t('No context data yet')}
              </p>
            )}
            {projection && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-line border-t pt-2.5 text-[calc(11.5rem/14)] text-muted-foreground tabular-nums">
                <span>
                  {t('Projected history')} {formatTokenCount(projection.projectedTokens)}
                </span>
                <span>
                  {t('Raw history')} {formatTokenCount(projection.rawTokens)}
                </span>
                <span>
                  {t('Messages')} {projection.rawCount}
                </span>
                <span>
                  {projection.calibration.calibrated
                    ? `${t('Calibrated')} (${t('Samples')} ${projection.calibration.sampleCount})`
                    : t('Uncalibrated')}
                </span>
              </div>
            )}
          </section>

          {/* Secondary column: Todos, Working state, Compression blocks */}
          <div className="divide-y divide-line">
            <section className="px-4 py-3.5">
              <h3 className="mb-2 font-medium text-[calc(11.5rem/14)] text-muted-foreground">
                {t('Todos (rev {{rev}})', { rev: working?.revision ?? 0 })}
              </h3>
              {todos.length === 0 ? (
                <p className="text-[calc(12rem/14)] text-muted-foreground">{t('No todos')}</p>
              ) : (
                <ul className="space-y-1.5">
                  {todos.map((todo) => (
                    <li key={todo.id} className="flex items-start gap-2 text-[calc(12.5rem/14)]">
                      <span
                        aria-hidden
                        className={cn(
                          'mt-1.5 size-1.5 shrink-0 rounded-full',
                          todo.status === 'open' ? 'bg-warning' : 'bg-muted-foreground'
                        )}
                      />
                      <span
                        className={cn(
                          'min-w-0 flex-1',
                          todo.status !== 'open'
                            ? 'text-muted-foreground line-through'
                            : 'text-foreground/90'
                        )}
                      >
                        {todo.body}
                        {todo.before_delivery && (
                          <span className="ml-1 text-[calc(11rem/14)] text-muted-foreground">
                            ({t('before_delivery')})
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {working && (working.goal || working.notes) && (
              <section className="space-y-2.5 px-4 py-3.5">
                {working.goal && (
                  <div>
                    <h3 className="mb-1 font-medium text-[calc(11.5rem/14)] text-muted-foreground">
                      {t('Goal')}
                    </h3>
                    <p className="whitespace-pre-wrap text-[calc(12rem/14)] text-foreground/90">
                      {working.goal}
                    </p>
                  </div>
                )}
                {working.notes && (
                  <div>
                    <h3 className="mb-1 font-medium text-[calc(11.5rem/14)] text-muted-foreground">
                      {t('Notes')}
                    </h3>
                    <p className="whitespace-pre-wrap text-[calc(12rem/14)] text-foreground/90">
                      {working.notes}
                    </p>
                  </div>
                )}
              </section>
            )}

            <section className="px-4 py-3.5">
              <h3 className="mb-2 font-medium text-[calc(11.5rem/14)] text-muted-foreground">
                {t('Compression blocks')} ({projection?.blocks.length ?? 0})
              </h3>
              {!projection || projection.blocks.length === 0 ? (
                <p className="text-[calc(12rem/14)] text-muted-foreground">
                  {t('No compression blocks recorded.')}
                </p>
              ) : (
                <ul className="space-y-1">
                  {projection.blocks.map((block) => (
                    <li key={block.id}>
                      <button
                        type="button"
                        data-context-side-block={block.id}
                        onClick={() => {
                          setInitialBlockId(block.id);
                          setModalOpen(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-[calc(12rem/14)] transition-colors hover:bg-muted"
                      >
                        <span className="shrink-0 font-mono text-[calc(11rem/14)] text-muted-foreground">
                          {block.id}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-foreground/90">
                          {block.topic}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </div>

      <ContextProjectionModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        conversationId={conversationId}
        occupancy={occupancy}
        initialBlockId={initialBlockId}
      />
    </div>
  );
}
