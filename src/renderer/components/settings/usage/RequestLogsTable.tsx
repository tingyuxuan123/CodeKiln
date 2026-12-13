import { formatCost, formatShare, formatTokens } from '@shared/usage/format';
import type { UsageLogFilter, UsageLogItem, UsageLogsResult } from '@shared/usage/types';
import * as React from 'react';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { formatEffortLabel } from './UsageFilterBar';

function formatLogTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const datePart = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${datePart} ${hh}:${mm}`;
}

function buildPageList(cur: number, total: number): Array<number | '…'> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (cur <= 4) return [1, 2, 3, 4, 5, '…', total];
  if (cur >= total - 3) return [1, '…', total - 4, total - 3, total - 2, total - 1, total];
  return [1, '…', cur - 1, cur, cur + 1, '…', total];
}

interface RequestLogsTableProps {
  logs: UsageLogsResult;
  logFilter: UsageLogFilter;
  logSearch: string;
  selectedDay: string;
  logSessionId: string;
  onLogFilterChange: (filter: UsageLogFilter) => void;
  onLogSearchChange: (search: string) => void;
  onClearDay: () => void;
  onToggleSession: (sessionId: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

export function RequestLogsTable({
  logs,
  logFilter,
  logSearch,
  selectedDay,
  logSessionId,
  onLogFilterChange,
  onLogSearchChange,
  onClearDay,
  onToggleSession,
  onPageChange,
  onPageSizeChange,
}: RequestLogsTableProps) {
  const { t } = useI18n();
  const [expandedId, setExpandedId] = React.useState<string>('');
  const [draftSearch, setDraftSearch] = React.useState(logSearch);
  const [jumpInput, setJumpInput] = React.useState('');
  const composingRef = React.useRef(false);
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    if (!composingRef.current) setDraftSearch(logSearch);
  }, [logSearch]);

  React.useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const scheduleSearch = (value: string) => {
    setDraftSearch(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      onLogSearchChange(value);
    }, 180);
  };

  const startIdx = logs.totalMatched > 0 ? (logs.page - 1) * logs.pageSize + 1 : 0;
  const endIdx = Math.min(logs.totalMatched, logs.page * logs.pageSize);
  const pageItems = buildPageList(logs.page, logs.totalPages);

  const commitJump = (raw: string) => {
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 1) return;
    const clamped = Math.min(logs.totalPages, Math.max(1, n));
    if (clamped !== logs.page) onPageChange(clamped);
    setJumpInput('');
  };

  return (
    <section className="min-w-0 space-y-[8px]" data-slot="usage-logs">
      <div className="flex flex-wrap items-center justify-between gap-[10px]">
        <div className="flex flex-wrap items-center gap-[8px]">
          <h4 className="text-[calc(14rem/14)] font-semibold text-foreground">
            {t('Request logs')}
          </h4>
          <input
            type="search"
            value={draftSearch}
            onCompositionStart={() => {
              composingRef.current = true;
              if (debounceRef.current) {
                clearTimeout(debounceRef.current);
                debounceRef.current = null;
              }
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              scheduleSearch(e.currentTarget.value);
            }}
            onChange={(e) => {
              const val = e.target.value;
              if (composingRef.current) {
                setDraftSearch(val);
              } else {
                scheduleSearch(val);
              }
            }}
            placeholder={t('Filter by session, model, project or error…')}
            aria-label={t('Filter by session, model, project or error…')}
            className="h-[calc(28rem/14)] w-[220px] max-w-full rounded-full border border-border/80 bg-card px-[11px] text-[calc(12rem/14)] text-foreground placeholder:text-muted-foreground outline-none transition-colors focus:border-[var(--usage-accent)]"
          />
          <div className="inline-flex items-center gap-[2px] rounded-full bg-muted p-[2px]">
            <button
              type="button"
              aria-pressed={logFilter === 'all'}
              onClick={() => onLogFilterChange('all')}
              className={cn(
                'rounded-full px-[8px] py-[2px] text-[calc(11rem/14)] font-medium transition-colors',
                logFilter === 'all'
                  ? 'bg-[var(--usage-accent-soft)] font-semibold text-[var(--usage-accent-fg)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t('All')}
            </button>
            <button
              type="button"
              aria-pressed={logFilter === 'error'}
              onClick={() => onLogFilterChange('error')}
              className={cn(
                'rounded-full px-[8px] py-[2px] text-[calc(11rem/14)] font-medium tabular-nums transition-colors',
                logFilter === 'error'
                  ? 'bg-[var(--usage-accent-soft)] font-semibold text-[var(--usage-accent-fg)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t('Errors')} {logs.errorCount}
            </button>
            <button
              type="button"
              aria-pressed={logFilter === 'slow'}
              onClick={() => onLogFilterChange('slow')}
              className={cn(
                'rounded-full px-[8px] py-[2px] text-[calc(11rem/14)] font-medium tabular-nums transition-colors',
                logFilter === 'slow'
                  ? 'bg-[var(--usage-accent-soft)] font-semibold text-[var(--usage-accent-fg)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t('Slow')}
              {logs.slowCount > 0 ? ` ${logs.slowCount}` : ''}
            </button>
          </div>
          {selectedDay && (
            <button
              type="button"
              onClick={onClearDay}
              className="inline-flex h-[calc(24rem/14)] items-center rounded-full bg-[var(--usage-accent-soft)] px-[9px] text-[calc(11rem/14)] font-medium text-[var(--usage-accent-fg)]"
            >
              {selectedDay} ×
            </button>
          )}
          {logSessionId && (
            <button
              type="button"
              onClick={() => onToggleSession(logSessionId)}
              className="inline-flex h-[calc(24rem/14)] items-center rounded-full bg-[var(--usage-accent-soft)] px-[9px] text-[calc(11rem/14)] font-medium text-[var(--usage-accent-fg)]"
            >
              {t('Single session')} ×
            </button>
          )}
        </div>
        <span className="text-[calc(12rem/14)] tabular-nums text-muted-foreground">
          {logs.totalMatched > 0
            ? t('Showing {{start}}–{{end}} of {{total}} requests', {
                start: startIdx,
                end: endIdx,
                total: logs.totalMatched.toLocaleString(),
              })
            : t('0 requests')}
        </span>
      </div>

      <p className="text-[calc(11.5rem/14)] text-muted-foreground">
        {t('Click any row to inspect output split, cache details and errors')}
      </p>

      <div className="overflow-hidden rounded-[12px] border border-border/80 bg-card tabular-nums">
        <div className="grid grid-cols-[92px_minmax(0,1fr)_64px_56px_54px] items-center gap-[8px] border-b border-line bg-muted/35 px-[14px] py-[8px] text-[calc(11rem/14)] font-medium text-muted-foreground @min-[42rem]/usage:grid-cols-[96px_minmax(0,1.25fr)_minmax(0,1.35fr)_64px_58px_68px_52px_62px]">
          <span>{t('Time')} ↓</span>
          <span>{t('Model')}</span>
          <span className="hidden @min-[42rem]/usage:block">{t('Project / Session')}</span>
          <span className="text-right">{t('Input')}</span>
          <span className="text-right">{t('Output')}</span>
          <span className="hidden text-right @min-[42rem]/usage:block">{t('Cache')}</span>
          <span className="hidden text-right @min-[42rem]/usage:block">{t('Hit %')}</span>
          <span className="text-right">{t('Latency')}</span>
        </div>

        {logs.items.length === 0 ? (
          <div className="py-[28px] text-center text-[calc(12.5rem/14)] text-muted-foreground">
            {t('No matching requests')}
          </div>
        ) : (
          <div className="divide-y divide-line">
            {logs.items.map((item) => (
              <LogRow
                key={item.id}
                item={item}
                open={expandedId === item.id}
                filteredSession={logSessionId === item.sessionId}
                onToggleOpen={() => setExpandedId((cur) => (cur === item.id ? '' : item.id))}
                onToggleSession={() => onToggleSession(item.sessionId)}
              />
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-[10px] border-t border-line px-[14px] py-[9px] text-[calc(12rem/14)] text-muted-foreground">
          <span>
            {t('Page {{page}} of {{total}}', { page: logs.page, total: logs.totalPages })}
          </span>
          <div className="flex flex-wrap items-center gap-[8px]">
            <div
              className="inline-flex items-center gap-[2px]"
              role="navigation"
              aria-label={t('Pagination')}
            >
              <button
                type="button"
                disabled={logs.page <= 1}
                onClick={() => onPageChange(Math.max(1, logs.page - 1))}
                aria-label={t('Previous page')}
                className="inline-flex h-[26px] min-w-[26px] items-center justify-center rounded-[6px] px-[6px] hover:bg-accent disabled:opacity-35"
              >
                ‹
              </button>
              {pageItems.map((p, idx) =>
                p === '…' ? (
                  <span
                    key={idx < 3 ? 'dots-left' : 'dots-right'}
                    className="px-[4px] text-muted-foreground/60"
                  >
                    ···
                  </span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    aria-current={p === logs.page ? 'page' : undefined}
                    onClick={() => onPageChange(p)}
                    className={cn(
                      'inline-flex h-[26px] min-w-[26px] items-center justify-center rounded-[6px] border px-[6px] transition-colors',
                      p === logs.page
                        ? 'border-[var(--usage-accent)] font-semibold text-[var(--usage-accent-fg)]'
                        : 'border-transparent hover:bg-accent text-foreground/85'
                    )}
                  >
                    {p}
                  </button>
                )
              )}
              <button
                type="button"
                disabled={logs.page >= logs.totalPages}
                onClick={() => onPageChange(Math.min(logs.totalPages, logs.page + 1))}
                aria-label={t('Next page')}
                className="inline-flex h-[26px] min-w-[26px] items-center justify-center rounded-[6px] px-[6px] hover:bg-accent disabled:opacity-35"
              >
                ›
              </button>
            </div>

            <Select
              items={{
                '10': `10 / ${t('page')}`,
                '20': `20 / ${t('page')}`,
                '50': `50 / ${t('page')}`,
                '100': `100 / ${t('page')}`,
              }}
              value={String(logs.pageSize)}
              onValueChange={(next) => {
                if (next != null) onPageSizeChange(Number(next));
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={t('Rows per page')}
                className="w-auto min-w-0 bg-card"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {[10, 20, 50, 100].map((sz) => (
                  <SelectItem key={sz} value={String(sz)}>
                    {sz} / {t('page')}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>

            {logs.totalPages > 7 && (
              <label className="inline-flex items-center gap-[5px]">
                <span>{t('Go to')}</span>
                <input
                  type="number"
                  min={1}
                  max={logs.totalPages}
                  value={jumpInput}
                  placeholder={String(logs.page)}
                  onChange={(e) => setJumpInput(e.target.value)}
                  onBlur={(e) => commitJump(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitJump(e.currentTarget.value);
                    }
                  }}
                  aria-label={t('Jump to page')}
                  className="h-[26px] w-[44px] rounded-[6px] border border-border bg-card px-[4px] text-center text-[calc(12rem/14)] text-foreground outline-none focus:border-[var(--usage-accent)]"
                />
              </label>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function LogRow({
  item,
  open,
  filteredSession,
  onToggleOpen,
  onToggleSession,
}: {
  item: UsageLogItem;
  open: boolean;
  filteredSession: boolean;
  onToggleOpen: () => void;
  onToggleSession: () => void;
}) {
  const { t } = useI18n();
  const isErr = item.stopReason === 'error' || Boolean(item.errorMessage);
  const hitCls =
    item.cacheHitRate >= 75
      ? 'text-success'
      : item.cacheHitRate >= 40
        ? 'text-warning'
        : 'text-destructive';
  const sessionLabel = item.sessionTitle || item.sessionId.slice(0, 8);
  const projectLabel = item.project || t('(no project)');
  const projSession = `${projectLabel} · ${sessionLabel}`;
  const replyTokens = Math.max(0, item.output - item.reasoning);

  return (
    <div className={cn(isErr && 'bg-destructive/[0.04]', open && 'bg-accent/35')}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggleOpen}
        className="grid min-h-[38px] w-full grid-cols-[92px_minmax(0,1fr)_64px_56px_54px] items-center gap-[8px] px-[14px] py-[7px] text-left text-[calc(12rem/14)] transition-colors hover:bg-accent/55 @min-[42rem]/usage:grid-cols-[96px_minmax(0,1.25fr)_minmax(0,1.35fr)_64px_58px_68px_52px_62px]"
      >
        <span className="truncate text-[calc(11.5rem/14)] text-muted-foreground">
          {formatLogTime(item.ts)}
        </span>
        <span className="flex min-w-0 items-center gap-[5px]">
          <span className="truncate font-medium text-foreground" title={item.model}>
            {item.model}
          </span>
          {item.isSubagent && (
            <span className="shrink-0 rounded-[4px] bg-muted px-[5px] py-[1px] text-[calc(10.5rem/14)] font-medium text-muted-foreground">
              {t('Subagent')}
            </span>
          )}
        </span>
        <span
          className="hidden truncate text-[calc(11.5rem/14)] text-muted-foreground @min-[42rem]/usage:block"
          title={projSession}
        >
          {projSession}
        </span>
        <span className="text-right text-foreground/85">{item.input.toLocaleString()}</span>
        <span className="text-right font-medium text-foreground">
          {isErr && item.output === 0 ? '—' : item.output.toLocaleString()}
        </span>
        <span className="hidden text-right text-muted-foreground @min-[42rem]/usage:block">
          {item.cacheRead.toLocaleString()}
        </span>
        <span className={cn('hidden text-right font-medium @min-[42rem]/usage:block', hitCls)}>
          {formatShare(item.cacheHitRate)}
        </span>
        <span className="text-right">
          {isErr ? (
            <span className="inline-block rounded-[4px] bg-destructive/12 px-[5px] py-[1px] text-[calc(10.5rem/14)] font-semibold text-destructive">
              ERR
            </span>
          ) : item.durationSec > 0 ? (
            <span className={cn(item.durationSec >= 15 ? 'text-warning' : 'text-foreground/85')}>
              {item.durationSec.toFixed(1)}s
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </span>
      </button>

      {open && (
        <div className="border-t border-line bg-muted/25 px-[16px] py-[12px] text-[calc(12rem/14)]">
          {isErr && (
            <div className="mb-[10px] rounded-r-[6px] border-l-2 border-destructive bg-destructive/10 px-[10px] py-[6px] break-words">
              <strong className="mr-[8px] text-destructive">ERROR</strong>
              <span className="font-mono text-[calc(11.5rem/14)] text-foreground">
                {item.errorMessage || t('Request failed')}
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-[12px] @min-[42rem]/usage:grid-cols-4">
            <div>
              <div className="text-[calc(11rem/14)] text-muted-foreground">
                {t('Latency & speed')}
              </div>
              <div className="mt-[2px] font-medium text-foreground">
                {item.durationSec > 0 ? `${item.durationSec.toFixed(1)}s` : '—'}
                {item.tps > 0 ? ` · ${item.tps.toFixed(1)} tok/s` : ''}
              </div>
              <div className="mt-[2px] text-[calc(11rem/14)] text-muted-foreground">
                {t('Estimated cost')}: {formatCost(item.cost)}
              </div>
            </div>

            <div>
              <div className="text-[calc(11rem/14)] text-muted-foreground">{t('Output split')}</div>
              <div className="mt-[2px] font-medium text-foreground">
                {t('Think')} {item.reasoning.toLocaleString()} · {t('Reply')}{' '}
                {replyTokens.toLocaleString()}
              </div>
              <div className="mt-[2px] text-[calc(11rem/14)] text-muted-foreground">
                {t('Total')} {formatTokens(item.tokens)}
              </div>
            </div>

            <div>
              <div className="text-[calc(11rem/14)] text-muted-foreground">
                {t('Cache details')}
              </div>
              <div className="mt-[2px] font-medium text-foreground">
                {t('Cache read')} {item.cacheRead.toLocaleString()}
              </div>
              <div className="mt-[2px] text-[calc(11rem/14)] text-muted-foreground">
                {t('Cache write')} {item.cacheWrite.toLocaleString()} · {t('Hit %')}{' '}
                {formatShare(item.cacheHitRate)}
              </div>
            </div>

            <div>
              <div className="text-[calc(11rem/14)] text-muted-foreground">
                {t('Origin & session')}
              </div>
              <div className="mt-[2px] font-medium text-foreground">
                {item.isSubagent ? t('Subagent') : t('Main chat')}
              </div>
              <div
                className="mt-[2px] truncate text-[calc(11rem/14)] text-muted-foreground"
                title={sessionLabel}
              >
                {sessionLabel}
              </div>
            </div>
          </div>

          <div className="mt-[10px] flex flex-wrap items-center justify-between gap-[8px] border-t border-line pt-[8px] text-[calc(11.5rem/14)] text-muted-foreground">
            <span>
              {t('Project')}: {projectLabel} · {t('Effort')}: {formatEffortLabel(item.effort, t)}
            </span>
            <button
              type="button"
              onClick={onToggleSession}
              className="font-medium text-[var(--usage-accent-fg)] hover:underline"
            >
              {filteredSession ? t('Show all sessions') : t('Only this session')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
