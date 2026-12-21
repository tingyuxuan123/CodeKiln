import type { ContextReport, ContextReportResult } from '@shared/contextMemoryIpc';
import { RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextProjectionModal } from '@/components/chat/ContextProjectionModal';
import { formatTokenCount } from '@/components/chat/contextProjectionLayout';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSessionsStore } from '@/stores/sessions';
import { ContextMapView } from './ContextMapView';
import { contextReportView } from './contextReportView';

function ReportDetails({
  report,
  view,
}: {
  report: ContextReport;
  view: ReturnType<typeof contextReportView>;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const sections = [
    { id: 'warnings', title: t('Context warnings'), text: view.warnings.join('\n') },
    {
      id: 'intent-reminders',
      title: t('Intent reminders'),
      text: report.intentReminders.join('\n'),
    },
    {
      id: 'before-delivery-intents',
      title: t('Before-delivery intents'),
      text: report.beforeDeliveryIntents.map((todo) => todo.body).join('\n'),
    },
  ];
  return (
    <div className="order-3 min-w-0 divide-y divide-line border-line border-b text-[calc(12rem/14)] text-muted-foreground @min-[680px]:border-b-0">
      <section className="px-4 py-3">
        <h3 className="mb-2 font-medium">{t('Largest items')}</h3>
        {report.largest.length ? (
          <ul className="space-y-1 tabular-nums">
            {report.largest.map((item) => (
              <li key={item.ref} className="flex justify-between gap-2 px-1.5">
                <span className="truncate text-foreground/85">{item.ref}</span>
                <span>{formatTokenCount(item.tokens)}</span>
              </li>
            ))}
          </ul>
        ) : (
          t('No entries')
        )}
      </section>
      {sections.map(({ id, title, text }) => (
        <section key={id} data-slot={id} className="px-4 py-3">
          <h3 className="mb-2 font-medium">{title}</h3>
          <p
            className={cn(
              'whitespace-pre-wrap [overflow-wrap:anywhere]',
              text && 'text-foreground/85'
            )}
          >
            {text || t('No entries')}
          </p>
        </section>
      ))}
      <details className="px-4 py-3" onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary className="cursor-pointer hover:text-foreground">
          {t('Full report (JSON)')}
        </summary>
        {expanded && (
          <pre className="mt-2 max-h-96 select-text overflow-auto rounded-md bg-muted/50 p-2 font-mono text-[calc(11rem/14)] text-foreground/85">
            {JSON.stringify({ ...report, ...view }, null, 2)}
          </pre>
        )}
      </details>
    </div>
  );
}

/**
 * Right SidePanel "Context & todos" tab modeled after ruagent's ContextTab.
 * Adapts smoothly from single-column narrow inspector to balanced two-column layout when wide.
 */
export function ContextSideView({ conversationId }: { conversationId: string }) {
  return <ConversationContext key={conversationId} conversationId={conversationId} />;
}

function ConversationContext({ conversationId }: { conversationId: string }) {
  const { t } = useI18n();
  const conversation = useSessionsStore((s) => s.conversations[conversationId]);
  const occupancy = conversation?.occupancy;
  const messageCount = conversation?.messages?.length ?? 0;
  const started = conversation?.started === true;
  const status = conversation?.status;
  const unstarted = Boolean(conversation && !started && messageCount === 0 && !occupancy);
  const estimatedWindow = conversation?.contextWindowEstimated === true;
  const [data, setData] = useState<Extract<ContextReportResult, { ok: true }> | null>(null);
  const request = useRef(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [initialBlockId, setInitialBlockId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const generation = ++request.current;
    if (unstarted) {
      setError(null);
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await window.electronAPI.contextEngine.report(conversationId);
      if (generation !== request.current) return;
      if (!res.ok) {
        if (res.error !== 'Conversation not found' || messageCount !== 0) setError(res.error);
        setData(null);
      } else {
        setData(res);
      }
    } catch {
      if (generation !== request.current) return;
      setError('Could not load the context report.');
      setData(null);
    } finally {
      if (generation === request.current) setLoading(false);
    }
  }, [conversationId, unstarted, messageCount]);

  // Read only the aggregate report. The full projection is loaded on demand by the modal.
  useEffect(() => {
    void started;
    void messageCount;
    void status;
    void load();
    return () => {
      request.current++;
    };
  }, [load, started, messageCount, status]);

  const report = data?.report;
  const last = report?.lastRequest;
  const view = useMemo(() => contextReportView(report, occupancy, t), [report, occupancy, t]);
  const working = data?.workingState ?? occupancy?.autonomous?.working;
  const todos = working?.todos ?? [];
  const hasMapData = view.contextMap.estimate > 0;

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
        {error && <p className="px-4 pt-3 text-[calc(11.5rem/14)] text-destructive">{t(error)}</p>}

        {/* Narrow (<680px): single clean vertical column; Wide (>=680px): balanced two-column grid */}
        <div className="grid grid-cols-1 @min-[680px]:grid-cols-[minmax(0,1.25fr)_minmax(260px,0.75fr)]">
          {/* Primary column: Context composition treemap */}
          <section className="order-2 min-w-0 space-y-3 border-line border-y px-4 py-3.5 @min-[680px]:order-first @min-[680px]:border-y-0 @min-[680px]:border-r">
            <h3 className="font-medium text-[calc(11.5rem/14)] text-muted-foreground">
              {t('Context composition')}
            </h3>
            {hasMapData ? (
              <ContextMapView
                {...view.contextMap}
                estimatedWindow={estimatedWindow}
                lastActualInput={last?.actualInput}
                cacheHitPercent={
                  last?.cachedRead !== undefined && last.actualInput > 0
                    ? Math.round((100 * last.cachedRead) / last.actualInput)
                    : null
                }
                lastCachedRead={last?.cachedRead}
                lastCacheWrite={last?.cacheWrite}
                series={report?.series}
                reconstructed={report?.seriesSource === 'reconstructed'}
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
            {report && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-line border-t pt-2.5 text-[calc(11.5rem/14)] text-muted-foreground tabular-nums">
                <span>
                  {t('Projected history')} {formatTokenCount(report.projectedTokens)}
                </span>
                <span>
                  {t('Raw history')} {formatTokenCount(report.rawTokens)}
                </span>
                <span>
                  {t('Messages')} {report.rawCount}
                </span>
                <span>
                  {report.calibration.calibrated
                    ? `${t('Calibrated')} (${t('Samples')} ${report.calibration.sampleCount})`
                    : t('Uncalibrated')}
                </span>
              </div>
            )}
          </section>

          {/* Keep the report below the map on narrow panels and alongside it when wide. */}
          <div className="contents min-w-0 divide-line @min-[680px]:block @min-[680px]:divide-y">
            <section className="order-1 px-4 py-3.5 [overflow-wrap:anywhere]">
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
              <section className="order-4 space-y-2.5 px-4 py-3.5 [overflow-wrap:anywhere]">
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

            <section className="order-5 min-w-0 px-4 py-3.5">
              <h3 className="mb-2 font-medium text-[calc(11.5rem/14)] text-muted-foreground">
                {t('Compression blocks')} ({data?.blocks.length ?? 0})
              </h3>
              {!data || data.blocks.length === 0 ? (
                <p className="text-[calc(12rem/14)] text-muted-foreground">
                  {t('No compression blocks recorded.')}
                </p>
              ) : (
                <ul className="space-y-1">
                  {data.blocks.map((block) => (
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
            {report && <ReportDetails report={report} view={view} />}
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
