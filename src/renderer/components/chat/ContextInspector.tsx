import type { SessionStats } from '@shared/sessionStats';
import type { ContextOccupancy, ContextOccupancyBucketId } from '@shared/types/agent';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSessionsStore } from '@/stores/sessions';
import { formatTokens } from '@/stores/sessions/stats';
import { ContextProjectionModal } from './ContextProjectionModal';
import { effectiveContextLimit } from './usageSegments';

const BUCKET_LABELS: Record<Exclude<ContextOccupancyBucketId, 'projectMemory'>, string> = {
  system: 'System prompt',
  instructions: 'Enabled instructions',
  skills: 'Enabled skills',
  tools: 'Tool definitions',
  conversation: 'Conversation',
  compaction: 'Compaction summary',
  reminders: 'Reminders',
};

const BUCKET_COLORS: Record<Exclude<ContextOccupancyBucketId, 'projectMemory'>, string> = {
  system: 'var(--usage-series-4)',
  instructions: 'var(--usage-series-5)',
  skills: 'var(--usage-series-3)',
  tools: 'var(--usage-series-2)',
  conversation: 'var(--usage-series-1)',
  compaction: 'var(--usage-series-6)',
  reminders: 'var(--warning)',
};

/** 面板底部的手动压缩按钮。忙碌中也可点：worker 排队，本轮收束后自动执行。 */
function CompactButton({ conversationId }: { conversationId: string }) {
  const { t } = useI18n();
  const compaction = useSessionsStore((s) => s.conversations[conversationId]?.compaction);
  const workspaceMigrating = useSessionsStore(
    (s) => s.conversations[conversationId]?.workspaceMigrating
  );
  const started = useSessionsStore((s) => s.conversations[conversationId]?.started);
  if (!started) return null;
  const label =
    compaction === 'running'
      ? t('Compacting…')
      : compaction === 'queued'
        ? t('Compacts after this turn')
        : t('Compact context');
  return (
    <button
      type="button"
      disabled={Boolean(compaction || workspaceMigrating)}
      className="w-full rounded-[6px] border border-border px-2.5 py-1.5 text-[calc(11.5rem/14)] font-medium text-foreground/90 transition-colors hover:bg-muted disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent"
      onClick={() => useSessionsStore.getState().compact(conversationId)}
    >
      {label}
    </button>
  );
}

export function ContextInspector({
  occupancy,
  conversationId,
  estimatedWindow = false,
  stats,
}: {
  occupancy?: ContextOccupancy;
  conversationId?: string;
  /** 窗口是兜底值：写成 ~128K，别让占比看起来像精确数字 */
  estimatedWindow?: boolean;
  stats?: SessionStats;
}) {
  const { t } = useI18n();
  const [projectionOpen, setProjectionOpen] = useState(false);
  if (!occupancy) {
    return (
      <p className="px-3 py-2 text-[calc(11.5rem/14)] text-muted-foreground">
        {t('Context occupancy unavailable until the session starts')}
      </p>
    );
  }

  const effectiveLimit = effectiveContextLimit(occupancy);
  const windowSize = effectiveLimit > 0 ? effectiveLimit : undefined;
  const totalWindow =
    occupancy.contextWindow && occupancy.contextWindow > 0 ? occupancy.contextWindow : undefined;
  const outputReserve =
    occupancy.autonomous && windowSize && totalWindow && windowSize < totalWindow
      ? totalWindow - windowSize
      : 0;
  const percent =
    occupancy.percent ??
    (windowSize ? Math.min(100, Math.round((occupancy.used / windowSize) * 100)) : undefined);
  const percentTone =
    occupancy.autonomous?.restricted ||
    occupancy.autonomous?.zone === 'high' ||
    (percent !== undefined && percent >= 90)
      ? 'text-destructive'
      : occupancy.autonomous?.zone === 'warning' || (percent !== undefined && percent >= 70)
        ? 'text-warning'
        : 'text-foreground';

  const bucketEntries = (Object.keys(BUCKET_LABELS) as (keyof typeof BUCKET_LABELS)[]).map(
    (id) => ({
      id,
      label: BUCKET_LABELS[id],
      color: BUCKET_COLORS[id],
      tokens: occupancy.buckets[id] ?? 0,
    })
  );
  const barDenom =
    windowSize && windowSize > 0 ? Math.max(windowSize, occupancy.used) : occupancy.used;
  const hasTelemetry =
    stats &&
    (stats.tokensPerSecond !== null || stats.cacheHitPercent !== null || stats.ttftAvgMs !== null);

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <div className="flex items-baseline justify-between gap-2 text-[calc(12rem/14)]">
        <span className="font-medium tabular-nums text-foreground">
          {formatTokens(occupancy.used)}
          {windowSize ? ` / ${estimatedWindow ? '~' : ''}${formatTokens(windowSize)}` : ' · ?'}
          {percent !== undefined && (
            <span className={cn('ml-1.5 font-semibold', percentTone)}>{percent}%</span>
          )}
        </span>
        <span className="text-[calc(11rem/14)] text-muted-foreground">{t('Estimate')}</span>
      </div>

      {barDenom > 0 && (
        <div className="flex h-[6px] w-full overflow-hidden rounded-full bg-muted" aria-hidden>
          {bucketEntries.map((b) => {
            if (b.tokens <= 0) return null;
            const widthPct = (b.tokens / barDenom) * 100;
            return (
              <span
                key={b.id}
                style={{ width: `${widthPct}%`, backgroundColor: b.color }}
                className="h-full shrink-0 transition-[width]"
              />
            );
          })}
        </div>
      )}

      {outputReserve > 0 && windowSize && totalWindow && (
        <p className="text-[calc(11rem/14)] text-muted-foreground tabular-nums">
          {t(
            'Input capacity {{capacity}} of {{window}} window ({{reserved}} reserved for output)',
            {
              capacity: formatTokens(windowSize),
              window: `${estimatedWindow ? '~' : ''}${formatTokens(totalWindow)}`,
              reserved: formatTokens(outputReserve),
            }
          )}
        </p>
      )}

      {hasTelemetry && (
        <div className="grid grid-cols-3 gap-1.5 rounded-[8px] border border-border/70 bg-muted/35 px-2.5 py-1.5 tabular-nums">
          <div className="min-w-0">
            <div className="text-[calc(10rem/14)] text-muted-foreground">{t('Speed')}</div>
            <div className="truncate text-[calc(12rem/14)] font-semibold text-foreground">
              {stats.tokensPerSecond !== null ? `${stats.tokensPerSecond} tok/s` : '—'}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[calc(10rem/14)] text-muted-foreground">{t('Cache')}</div>
            <div className="truncate text-[calc(12rem/14)] font-semibold text-foreground">
              {stats.cacheHitPercent !== null ? `${stats.cacheHitPercent}%` : '—'}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[calc(10rem/14)] text-muted-foreground">TTFT</div>
            <div className="truncate text-[calc(12rem/14)] font-semibold text-foreground">
              {stats.ttftAvgMs !== null ? `${(stats.ttftAvgMs / 1000).toFixed(2)}s` : '—'}
            </div>
          </div>
        </div>
      )}

      {occupancy.compactionModelMismatch && (
        <p className="rounded-[6px] border border-warning/30 bg-warning/5 px-2 py-1 text-[calc(11rem/14)] text-foreground">
          {t('Current summary was produced by another model family')}
        </p>
      )}
      {occupancy.compactedMessageCount > 0 && (
        <div className="flex items-center justify-between gap-2 text-[calc(11rem/14)] text-muted-foreground">
          <p>
            {t('{{count}} older messages are folded into the summary', {
              count: occupancy.compactedMessageCount,
            })}
          </p>
          {conversationId && occupancy.compactionEntryId && (
            <button
              type="button"
              className="shrink-0 font-medium text-[var(--usage-accent-fg)] hover:underline"
              onClick={() => {
                void useSessionsStore
                  .getState()
                  .forkFromEntry(conversationId, occupancy.compactionEntryId!);
              }}
            >
              {t('Conversation branch')}
            </button>
          )}
        </div>
      )}
      {/*
        Main 下发的当前分支有效清除量；只陈述已清除的结果数与字符数，
        不给 token / 成本节省结论，缺统计时不编造 0。
      */}
      {occupancy.microcompact !== undefined && occupancy.microcompact.results > 0 && (
        <p className="text-[calc(11rem/14)] text-muted-foreground">
          {t('Microcompaction: {{count}} results cleared · {{chars}} characters removed', {
            count: occupancy.microcompact.results,
            chars: occupancy.microcompact.charsRemoved,
          })}
        </p>
      )}
      <ul className="flex flex-col gap-1.5">
        {bucketEntries.map((bucket) => {
          const share = occupancy.used > 0 ? Math.round((bucket.tokens / occupancy.used) * 100) : 0;
          return (
            <li key={bucket.id} className="flex items-center gap-2 text-[calc(11rem/14)]">
              <span
                aria-hidden
                className="size-[6px] shrink-0 rounded-full"
                style={{ backgroundColor: bucket.color }}
              />
              <span className="w-28 shrink-0 truncate text-muted-foreground">
                {t(bucket.label)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block h-1 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full"
                    style={{ width: `${share}%`, backgroundColor: bucket.color }}
                  />
                </span>
              </span>
              <span className="w-10 shrink-0 text-right tabular-nums text-foreground">
                {formatTokens(bucket.tokens)}
              </span>
            </li>
          );
        })}
      </ul>
      {conversationId && (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            className="w-full rounded-[6px] border border-border px-2.5 py-1.5 text-[calc(11.5rem/14)] font-medium text-foreground/90 transition-colors hover:bg-muted"
            onClick={() => setProjectionOpen(true)}
          >
            {t('Inspect context projection')}
          </button>
          <CompactButton conversationId={conversationId} />
          <ContextProjectionModal
            open={projectionOpen}
            onOpenChange={setProjectionOpen}
            conversationId={conversationId}
            occupancy={occupancy}
          />
        </div>
      )}
    </div>
  );
}
