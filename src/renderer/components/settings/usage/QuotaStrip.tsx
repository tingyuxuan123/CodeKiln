import type { OauthAccountUsage } from '@shared/types';
import * as React from 'react';
import { fetchAccountUsage, usageCache } from '@/hooks/useAccountUsage';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';

interface QuotaAccountEntry {
  key: string;
  label: string;
}

function formatResetTime(
  resetsAt: number | undefined,
  t: (k: string, p?: Record<string, string | number>) => string
): string {
  if (!resetsAt) return '—';
  const diffMs = resetsAt - Date.now();
  if (diffMs > 0 && diffMs < 48 * 3_600_000) {
    const mins = Math.max(1, Math.round(diffMs / 60_000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const rel = h > 0 ? `${h}h ${m}m` : `${m}m`;
    return t('Resets in {{time}}', { time: rel });
  }
  const dateStr = new Date(resetsAt).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return t('Resets {{time}}', { time: dateStr });
}

/** 订阅配额条：仅当存在已登录且返回额度窗口的 OAuth 账号时展示。 */
export function QuotaStrip({ refreshTick }: { refreshTick: number }) {
  const { t } = useI18n();
  const providers = useSettingsStore((s) => s.providers);
  const [usageByKey, setUsageByKey] = React.useState<Record<string, OauthAccountUsage>>({});

  const accounts = React.useMemo<QuotaAccountEntry[]>(() => {
    const seen = new Set<string>();
    const list: QuotaAccountEntry[] = [];
    for (const p of providers) {
      if (!p.enabled) continue;
      const keys = p.oauthAccountPool?.accountKeys.length
        ? p.oauthAccountPool.accountKeys
        : p.oauthAccountKey
          ? [p.oauthAccountKey]
          : [];
      for (const key of keys) {
        if (!key || seen.has(key)) continue;
        seen.add(key);
        list.push({ key, label: p.name });
      }
    }
    return list.slice(0, 4);
  }, [providers]);

  React.useEffect(() => {
    if (accounts.length === 0) return;
    if (typeof window === 'undefined' || !window.electronAPI?.providers?.oauthAccountUsage) return;
    let cancelled = false;
    const forceRefresh = refreshTick > 0;
    for (const acc of accounts) {
      if (!forceRefresh) {
        const cached = usageCache.get(acc.key);
        if (cached) {
          setUsageByKey((prev) => ({ ...prev, [acc.key]: cached.data }));
          continue;
        }
      }
      void fetchAccountUsage(acc.key)
        .then((info) => {
          if (!cancelled) {
            setUsageByKey((prev) => ({ ...prev, [acc.key]: info }));
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [accounts, refreshTick]);

  const activePools = accounts
    .map((acc) => ({ acc, info: usageByKey[acc.key] }))
    .filter(({ info }) => info && !info.error && info.windows.length > 0);

  if (activePools.length === 0) return null;

  return (
    <section
      className={cn(
        'grid gap-[14px] rounded-[12px] border border-border/80 bg-card px-[15px] py-[11px] tabular-nums',
        activePools.length === 1 ? 'grid-cols-1' : 'grid-cols-1 @min-[40rem]/usage:grid-cols-2'
      )}
      data-slot="usage-quota-strip"
    >
      {activePools.map(({ acc, info }, index) => (
        <div
          key={acc.key}
          className={cn(
            'min-w-0 space-y-[7px]',
            index % 2 === 1 &&
              activePools.length > 1 &&
              '@min-[40rem]/usage:border-l @min-[40rem]/usage:border-line @min-[40rem]/usage:pl-[14px]'
          )}
        >
          <div className="flex items-baseline justify-between gap-[8px]">
            <span className="truncate text-[calc(12.5rem/14)] font-semibold text-foreground">
              {acc.label}
            </span>
            <span className="inline-flex shrink-0 items-center gap-[5px] text-[calc(11rem/14)] text-muted-foreground">
              <span className="inline-block size-[5.5px] rounded-full bg-[var(--usage-accent)]" />
              {t('Subscription usage')}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-[12px]">
            {info.windows.slice(0, 2).map((win) => {
              const pct = Math.max(0, Math.min(100, Math.round(win.usedPercent)));
              const barColor =
                pct >= 90
                  ? 'bg-destructive'
                  : pct >= 70
                    ? 'bg-warning'
                    : 'bg-[var(--usage-accent)]';
              const textCls =
                pct >= 90 ? 'text-destructive' : pct >= 70 ? 'text-warning' : 'text-foreground';
              return (
                <div key={win.label} className="min-w-0">
                  <div className="mb-[4px] flex items-baseline justify-between gap-[4px] text-[calc(11.5rem/14)]">
                    <span className="truncate text-muted-foreground" title={win.label}>
                      {win.label}
                    </span>
                    <span className={cn('shrink-0 font-semibold', textCls)}>{pct}%</span>
                  </div>
                  <div className="h-[4px] overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn('h-full rounded-full transition-[width]', barColor)}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="mt-[3px] truncate text-[calc(10.5rem/14)] text-muted-foreground">
                    {formatResetTime(win.resetsAt, t)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}
