import { cn } from '@/lib/utils';

export function StudioSwitch({
  checked,
  onChange,
  label,
  disabled,
  className,
}: {
  checked: boolean;
  onChange(value: boolean): void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'inline-flex h-[16px] w-[28px] shrink-0 items-center rounded-full bg-muted-foreground/50 px-0.5 text-background outline-none focus-visible:ring-1 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:opacity-40 aria-checked:bg-brand aria-checked:text-brand-foreground',
        className
      )}
    >
      <span
        className={cn(
          'size-3 rounded-full bg-current shadow-xs motion-safe:transition-transform',
          checked && 'translate-x-3'
        )}
      />
    </button>
  );
}
