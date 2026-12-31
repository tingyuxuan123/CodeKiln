import { type ReactNode, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { fieldNumber } from '../../vetta/src/canvas/layer-values';
import { useLayerScrub } from '../../vetta/src/canvas/use-layer-scrub';
import { studioPill } from './StudioSection';

interface Props {
  label: string;
  value: number | null;
  prefix?: ReactNode;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
  disabled?: boolean;
  placeholder?: string;
  numericOnly?: boolean;
  accepts?(value: number): boolean;
  onChange(value: number): void;
  onPreview?(value: number | null): void;
}

/** A numeric transaction: scrub, typing and arithmetic share the same bounds and settlement. */
export function StudioNumberPill({
  label,
  value,
  prefix = label,
  unit,
  min = -Infinity,
  max = Infinity,
  step = 1,
  className,
  disabled,
  placeholder,
  numericOnly,
  accepts,
  onPreview,
  onChange,
}: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef(false);
  const base = value ?? NaN;
  const shown = draft ?? String(value ?? '');
  const valid = (n: number) =>
    Number.isFinite(n) && n >= min && n <= max && (!accepts || accepts(n));
  const next = fieldNumber(shown, base);
  const invalid = draft !== null && !valid(next);
  const preview = (raw: string) => {
    pending.current = true;
    setDraft(raw);
    const n = fieldNumber(raw, base);
    onPreview?.(valid(n) && n !== value ? n : null);
  };
  const end = (apply: boolean) => {
    if (!pending.current) return;
    pending.current = false;
    setDraft(null);
    onPreview?.(null);
    if (apply && !disabled && !invalid && next !== value) onChange(next);
  };
  const discard = useEffectEvent(() => end(false));
  // Editing another selection or undoing a revision can remove the focused input without blur.
  useLayoutEffect(
    () => () => {
      discard();
    },
    []
  );
  const scrub = useLayerScrub(
    label,
    base,
    disabled || draft !== null ? undefined : step,
    (text) => ({ text }),
    {
      accepts: (patch) => valid(Number(patch.text)),
      preview: (patch) => onPreview?.(patch ? Number(patch.text) : null),
      commit: (patch) => {
        onPreview?.(null);
        onChange(Number(patch.text));
      },
    }
  );
  return (
    <div title={label} className={cn(studioPill, invalid && 'ring-1 ring-destructive', className)}>
      {prefix !== '' && (
        <span {...scrub.bind} className="shrink-0 select-none text-[11px] text-muted-foreground">
          {prefix}
        </span>
      )}
      <input
        type={numericOnly ? 'number' : 'text'}
        step={numericOnly ? 'any' : undefined}
        inputMode="decimal"
        aria-label={label}
        aria-invalid={invalid}
        disabled={disabled}
        value={scrub.value ?? shown}
        placeholder={placeholder ?? '—'}
        className="h-full min-w-0 flex-1 select-text bg-transparent outline-none aria-invalid:text-destructive disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        onChange={(e) => preview(e.currentTarget.value)}
        onBlur={() => end(true)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey) return;
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.stopPropagation();
            e.preventDefault();
            const change =
              step * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
            const n = Number(((Number.isFinite(next) ? next : base) + change).toFixed(6));
            if (valid(n)) preview(String(n));
          } else if (e.key === 'Escape' || e.key === 'Enter') {
            e.stopPropagation();
            e.preventDefault();
            end(e.key === 'Enter');
            e.currentTarget.blur();
          }
        }}
      />
      {unit && (
        <span
          {...(prefix === '' ? scrub.bind : undefined)}
          className="shrink-0 select-none text-[10px] text-muted-foreground"
        >
          {unit}
        </span>
      )}
    </div>
  );
}
