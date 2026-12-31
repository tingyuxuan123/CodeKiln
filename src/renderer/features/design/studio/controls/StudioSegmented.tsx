import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function StudioSegmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
  className,
}: {
  value: T;
  options: readonly { value: T; label: string; icon?: ReactNode; disabled?: boolean }[];
  onChange(value: T): void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        'flex h-[28px] min-w-0 items-stretch gap-0.5 rounded-[6px] bg-muted/65 p-0.5 text-xs',
        className
      )}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-label={option.label}
          title={option.label}
          disabled={disabled || option.disabled}
          aria-pressed={value === option.value}
          className="flex min-w-0 flex-1 items-center justify-center rounded-[4px] text-muted-foreground outline-none enabled:hover:text-foreground focus-visible:ring-1 focus-visible:ring-brand disabled:opacity-40 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
          onClick={() => onChange(option.value)}
        >
          {option.icon ?? <span className="truncate px-0.5">{option.label}</span>}
        </button>
      ))}
    </div>
  );
}
