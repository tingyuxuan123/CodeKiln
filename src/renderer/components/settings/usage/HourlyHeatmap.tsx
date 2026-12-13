import { localDayKey } from '@shared/usage/aggregate';
import { formatTokens } from '@shared/usage/format';
import type { UsageCalendar, UsageCalendarDay } from '@shared/usage/types';
import { Calendar } from 'lucide-react';
import * as React from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

type HeatmapMode = 'hourly' | 'calendar';

const WEEKDAY_KEYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const CALENDAR_ROW_KEYS = ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'] as const;
const CALENDAR_ROW_IDS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));
const LEVELS = [
  'bg-[var(--usage-hm-0)]',
  'bg-[var(--usage-hm-1)]',
  'bg-[var(--usage-hm-2)]',
  'bg-[var(--usage-hm-3)]',
  'bg-[var(--usage-hm-4)]',
  'bg-[var(--usage-hm-5)]',
] as const;

function levelOf(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return 1 + Math.min(LEVELS.length - 2, Math.floor((value / max) * (LEVELS.length - 1)));
}

function dateOf(key: string): Date {
  return new Date(`${key}T12:00:00`);
}

function prettyDay(key: string): string {
  return dateOf(key).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** 7×24 分时活跃 + 近 26 周日历活跃双模式热力图。 */
export function HourlyHeatmap({
  heatmap,
  heatmapCalls,
  calendar,
  selectedDay = '',
  onSelectDay,
}: {
  heatmap: number[][];
  heatmapCalls?: number[][];
  calendar?: UsageCalendar;
  selectedDay?: string;
  onSelectDay?: (day: string) => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = React.useState<HeatmapMode>('hourly');

  const maxHourly = Math.max(0, ...heatmap.flat());
  const hourTotals = new Array<number>(24).fill(0);
  let totalCalls = 0;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      hourTotals[h] += heatmap[d]?.[h] ?? 0;
      totalCalls += heatmapCalls?.[d]?.[h] ?? 0;
    }
  }
  let bestStart = 0;
  let bestSum = 0;
  for (let h = 0; h < 24; h++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += hourTotals[(h + k) % 24];
    if (sum > bestSum) {
      bestSum = sum;
      bestStart = h;
    }
  }
  const peakRange =
    bestSum > 0
      ? `${String(bestStart).padStart(2, '0')}:00–${String((bestStart + 4) % 24).padStart(2, '0')}:00`
      : '—';

  const calendarGrid = React.useMemo(() => {
    if (!calendar) return null;
    const dayMap = new Map<string, UsageCalendarDay>(calendar.days.map((d) => [d.date, d]));
    let maxCal = 0;
    for (const d of calendar.days) {
      if (d.tokens > maxCal) maxCal = d.tokens;
    }
    const endDate =
      calendar.days.length > 0 ? dateOf(calendar.days[calendar.days.length - 1].date) : new Date();
    const endDow = (endDate.getDay() + 6) % 7; // Mon = 0 .. Sun = 6
    const startDate = new Date(endDate);
    startDate.setDate(endDate.getDate() - endDow - 25 * 7);

    const months: Array<{ key: string; label: string }> = [];
    let prevM = -1;
    const rows: Array<
      Array<{ key: string; fut: boolean; tokens: number; calls: number; lv: number }>
    > = Array.from({ length: 7 }, () => []);

    for (let w = 0; w < 26; w++) {
      for (let r = 0; r < 7; r++) {
        const d = new Date(startDate);
        d.setDate(startDate.getDate() + w * 7 + r);
        const key = localDayKey(d.getTime());
        if (r === 0) {
          let label = '';
          if (d.getMonth() !== prevM) {
            prevM = d.getMonth();
            label = d.toLocaleDateString(undefined, { month: 'short' });
          }
          months.push({ key, label });
        }
        const fut = d.getTime() > endDate.getTime() + 43_200_000;
        const info = dayMap.get(key) ?? { date: key, tokens: 0, calls: 0 };
        rows[r].push({
          key,
          fut,
          tokens: info.tokens,
          calls: info.calls,
          lv: levelOf(info.tokens, maxCal),
        });
      }
    }
    return { months, rows };
  }, [calendar]);

  const scaleLegend = (
    <div className="inline-flex items-center gap-[4px] text-[calc(11rem/14)] text-muted-foreground">
      <span>{t('Less')}</span>
      {LEVELS.map((cls) => (
        <span key={cls} className={cn('inline-block size-[9px] rounded-[2px]', cls)} />
      ))}
      <span>{t('More')}</span>
    </div>
  );

  return (
    <section
      className="flex min-w-0 flex-col rounded-[12px] border border-border/80 bg-card p-[14px]"
      data-slot="usage-heatmap"
    >
      <div className="mb-[11px] flex flex-wrap items-center justify-between gap-[6px]">
        <div className="flex items-center gap-[6px]">
          <Calendar aria-hidden className="size-[14px] shrink-0 text-muted-foreground" />
          <h4 className="text-[calc(13rem/14)] font-semibold text-foreground">
            {mode === 'hourly' ? t('Activity by hour') : t('Calendar activity')}
          </h4>
        </div>
        {calendar && (
          <div className="inline-flex items-center gap-[2px] rounded-full bg-muted p-[2px]">
            <button
              type="button"
              aria-pressed={mode === 'hourly'}
              onClick={() => setMode('hourly')}
              className={cn(
                'rounded-full px-[7px] py-[2px] text-[calc(10.5rem/14)] font-medium transition-colors',
                mode === 'hourly'
                  ? 'bg-[var(--usage-accent-soft)] font-semibold text-[var(--usage-accent-fg)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t('Hourly')}
            </button>
            <button
              type="button"
              aria-pressed={mode === 'calendar'}
              onClick={() => setMode('calendar')}
              className={cn(
                'rounded-full px-[7px] py-[2px] text-[calc(10.5rem/14)] font-medium transition-colors',
                mode === 'calendar'
                  ? 'bg-[var(--usage-accent-soft)] font-semibold text-[var(--usage-accent-fg)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t('Calendar')}
            </button>
          </div>
        )}
      </div>

      {mode === 'hourly' || !calendarGrid ? (
        <div className="flex flex-1 flex-col justify-center">
          <div className="grid grid-cols-[calc(28rem/14)_minmax(0,1fr)] gap-x-2 gap-y-[3px]">
            {[1, 2, 3, 4, 5, 6, 0].map((weekday) => (
              <div key={WEEKDAY_KEYS[weekday]} className="contents">
                <span className="self-center text-[calc(10.5rem/14)] text-muted-foreground">
                  {t(WEEKDAY_KEYS[weekday])}
                </span>
                <div className="grid grid-cols-24 gap-[3px]">
                  {HOURS.map((label, hour) => {
                    const tok = heatmap[weekday]?.[hour] ?? 0;
                    const calls = heatmapCalls?.[weekday]?.[hour] ?? 0;
                    const title = calls
                      ? `${t(WEEKDAY_KEYS[weekday])} ${label}:00 · ${formatTokens(tok)} · ${calls.toLocaleString()} ${t('calls')}`
                      : `${t(WEEKDAY_KEYS[weekday])} ${label}:00 · ${formatTokens(tok)}`;
                    return (
                      <span
                        key={label}
                        title={title}
                        className={cn(
                          'h-[calc(15rem/14)] rounded-[3.5px] transition-shadow hover:ring-1 hover:ring-foreground/60',
                          LEVELS[levelOf(tok, maxHourly)]
                        )}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
            <span />
            <div className="grid grid-cols-8 text-[calc(10rem/14)] tabular-nums text-muted-foreground">
              {HOURS.filter((_, hour) => hour % 3 === 0).map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
          </div>

          <div className="mt-[10px] flex flex-wrap items-center justify-between gap-[8px] text-[calc(11rem/14)] tabular-nums text-muted-foreground">
            <span>
              {t('Peak')} <b className="font-medium text-foreground">{peakRange}</b>
              {totalCalls > 0 && ` · ${totalCalls.toLocaleString()} ${t('calls')}`}
            </span>
            {scaleLegend}
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-center">
          <div className="grid grid-cols-[18px_repeat(26,minmax(0,1fr))] gap-[2px] text-[calc(10rem/14)] text-muted-foreground">
            <span />
            {calendarGrid.months.map((m) => (
              <span key={m.key} className="whitespace-nowrap">
                {m.label}
              </span>
            ))}
          </div>
          <div className="mt-[3px] grid grid-cols-[18px_repeat(26,minmax(0,1fr))] items-center gap-[2px]">
            {calendarGrid.rows.map((row, rIdx) => (
              <div key={CALENDAR_ROW_IDS[rIdx]} className="contents">
                <span className="text-[calc(10rem/14)] text-muted-foreground">
                  {CALENDAR_ROW_KEYS[rIdx] ? t(CALENDAR_ROW_KEYS[rIdx]) : ''}
                </span>
                {row.map((cell) =>
                  cell.fut ? (
                    <span key={cell.key} />
                  ) : (
                    <button
                      key={cell.key}
                      type="button"
                      aria-pressed={selectedDay === cell.key}
                      onClick={() => onSelectDay?.(cell.key)}
                      title={
                        cell.calls > 0
                          ? `${prettyDay(cell.key)} · ${formatTokens(cell.tokens)} · ${cell.calls.toLocaleString()} ${t('calls')}`
                          : `${prettyDay(cell.key)} · ${t('No activity')}`
                      }
                      className={cn(
                        'aspect-square w-full rounded-[3px] transition-shadow hover:ring-1 hover:ring-foreground/70',
                        selectedDay === cell.key && 'ring-1.5 ring-foreground',
                        LEVELS[cell.lv]
                      )}
                    />
                  )
                )}
              </div>
            ))}
          </div>
          <div className="mt-[10px] flex flex-wrap items-center justify-between gap-[8px] text-[calc(11rem/14)] tabular-nums text-muted-foreground">
            <span>
              {t('26w active')}{' '}
              <b className="font-medium text-foreground">{calendar?.activeDays ?? 0}d</b> ·{' '}
              {t('Streak')}{' '}
              <b className="font-medium text-foreground">{calendar?.currentStreak ?? 0}d</b>
            </span>
            {scaleLegend}
          </div>
        </div>
      )}
    </section>
  );
}
