import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const studioPill =
  'flex h-[28px] min-w-0 items-center gap-1.5 rounded-[6px] bg-muted/65 px-2 text-xs text-foreground tabular-nums outline-none hover:bg-muted focus-within:ring-1 focus-within:ring-brand disabled:opacity-45';
export const studioAction =
  'inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground outline-none [&:enabled:not([aria-pressed=true])]:hover:bg-accent [&:enabled:not([aria-pressed=true])]:hover:text-foreground focus-visible:ring-1 focus-visible:ring-brand disabled:opacity-40 aria-pressed:bg-selection aria-pressed:text-selection-foreground';

export function StudioSection({
  title,
  actions,
  children,
  className,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section
      data-studio-section=""
      className={cn(
        'flex min-w-0 flex-col gap-2 border-t border-border/60 px-3 py-2.5 text-xs first:border-t-0 [[data-studio-alignment]+&]:border-t-0',
        className
      )}
    >
      {(title || actions) && (
        <div className="flex min-h-5 min-w-0 items-center justify-between gap-1.5">
          <h3 className="min-w-0 flex-1 truncate font-medium">{title}</h3>
          {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
