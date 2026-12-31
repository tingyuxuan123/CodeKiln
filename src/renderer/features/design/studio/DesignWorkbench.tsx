import { Columns2, PanelLeft, PanelRight, PanelsTopLeft, Sparkles } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { TitleBar } from '@/components/app/TitleBar';
import { cn } from '@/lib/utils';
import { Z_INDEX } from '@/lib/z-index';
import { CanvasMount, useCanvasContribution } from '../mounts/CanvasMount';
import { canvasRegion, clamp, initialWidths, studioShortcut, togglePanel } from './layout';
import { SplitHandle, StudioButton, StudioContext } from './StudioShell';
import { useStudioStrings } from './useStudioStrings';

interface DesignWorkbenchProps {
  cwd: string;
  sessionId: string | null;
  aiOpen: boolean;
  onToggleAi(): void;
  aiDrawer: ReactNode;
  projectName?: string;
}

/** Deliberately has no dependency on the sessions store. Lazy chat binding must not
 * recreate CanvasTab, lose local undo history or claim a second controller. */
export function DesignWorkbench({
  cwd,
  sessionId,
  aiOpen,
  onToggleAi,
  aiDrawer,
  projectName,
}: DesignWorkbenchProps) {
  const { t } = useStudioStrings();
  const tab = useCanvasContribution();
  const root = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState<HTMLDivElement | null>(null);
  const [widths, setWidths] = useState(initialWidths);
  const [floating, setFloating] = useState(false);
  const [size, setSize] = useState(() => ({
    actual: window.innerWidth,
    window: window.innerWidth,
  }));
  const focusInside = useRef(false);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    function measure() {
      if (node?.clientWidth) setSize({ actual: node.clientWidth, window: window.innerWidth });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    // A replaced row after group/ungroup, disabled undo button or closed chat can lose native focus.
    const mutations = new MutationObserver(() => {
      if (
        focusInside.current &&
        document.activeElement === document.body &&
        !document.querySelector('[aria-modal=true]')
      ) {
        node.querySelector<HTMLElement>('.vetd-canvas-bg')?.focus({ preventScroll: true });
      }
    });
    mutations.observe(node, { childList: true, subtree: true });
    const onFocus = (event: FocusEvent) => {
      focusInside.current = event.target instanceof Node && node?.contains(event.target) === true;
    };
    const onFocusOut = (event: FocusEvent) => {
      // React can replace a committed input while Chromium is still transferring
      // focus. During that mutation activeElement is body, not the destination yet.
      if (event.relatedTarget) focusInside.current = false;
    };
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('focusin', onFocus);
    window.addEventListener('resize', measure);
    if (!node.contains(document.activeElement)) node.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('focusin', onFocus);
      window.removeEventListener('resize', measure);
    };
  }, []);
  const { left, right, ai, docked } = canvasRegion(
    size.actual,
    widths,
    aiOpen,
    size.window,
    floating
  );
  const canDock = canvasRegion(size.actual, widths, aiOpen, size.window).docked;
  const resize = (key: 'left' | 'right' | 'ai', next: number) => {
    const [min, max] = key === 'left' ? [180, 420] : key === 'right' ? [260, 360] : [300, 480];
    setWidths((current) => ({ ...current, [key]: clamp(next, min, max, initialWidths[key]) }));
  };
  return (
    <div
      data-design-studio=""
      ref={root}
      tabIndex={-1}
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-clip bg-background text-foreground outline-none"
      onKeyDownCapture={(event) => {
        if (event.defaultPrevented || studioShortcut(event.nativeEvent, false) !== 'chat') return;
        if (
          event.target instanceof Element &&
          event.target.closest('[role="dialog"],input,textarea,select,[contenteditable=true]')
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onToggleAi();
      }}
    >
      <div className="relative shrink-0" style={{ zIndex: Z_INDEX.DROPDOWN }}>
        <TitleBar
          alignTrafficLights
          className="border-b border-border bg-background text-xs [&_[data-slot=title-bar-heading]]:overflow-visible [&_button]:[-webkit-app-region:no-drag] [&_select]:[-webkit-app-region:no-drag] [&_[role=menu]]:[-webkit-app-region:no-drag]"
          heading={
            <>
              <StudioButton
                title={t('Show frame list')}
                active={left > 0}
                onClick={() => setWidths(togglePanel(size.actual, widths, 'left'))}
              >
                <PanelLeft size={15} />
              </StudioButton>
              {projectName && (
                <span
                  title={projectName}
                  className="hidden min-w-0 max-w-36 truncate px-1 text-muted-foreground xl:block"
                >
                  {projectName} /
                </span>
              )}
              <div
                ref={setTop}
                data-studio-top=""
                data-vetta-plugin-root="vetta-ui-design"
                className="min-w-0 flex-1 pl-1"
              />
            </>
          }
          actions={
            <>
              <StudioButton
                title={t('Show inspector')}
                active={right > 0}
                onClick={() => setWidths(togglePanel(size.actual, widths, 'right'))}
              >
                <PanelRight size={15} />
              </StudioButton>
              {canDock && (
                <StudioButton
                  title={t(docked ? 'Float design chat' : 'Dock design chat')}
                  onClick={() => setFloating(!floating)}
                >
                  {docked ? <PanelsTopLeft size={15} /> : <Columns2 size={15} />}
                </StudioButton>
              )}
              <button
                type="button"
                data-studio-toggle-ai=""
                aria-pressed={aiOpen}
                title={`${t('Design chat')} (⌘/Ctrl J)`}
                onClick={onToggleAi}
                className={cn(
                  'inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[6px] px-2 font-medium',
                  aiOpen ? 'bg-selection text-selection-foreground' : 'hover:bg-accent'
                )}
              >
                <Sparkles size={14} />
                AI
              </button>
            </>
          }
        />
      </div>
      <div className="relative flex min-h-0 flex-1">
        <div className="relative isolate min-w-0 flex-1 overflow-clip">
          <StudioContext.Provider value={{ top, left, right, resize, widths }}>
            {tab && (
              <CanvasMount key={cwd} sessionId={sessionId} cwd={cwd} component={tab.component} />
            )}
          </StudioContext.Provider>
        </div>
        {aiOpen && (
          <aside
            data-studio-chat={docked ? 'docked' : 'overlay'}
            aria-label={t('Design chat')}
            className={cn(
              'flex min-h-0 max-w-full shrink-0 flex-col border-l border-border bg-background',
              docked
                ? 'relative'
                : 'absolute inset-y-0 right-0 shadow-xl motion-safe:animate-in motion-safe:slide-in-from-right-4 motion-safe:duration-200'
            )}
            style={{ width: ai, zIndex: Z_INDEX.DROPDOWN }}
          >
            <SplitHandle
              side="left"
              label={t('Resize design chat')}
              value={ai}
              reset={initialWidths.ai}
              onChange={(n) => resize('ai', n)}
            />
            {aiDrawer}
          </aside>
        )}
      </div>
    </div>
  );
}
