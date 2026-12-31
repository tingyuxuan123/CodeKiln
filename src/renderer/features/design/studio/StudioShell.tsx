import { createContext, type ReactNode, useContext, useRef } from 'react';
import { cn } from '@/lib/utils';
import type { StudioWidths } from './layout';

export interface StudioSelectionContext {
  document: string;
  location?: 'root' | 'designs';
  frameId: string;
  frameTitle: string;
  layerName?: string;
  source?: string;
  targets?: string[];
  rect?: { x: number; y: number; width: number; height: number };
}

export const StudioInspectorActionContext = createContext({ cropRequest: 0, layoutRequest: 0 });

export interface StudioShell {
  top: HTMLDivElement | null;
  trailing?: HTMLDivElement | null;
  projectName?: string;
  onSelectionChange?(selection: StudioSelectionContext | null): void;
  onPreviewChange?(active: boolean): void;
  toggle?(side: 'left' | 'right'): void;
  left: number;
  right: number;
  resize: (name: 'left' | 'right' | 'ai', width: number) => void;
  widths: StudioWidths;
}

export const StudioContext = createContext<StudioShell | null>(null);
export const useStudioShell = () => useContext(StudioContext);

export function StudioButton({
  title,
  active,
  disabled,
  onClick,
  children,
  className,
}: {
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick(): void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'relative inline-flex size-[28px] shrink-0 items-center justify-center rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35',
        active
          ? 'bg-selection text-selection-foreground'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
        className
      )}
    >
      {children}
    </button>
  );
}

export function SplitHandle({
  side,
  value,
  reset,
  label,
  onChange,
}: {
  side: 'left' | 'right' | 'bottom';
  value: number;
  reset: number;
  label: string;
  onChange(value: number): void;
}) {
  const drag = useRef<{ id: number; offset: number; value: number } | null>(null);
  const horizontal = side === 'bottom';
  const direction = side === 'left' ? -1 : 1;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'absolute z-10 touch-none outline-none hover:bg-brand/40 focus-visible:bg-brand/40 active:bg-brand/60',
        horizontal
          ? 'inset-x-0 -bottom-[2px] h-[5px] cursor-row-resize'
          : 'inset-y-0 w-[5px] cursor-col-resize',
        side === 'left' && '-left-[2px]',
        side === 'right' && '-right-[2px]'
      )}
      onDoubleClick={() => onChange(reset)}
      onKeyDown={(event) => {
        const keys = horizontal ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        onChange(value + direction * (event.key === keys[0] ? -10 : 10));
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          id: event.pointerId,
          offset: horizontal ? event.clientY : event.clientX,
          value,
        };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        onChange(
          start.value + direction * ((horizontal ? event.clientY : event.clientX) - start.offset)
        );
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    />
  );
}
