import { PopDigits } from '@/components/ui/pop-digits';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

interface StatCardProps {
  label: string;
  value: string;
  /** 相对上期变化（'+86.4%' / 'new' / null） */
  delta: string | null;
  /** 与图表系列对应的色块类名（可选） */
  swatch?: string;
  /** 辅助说明（如思考占比、调用与会话数） */
  sub?: string;
}

/** Codex 风格指标卡；对比保持中性，不把费用或用量上涨解释为好坏。 */
export function StatCard({ label, value, delta, swatch, sub }: StatCardProps) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col justify-between rounded-[12px] border border-border/80 bg-card px-[13px] py-[11px]">
      <div className="flex items-center justify-between gap-[4px]">
        <p className="flex min-w-0 items-center gap-[5px] truncate text-[calc(11.5rem/14)] text-muted-foreground">
          {swatch && (
            <span aria-hidden className={cn('inline-block size-2 shrink-0 rounded-full', swatch)} />
          )}
          <span className="truncate">{label}</span>
        </p>
        {delta && (
          <p className="shrink-0 text-[calc(11rem/14)] font-medium tabular-nums text-muted-foreground">
            {delta === 'new' ? t('New this period') : delta}
          </p>
        )}
      </div>
      <div
        className="mt-[5px] truncate text-[calc(20rem/14)] font-semibold leading-[1.2] tracking-[-0.02em] tabular-nums text-foreground"
        title={value}
      >
        <PopDigits value={value} />
      </div>
      {sub && (
        <div
          className="mt-[4px] truncate text-[calc(10.5rem/14)] tabular-nums text-muted-foreground"
          title={sub}
        >
          {sub}
        </div>
      )}
    </div>
  );
}
