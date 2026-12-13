import { ChevronDown, X } from 'lucide-react';
import {
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { ResizeHandle } from '@/components/chat/ResizeHandle';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

export const DEFAULT_GIT_LIST_WIDTH = 320;
const MIN_LIST_WIDTH = 240;
const MIN_DIFF_WIDTH = 320;
const RESIZE_STEP = 16;

export interface GitListWidthProps {
  listWidth: number;
  setListWidth: Dispatch<SetStateAction<number>>;
}

export function GitPanelLayout({
  title,
  preview,
  listWidth,
  setListWidth,
  navigation,
  actions,
  children,
}: GitListWidthProps & {
  title: string;
  preview?: { label: string; title: string; onClose: () => void };
  navigation: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  const [containerWidth, setContainerWidth] = useState(0);
  const hasSelection = preview !== undefined;
  const expanded = !hasSelection || open;

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setContainerWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Keep at least 320px and 40% of the wide layout for the preview. Narrow layouts stack as before.
  const maxWidth = containerWidth
    ? Math.max(
        MIN_LIST_WIDTH,
        Math.min(Math.floor(containerWidth * 0.6), containerWidth - MIN_DIFF_WIDTH - 1)
      )
    : DEFAULT_GIT_LIST_WIDTH;
  const clampWidth = (width: number) => Math.min(maxWidth, Math.max(MIN_LIST_WIDTH, width));
  const visibleWidth = clampWidth(listWidth);
  const widthStyle: CSSProperties & { '--git-list-width': string } = {
    '--git-list-width': `${visibleWidth}px`,
  };
  const resizeList = (delta: number) => {
    setListWidth((preferred) => {
      const current = clampWidth(preferred);
      const next = clampWidth(current + delta);
      return next === current ? preferred : next;
    });
  };

  return (
    <div ref={container} className="@container/git flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden @min-[720px]/git:flex-row">
        <div
          style={widthStyle}
          className={cn(
            'flex min-h-0 min-w-0 flex-col overflow-hidden',
            hasSelection &&
              'border-b @min-[720px]/git:h-full @min-[720px]/git:max-h-none @min-[720px]/git:flex-none @min-[720px]/git:border-b-0',
            !hasSelection
              ? 'flex-1'
              : expanded
                ? 'flex-1 @min-[720px]/git:w-(--git-list-width)'
                : 'shrink-0 @min-[720px]/git:w-8 @min-[720px]/git:border-r',
            expanded && hasSelection && 'max-h-[45%] basis-[45%] shrink-0'
          )}
        >
          <div className="flex shrink-0 items-center px-1 pt-1">
            <button
              type="button"
              className="flex min-h-[28px] min-w-0 flex-1 items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-[calc(12rem/14)] font-semibold text-muted-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              aria-expanded={expanded}
              aria-controls={id}
              disabled={!hasSelection}
              title={t(expanded ? 'Collapse list' : 'Expand list')}
              onClick={() => setOpen(!expanded)}
            >
              {hasSelection && (
                <ChevronDown className={cn('size-3.5 shrink-0', !expanded && '-rotate-90')} />
              )}
              <span className={cn('truncate', !expanded && '@min-[720px]/git:hidden')}>
                {title}
              </span>
            </button>
            {expanded && actions && (
              <div className="mr-1.5 flex shrink-0 items-center gap-0.5">{actions}</div>
            )}
          </div>
          <div
            id={id}
            className={cn('flex min-h-0 flex-1 flex-col overflow-hidden', !expanded && 'hidden')}
          >
            {navigation}
          </div>
        </div>
        {expanded && hasSelection && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-controls={id}
            aria-label={t('Resize list width')}
            aria-valuemin={MIN_LIST_WIDTH}
            aria-valuemax={maxWidth}
            aria-valuenow={visibleWidth}
            title={t('Resize list width')}
            className="relative z-10 hidden w-px shrink-0 bg-border outline-none focus-visible:bg-ring @min-[720px]/git:flex"
            onKeyDown={(event) => {
              switch (event.key) {
                case 'ArrowLeft':
                  resizeList(-RESIZE_STEP);
                  break;
                case 'ArrowRight':
                  resizeList(RESIZE_STEP);
                  break;
                case 'Home':
                  setListWidth(MIN_LIST_WIDTH);
                  break;
                case 'End':
                  setListWidth(maxWidth);
                  break;
                default:
                  return;
              }
              event.preventDefault();
            }}
          >
            <ResizeHandle onResize={resizeList} />
          </div>
        )}
        {hasSelection && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {preview && (
              <div className="flex min-w-0 shrink-0 items-center gap-2 border-b py-0.5 pr-1 pl-3 text-[calc(11rem/14)] text-muted-foreground">
                <span className="min-w-0 flex-1 truncate" title={preview.title}>
                  {preview.label}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('Close diff preview')}
                  title={t('Close diff preview')}
                  onClick={preview.onClose}
                >
                  <X aria-hidden />
                </Button>
              </div>
            )}
            {children}
          </div>
        )}
      </div>
    </div>
  );
}
