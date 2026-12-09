import type * as React from 'react';
import { cn } from '@/lib/utils';

export const SETTINGS_CARD_CLASS =
  'divide-y divide-line/80 overflow-hidden rounded-[12px] border border-line/85 bg-card shadow-xs';

export const SETTINGS_PANEL_CARD_CLASS = 'rounded-[12px] border border-line/85 bg-card shadow-xs';

/** 可选卡片（布局 / 主题 / 主题模式）的统一外观 */
export const SETTINGS_SELECTABLE_CARD_CLASS =
  'rounded-[10px] border outline-none transition-[border-color,box-shadow,background-color] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

/** 持久选中态：与 persistentSelection.test.ts 守卫保持一致 */
export const SETTINGS_SELECTABLE_CARD_SELECTED_CLASS =
  'border-selection-border bg-selection text-selection-foreground';

export const SETTINGS_SELECTABLE_CARD_IDLE_CLASS =
  'border-border hover:border-foreground/20 hover:bg-accent/40';

export function SettingsPageHeader({
  title,
  description,
  actions,
  rowId,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  rowId?: string;
  className?: string;
}) {
  return (
    <header
      className={cn(
        'flex flex-wrap items-start justify-between gap-[16px] [&>[data-slot=button]]:h-[calc(32rem/14)] [&>div>[data-slot=button]]:h-[calc(32rem/14)]',
        className
      )}
      data-settings-row={rowId}
    >
      <div className="min-w-0 flex-1 space-y-[4px]">
        <h3 className="font-semibold text-[calc(20rem/14)] leading-[calc(28rem/14)] tracking-[-0.015em] text-foreground">
          {title}
        </h3>
        {description && (
          <div className="text-[calc(13rem/14)] leading-[calc(20rem/14)] text-muted-foreground">
            {description}
          </div>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function SettingsSection({
  title,
  count,
  description,
  actions,
  note,
  rowId,
  card = false,
  className,
  children,
}: {
  title: React.ReactNode;
  count?: number;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  note?: React.ReactNode;
  rowId?: string;
  /** true 时把 children 放进圆角白卡（带细线分隔）内 */
  card?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn('space-y-[12px]', className)} data-settings-row={rowId}>
      <div className="flex flex-wrap items-end justify-between gap-[12px] px-[2px]">
        <div className="min-w-0 flex-1">
          <h4 className="flex items-center gap-[6px] font-medium text-[calc(14rem/14)] leading-[calc(20rem/14)] text-foreground">
            <span>{title}</span>
            {count !== undefined && (
              <span className="font-normal text-[calc(12rem/14)] text-muted-foreground tabular-nums">
                · {count}
              </span>
            )}
          </h4>
          {description && (
            <p className="mt-[2px] text-[calc(12rem/14)] leading-[calc(18rem/14)] text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {card ? <div className={SETTINGS_CARD_CLASS}>{children}</div> : children}
      {note && (
        <p className="px-[2px] text-[calc(12rem/14)] leading-[calc(18rem/14)] text-muted-foreground">
          {note}
        </p>
      )}
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  control,
  rowId,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  control: React.ReactNode;
  rowId?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex min-h-[calc(56rem/14)] items-center justify-between gap-[24px] px-[16px] py-[11px]',
        className
      )}
      data-settings-row={rowId}
    >
      <div className="min-w-0 flex-1">
        <p className="font-medium text-[calc(13rem/14)] leading-[calc(19rem/14)] text-foreground">
          {title}
        </p>
        {description && (
          <p className="mt-[2px] text-[calc(12rem/14)] leading-[calc(17rem/14)] text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">{control}</div>
    </div>
  );
}
