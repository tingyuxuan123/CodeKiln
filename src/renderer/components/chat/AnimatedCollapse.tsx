import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

/** Collapse animation duration (ms): snappy asymmetric close shorter than open. */
export const COLLAPSE_OPEN_MS = 200;
export const COLLAPSE_CLOSE_MS = 160;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Smooth height + opacity disclosure for timeline panels (reasoning body, tool details, etc.).
 * - Lazy-mounts children only when opened; stays mounted during close transition, then unmounts.
 * - Uses CSS grid-template-rows + opacity only (no transform/filter), avoiding fixed containing blocks.
 * - Honors prefers-reduced-motion by toggling immediately.
 */
export function AnimatedCollapse({
  open,
  children,
  className,
}: {
  open: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);
  const closeTimerRef = useRef<number | null>(null);
  const openRafRef = useRef(0);

  const clearPending = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (openRafRef.current !== 0) {
      cancelAnimationFrame(openRafRef.current);
      openRafRef.current = 0;
    }
  }, []);

  if (open && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    clearPending();
    if (open) {
      setMounted(true);
      if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
        setExpanded(true);
        return;
      }
      // If already expanded (initial open=true or reopened before unmount), stay open immediately.
      if (expanded) return;
      openRafRef.current = requestAnimationFrame(() => {
        openRafRef.current = 0;
        setExpanded(true);
      });
      return () => {
        if (openRafRef.current !== 0) {
          cancelAnimationFrame(openRafRef.current);
          openRafRef.current = 0;
        }
      };
    }

    if (!mounted) return;
    if (prefersReducedMotion()) {
      setExpanded(false);
      setMounted(false);
      return;
    }
    setExpanded(false);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setMounted(false);
    }, COLLAPSE_CLOSE_MS + 32);

    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [open, mounted, expanded, clearPending]);

  useEffect(() => clearPending, [clearPending]);

  if (!mounted) return null;

  const state = open ? 'open' : 'closing';

  return (
    <div
      data-collapse-state={state}
      inert={!open}
      aria-hidden={!open}
      style={{ transitionDuration: `${expanded ? COLLAPSE_OPEN_MS : COLLAPSE_CLOSE_MS}ms` }}
      onTransitionEnd={(event) => {
        if (event.target !== event.currentTarget || event.propertyName !== 'grid-template-rows')
          return;
        if (!open) {
          clearPending();
          setMounted(false);
        }
      }}
      className={cn(
        'codekiln-collapse grid min-h-0 transition-[grid-template-rows,opacity] ease-[var(--ease-smooth-out,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none',
        expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
        className
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
