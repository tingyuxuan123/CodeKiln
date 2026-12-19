import type { ContextProjectionView } from '@shared/contextMemoryIpc';
import { RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ContextProjectionModal } from '@/components/chat/ContextProjectionModal';
import { formatTokenCount } from '@/components/chat/contextProjectionLayout';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSessionsStore } from '@/stores/sessions';

/**
 * Minimalist right SidePanel "Context & todos" tab modeled after ruagent's ContextTab.
 */
export function ContextSideView({ conversationId }: { conversationId: string }) {
  const { t } = useI18n();
  const occupancy = useSessionsStore((s) => s.conversations[conversationId]?.occupancy);
  const [projection, setProjection] = useState<ContextProjectionView | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [initialBlockId, setInitialBlockId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await window.electronAPI.contextEngine.projection(conversationId);
      if (!res.ok) {
        setError(res.error);
        setProjection(null);
      } else {
        setProjection(res.projection);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const working = projection?.workingState;
  const todos = working?.todos ?? [];

  return (
    <div className="h-full overflow-y-auto pb-4" data-slot="context-side-view">
      <div className="flex h-8 items-center justify-end gap-1 border-line border-b px-2">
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

      {error && <p className="px-3 pt-2 text-[calc(11.5rem/14)] text-destructive">{error}</p>}

      <section className="border-line border-t px-3 py-3 first:border-t-0">
        <h3 className="mb-2 font-medium text-[calc(11.5rem/14)] text-muted-foreground">
          {t('Todos')} (r{working?.revision ?? 0})
        </h3>
        {todos.length === 0 ? (
          <p className="text-[calc(12rem/14)] text-muted-foreground">{t('None')}</p>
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
        <section className="space-y-2 border-line border-t px-3 py-3">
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

      <section className="border-line border-t px-3 py-3">
        <h3 className="mb-2 font-medium text-[calc(11.5rem/14)] text-muted-foreground">
          {t('Context composition')}
        </h3>
        {projection ? (
          <dl className="space-y-1 text-[calc(12rem/14)]">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{t('Projected history')}</dt>
              <dd className="text-foreground/90 tabular-nums">
                {formatTokenCount(projection.projectedTokens)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{t('Raw history')}</dt>
              <dd className="text-foreground/90 tabular-nums">
                {formatTokenCount(projection.rawTokens)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{t('Messages')}</dt>
              <dd className="text-foreground/90 tabular-nums">{projection.rawCount}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{t('Calibrated')}</dt>
              <dd className="text-foreground/90 tabular-nums">
                {projection.calibration.calibrated
                  ? `${t('Samples')} ${projection.calibration.sampleCount}`
                  : t('Uncalibrated')}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="text-[calc(12rem/14)] text-muted-foreground">
            {loading ? t('Loading…') : t('None')}
          </p>
        )}
      </section>

      <section className="border-line border-t px-3 py-3">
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
                  <span className="min-w-0 flex-1 truncate text-foreground/90">{block.topic}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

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
