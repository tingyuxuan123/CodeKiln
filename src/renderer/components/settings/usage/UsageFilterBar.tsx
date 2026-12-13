import {
  USAGE_RANGES,
  type UsageFilterOptions,
  type UsageFilters,
  type UsageRange,
} from '@shared/usage/types';
import { RefreshCw } from 'lucide-react';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

const RANGE_LABELS: Record<UsageRange, string> = {
  today: 'Today',
  week: 'Week',
  month: 'Month',
  '24h': '24H',
  '7d': '7D',
  '30d': '30D',
  '90d': '90D',
};

const EFFORT_LABELS: Record<string, string> = {
  xhigh: 'Extra High',
  max: 'Max',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  minimal: 'Minimal',
  off: 'Off',
  standard: 'Standard',
};

export function formatEffortLabel(key: string, t: (k: string) => string): string {
  const mapped = EFFORT_LABELS[key.toLowerCase()];
  return mapped ? t(mapped) : key;
}

interface FilterPillProps {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  allLabel: string;
  onChange: (value: string) => void;
}

function FilterPill({ label, value, options, allLabel, onChange }: FilterPillProps) {
  const active = Boolean(value);
  const list =
    value && !options.some((o) => o.value === value)
      ? [{ value, label: value }, ...options]
      : options;
  const items: Record<string, string> = { __all__: allLabel };
  for (const opt of list) {
    items[opt.value] = opt.label;
  }

  return (
    <Select
      items={items}
      value={value || '__all__'}
      onValueChange={(next) => onChange(!next || next === '__all__' ? '' : String(next))}
    >
      <SelectTrigger
        size="pill"
        aria-label={label}
        className={cn(
          active
            ? 'border-[var(--usage-accent)] bg-[var(--usage-accent-soft)] text-[var(--usage-accent-fg)] hover:border-[var(--usage-accent)]'
            : 'text-muted-foreground'
        )}
      >
        <span className="shrink-0">{label}</span>
        <SelectValue
          className={cn(
            'max-w-[116px] font-medium',
            active ? 'text-[var(--usage-accent-fg)]' : 'text-foreground'
          )}
        />
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value="__all__">{allLabel}</SelectItem>
        {list.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

interface UsageFilterBarProps {
  range: UsageRange;
  filters: UsageFilters;
  filterOptions?: UsageFilterOptions;
  hasExtraFilter: boolean;
  generatedAtMs?: number;
  loading: boolean;
  onRangeChange: (range: UsageRange) => void;
  onFilterChange: (patch: Partial<UsageFilters>) => void;
  onResetFilters: () => void;
  onRefresh: () => void;
}

export function UsageFilterBar({
  range,
  filters,
  filterOptions,
  hasExtraFilter,
  generatedAtMs,
  loading,
  onRangeChange,
  onFilterChange,
  onResetFilters,
  onRefresh,
}: UsageFilterBarProps) {
  const { t } = useI18n();
  const allLabel = t('All');
  const hasAnyFilter = Boolean(
    filters.model || filters.project || filters.effort || filters.source || hasExtraFilter
  );
  const updatedText = generatedAtMs
    ? new Date(generatedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  const modelOpts = (filterOptions?.models ?? []).map((m) => ({ value: m, label: m }));
  const projectOpts = (filterOptions?.projects ?? []).map((p) => ({
    value: p,
    label: p || t('(no project)'),
  }));
  const effortOpts = (filterOptions?.efforts ?? []).map((e) => ({
    value: e,
    label: formatEffortLabel(e, t),
  }));
  const sourceOpts = [
    { value: 'main', label: t('Main chat') },
    { value: 'subagent', label: t('Subagent') },
  ];

  return (
    <div className="flex flex-wrap items-center gap-[6px]" data-slot="usage-filterbar">
      <div
        role="group"
        aria-label={t('Time range')}
        className="inline-flex items-center gap-[2px] rounded-full border border-border/80 bg-card p-[2px]"
      >
        {USAGE_RANGES.map((key) => {
          const pressed = range === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={pressed}
              onClick={() => onRangeChange(key)}
              className={cn(
                'h-[calc(24rem/14)] rounded-full px-[9px] text-[calc(11.5rem/14)] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                pressed
                  ? 'bg-[var(--usage-accent-soft)] font-semibold text-[var(--usage-accent-fg)]'
                  : 'font-medium text-muted-foreground hover:text-foreground'
              )}
            >
              {t(RANGE_LABELS[key])}
            </button>
          );
        })}
      </div>

      <FilterPill
        label={t('Model')}
        value={filters.model ?? ''}
        options={modelOpts}
        allLabel={allLabel}
        onChange={(model) => onFilterChange({ model })}
      />
      <FilterPill
        label={t('Project')}
        value={filters.project ?? ''}
        options={projectOpts}
        allLabel={allLabel}
        onChange={(project) => onFilterChange({ project })}
      />
      <FilterPill
        label={t('Effort')}
        value={filters.effort ?? ''}
        options={effortOpts}
        allLabel={allLabel}
        onChange={(effort) => onFilterChange({ effort })}
      />
      {(filterOptions?.hasSubagent || filters.source) && (
        <FilterPill
          label={t('Source')}
          value={filters.source ?? ''}
          options={sourceOpts}
          allLabel={allLabel}
          onChange={(source) =>
            onFilterChange({
              source: source === 'main' || source === 'subagent' ? source : '',
            })
          }
        />
      )}

      {hasAnyFilter && (
        <button
          type="button"
          onClick={onResetFilters}
          className="inline-flex h-[calc(28rem/14)] items-center rounded-full bg-[var(--usage-accent-soft)] px-[10px] text-[calc(11.5rem/14)] font-medium text-[var(--usage-accent-fg)] transition-opacity hover:opacity-85"
        >
          {t('Reset')} ×
        </button>
      )}

      <div className="ml-auto flex items-center gap-[8px]">
        {updatedText && (
          <span className="hidden text-[calc(11rem/14)] tabular-nums text-muted-foreground @min-[48rem]/usage:inline">
            {t('Updated {{time}}', { time: updatedText })}
          </span>
        )}
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex h-[calc(28rem/14)] items-center gap-[5px] rounded-full border border-border/80 bg-card px-[10px] text-[calc(11.5rem/14)] font-medium text-foreground outline-none transition-colors hover:border-[var(--usage-accent)] hover:text-[var(--usage-accent-fg)] disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RefreshCw className={cn('size-[12px]', loading && 'animate-spin')} />
          <span>{t('Refresh')}</span>
        </button>
      </div>
    </div>
  );
}
