import { Check, ChevronDown } from 'lucide-react';
import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { cn } from '@/lib/utils';
import { PluginPortal } from '../../vetta/src/plugin-portal';
import { studioPill } from './StudioSection';

export interface StudioSelectProps {
  label: string;
  value: string;
  options: readonly {
    value: string;
    label: string;
    disabled?: boolean;
    group?: string;
    icon?: ReactNode;
  }[];
  onChange(value: string): void;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
}

/** Position in viewport coordinates, not the scrolled inspector or transformed canvas. */
export function StudioPopup({
  anchor,
  children,
  onDismiss,
  label,
  id,
  role = 'dialog',
  activeId,
  maxHeight = 300,
  onKeyDown,
  className,
}: {
  anchor: HTMLElement;
  children: ReactNode;
  onDismiss(): void;
  label: string;
  id?: string;
  role?: 'dialog' | 'listbox';
  activeId?: string;
  maxHeight?: number;
  onKeyDown?(e: KeyboardEvent<HTMLDivElement>): void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dismiss = useEffectEvent(onDismiss);
  useLayoutEffect(() => {
    const el = ref.current!;
    const position = () => {
      const r = anchor.getBoundingClientRect();
      el.style.minWidth = `${Math.min(r.width, innerWidth - 16)}px`;
      const above = r.top - 12,
        below = innerHeight - r.bottom - 12;
      const flip = below < Math.min(maxHeight, el.scrollHeight) && above > below;
      el.style.maxHeight = `${Math.max(0, Math.min(maxHeight, flip ? above : below))}px`;
      el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, r.left))}px`;
      el.style.top = `${Math.max(8, flip ? r.top - el.offsetHeight - 4 : r.bottom + 4)}px`;
    };
    const outside = (e: Event) => {
      if (e.target instanceof Node && !el.contains(e.target) && !anchor.contains(e.target))
        dismiss();
    };
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      dismiss();
      anchor.focus({ preventScroll: true });
    };
    position();
    (el.querySelector('input') ?? el).focus({ preventScroll: true });
    const abort = new AbortController();
    const options = { capture: true, signal: abort.signal };
    window.addEventListener('resize', position, options);
    window.addEventListener('scroll', position, options);
    window.addEventListener('pointerdown', outside, options);
    window.addEventListener('focusin', outside, options);
    window.addEventListener('keydown', onEscape, options);
    window.addEventListener('blur', dismiss, { signal: abort.signal });
    return () => abort.abort();
  }, [anchor, maxHeight]);
  return (
    <PluginPortal>
      <div
        data-layer-menu=""
        data-studio-popup=""
        ref={ref}
        tabIndex={-1}
        id={id}
        {...(role === 'listbox'
          ? { role: 'listbox', 'aria-label': label, 'aria-activedescendant': activeId }
          : { role: 'dialog', 'aria-label': label })}
        className={cn(
          'fixed z-[1020] w-max max-w-[min(320px,calc(100vw-16px))] overflow-y-auto overscroll-contain rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg outline-none',
          className
        )}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          onKeyDown?.(e);
        }}
      >
        {children}
      </div>
    </PluginPortal>
  );
}

export function StudioSelect({
  value,
  options,
  onChange,
  label,
  disabled,
  className,
  placeholder,
}: StudioSelectProps) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [active, setActive] = useState(-1);
  const index = options.findIndex((o) => o.value === value);
  const selected = options[index];
  const enabled = options.flatMap((o, i) => (o.disabled ? [] : [i]));
  const open = (trigger: HTMLButtonElement) => {
    if (!enabled.length) return;
    setActive(enabled.includes(index) ? index : enabled[0]);
    setAnchor(trigger);
  };
  const choose = (i: number) => {
    if (disabled || !enabled.includes(i)) return;
    setAnchor(null);
    anchor?.focus({ preventScroll: true });
    onChange(options[i].value);
  };
  const focus = `${id}-${active}`;
  useLayoutEffect(() => {
    if (anchor) document.getElementById(focus)?.scrollIntoView?.({ block: 'nearest' });
  }, [anchor, focus]);
  return (
    <>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-haspopup="listbox"
        aria-controls={anchor ? id : undefined}
        aria-expanded={!!anchor}
        disabled={disabled || !enabled.length}
        className={cn(
          studioPill,
          'justify-between text-left aria-expanded:ring-1 aria-expanded:ring-brand',
          className
        )}
        onKeyDown={(e) => {
          if (
            ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key) &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            e.stopPropagation();
            open(e.currentTarget);
          }
        }}
        onClick={(e) => (anchor ? setAnchor(null) : open(e.currentTarget))}
      >
        <span className="truncate">{selected?.label ?? placeholder ?? '—'}</span>
        <ChevronDown size={12} className="shrink-0 text-muted-foreground" />
      </button>
      {anchor && !disabled && (
        <StudioPopup
          role="listbox"
          id={id}
          anchor={anchor}
          activeId={focus}
          label={label}
          onDismiss={() => setAnchor(null)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Tab') {
              setAnchor(null);
              anchor.focus({ preventScroll: true });
              return;
            }
            if (!['ArrowUp', 'ArrowDown', 'Enter', ' ', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            if (e.key === 'Enter' || e.key === ' ') return choose(active);
            const next =
              (enabled.indexOf(active) + (e.key === 'ArrowUp' ? -1 : 1) + enabled.length) %
              enabled.length;
            setActive(
              e.key === 'Home'
                ? enabled[0]
                : e.key === 'End'
                  ? enabled[enabled.length - 1]
                  : enabled[next]
            );
          }}
        >
          {options.map((item, i) => (
            <Fragment key={item.value}>
              {item.group && item.group !== options[i - 1]?.group && (
                <div className="px-2 pt-2 pb-1 text-[11px] text-muted-foreground">{item.group}</div>
              )}
              <button
                type="button"
                role="option"
                tabIndex={-1}
                id={`${id}-${i}`}
                aria-selected={value === item.value}
                disabled={item.disabled}
                className={cn(
                  'flex h-7 w-full min-w-0 items-center justify-between gap-3 rounded-[5px] px-2 text-left disabled:opacity-40',
                  active === i && 'bg-accent text-accent-foreground'
                )}
                onPointerMove={() => {
                  if (!item.disabled) setActive(i);
                }}
                onClick={() => choose(i)}
              >
                <span className="truncate">{item.label}</span>
                <Check className={cn('shrink-0', item.value !== value && 'invisible')} size={13} />
              </button>
            </Fragment>
          ))}
        </StudioPopup>
      )}
    </>
  );
}
