import { SYSTEM_ASSISTANT_DISPLAY_NAME } from '@shared/builtinAgents';
import { chatBodyTypographyStyle } from '@shared/chatTypography';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { formatDuration } from '@/stores/sessions/stats';
import type { TimelineItem } from '@/stores/sessions/timeline';
import { useSettingsStore } from '@/stores/settings';
import { CopyButton } from './CopyButton';
import { EnsoMark } from './EnsoMark';
import type { DelegationMemory } from './SubagentDelegation';
import { usePacedStreamingText } from './streamPacer';
import { shouldCollapseUserQuery, USER_QUERY_MAX_HEIGHT } from './userQueryCollapse';

export interface TimelineRowProps {
  item: TimelineItem;
  delegationLive?: boolean;
  delegationMemory?: DelegationMemory;
  /** tool-group 组头点击展开/收拢 */
  onToggleGroup?: (key: string) => void;
  /** 轮次（Turn）折叠/展开：行自身知道目标状态，父级不必回查 */
  onToggleTurn?: (key: string, collapsed: boolean) => void;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
const formatClock = (ms: number): string => {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

export const userActionClass =
  'flex items-center gap-1 text-[calc(11rem/14)] text-muted-foreground transition-opacity hover:text-foreground';
export const replyActionClass =
  'flex size-[calc(24rem/14)] shrink-0 items-center justify-center rounded-[4px] transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring';

export function UserBody({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      data-user-body-typography
      style={{
        ...chatBodyTypographyStyle,
        lineHeight:
          'calc(24rem / 14 * var(--chat-body-scale, 1) * var(--chat-font-compensation, 1))',
      }}
      className={className}
    >
      {children}
    </span>
  );
}

export const USER_BUBBLE =
  'max-w-[86%] rounded-2xl bg-muted px-[16px] py-[10px] text-[calc(14rem/14)] leading-[calc(24rem/14)]';

/**
 * 用户消息长文折叠（对齐 ZCode）：超过 120px 时裁切并用遮罩渐隐，气泡底部居中一个圆形展开按钮。
 * scrollHeight 不受 max-height 影响，量到的就是完整正文高度；正文变化时回到收起态。
 */
export function CollapsibleUserText({ text, children }: { text: string; children: ReactNode }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [fullHeight, setFullHeight] = useState(0);
  const [expanded, setExpanded] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 正文变化要重置折叠态并重新测量
  useLayoutEffect(() => {
    setExpanded(false);
    const el = ref.current;
    if (!el) return;
    setFullHeight(el.scrollHeight);
    if (typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setFullHeight(el.scrollHeight));
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [text]);
  const collapsible = shouldCollapseUserQuery(fullHeight);
  const clamped = collapsible && !expanded;
  const label = expanded ? t('Collapse') : t('Expand');
  return (
    <div className="relative min-w-0" data-user-query="">
      <div
        ref={ref}
        data-user-query-clamped={clamped ? '' : undefined}
        style={{
          maxHeight: collapsible
            ? Math.max(USER_QUERY_MAX_HEIGHT, expanded ? fullHeight : 0)
            : undefined,
        }}
        className={cn(
          'overflow-hidden whitespace-pre-wrap [overflow-wrap:anywhere] transition-[max-height] duration-300 ease-out motion-reduce:transition-none',
          clamped &&
            '[mask-image:linear-gradient(to_bottom,black_0%,black_70%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_0%,black_70%,transparent_100%)]'
        )}
      >
        {children}
      </div>
      {collapsible && (
        <div
          className={cn('flex justify-center', expanded ? 'pt-2' : 'absolute inset-x-0 bottom-0')}
        >
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            aria-label={label}
            title={label}
            className="flex size-7 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronDown className={cn('size-4 transition-transform', expanded && 'rotate-180')} />
          </button>
        </div>
      )}
    </div>
  );
}

/** 展开的分组平铺出来的子项：左侧细竖线串起，不带图标 */
export function isNestedRow(item: TimelineItem): boolean {
  return (item.kind === 'tool' || item.kind === 'thinking') && item.nested === true;
}

/** 每轮回复的身份头：标识 + 模型 + 时间，挂在本轮首个 assistant 行之上 */
export function ReplyHeader({ model, at }: { model?: string; at?: number }) {
  return (
    <div
      data-reply-header=""
      className="mb-[8px] flex min-h-[calc(20rem/14)] min-w-0 items-center gap-[8px] text-[calc(12rem/14)] select-none"
    >
      <span
        data-reply-avatar=""
        className="flex size-[calc(17rem/14)] shrink-0 items-center justify-center text-foreground"
      >
        <EnsoMark className="size-[calc(17rem/14)]" />
      </span>
      <span data-reply-name="" className="shrink-0 truncate font-medium text-foreground">
        {SYSTEM_ASSISTANT_DISPLAY_NAME}
      </span>
      {model && (
        <span
          data-reply-model=""
          className="min-w-0 truncate text-[calc(11rem/14)] text-muted-foreground"
        >
          {model}
        </span>
      )}
      {typeof at === 'number' && (
        <span data-reply-time="" className="shrink-0 text-[calc(11rem/14)] text-muted-foreground">
          {formatClock(at)}
        </span>
      )}
    </div>
  );
}

function CollapsedTurnBar({
  turnKey,
  timestamp,
  turnDurationMs,
  onToggle,
}: {
  turnKey: string;
  timestamp?: number;
  turnDurationMs?: number;
  onToggle?: (key: string, collapsed: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-1.5 text-[calc(11rem/14)] text-muted-foreground/80 select-none">
      <button
        type="button"
        onClick={() => onToggle?.(turnKey, false)}
        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground cursor-pointer border border-border/40"
        title={t('Expand')}
      >
        <ChevronRight className="h-3 w-3 shrink-0" />
        <span>{t('Expand')}</span>
      </button>
      {typeof timestamp === 'number' && <span>{formatClock(timestamp)}</span>}
      {turnDurationMs !== undefined && (
        <span>· {t('took {{duration}}', { duration: formatDuration(turnDurationMs) })}</span>
      )}
    </div>
  );
}

function UserMeta({
  turnKey,
  children,
  text,
  timestamp,
  canCollapse,
  deliveryState,
  onToggleTurn,
}: {
  turnKey: string;
  children?: ReactNode;
  text: string;
  timestamp?: number;
  canCollapse?: boolean;
  deliveryState?: 'pending' | 'rejected';
  onToggleTurn?: (key: string, collapsed: boolean) => void;
}) {
  const { t } = useI18n();
  const autoCollapseTurns = useSettingsStore((s) => s.autoCollapseTurns);
  return (
    <div
      data-user-meta=""
      data-delivery-state={deliveryState}
      className={cn(
        'flex min-h-[calc(24rem/14)] items-center gap-2 text-[calc(11rem/14)] text-faint transition-opacity select-none',
        !deliveryState &&
          '[@media(hover:hover)]:opacity-0 group-hover/user:opacity-100 focus-within:opacity-100'
      )}
    >
      {children}
      {deliveryState && (
        <span>{t(deliveryState === 'rejected' ? 'Not sent' : 'Delivery unconfirmed')}</span>
      )}
      {autoCollapseTurns && canCollapse && onToggleTurn && (
        <button
          type="button"
          onClick={() => onToggleTurn(turnKey, true)}
          className={cn(
            userActionClass,
            'cursor-pointer [@media(hover:hover)]:opacity-0 group-hover/user:opacity-100 focus-visible:opacity-100'
          )}
          title={t('Collapse')}
        >
          <ChevronDown className="h-3 w-3 shrink-0" />
          <span>{t('Collapse')}</span>
        </button>
      )}
      {text && (
        <span className="flex [@media(hover:hover)]:opacity-0 transition-opacity group-hover/user:opacity-100 focus-within:opacity-100">
          <CopyButton text={text} />
        </span>
      )}
      {typeof timestamp === 'number' && <span>{formatClock(timestamp)}</span>}
    </div>
  );
}

/** The host supplies only the content and actions it is authorized to display. */
export function UserMessageRow({
  item,
  alignStart,
  hideMeta,
  onToggleTurn,
  children,
  actions,
}: {
  item: Extract<TimelineItem, { kind: 'user' }>;
  alignStart?: boolean;
  hideMeta?: boolean;
  onToggleTurn?: TimelineRowProps['onToggleTurn'];
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      data-enso="message-user"
      className={cn('group/user flex flex-col gap-1.5', alignStart ? 'items-start' : 'items-end')}
    >
      {children}
      {item.collapsed ? (
        <CollapsedTurnBar
          turnKey={item.key}
          timestamp={item.timestamp}
          turnDurationMs={item.turnDurationMs}
          onToggle={onToggleTurn}
        />
      ) : (
        !hideMeta && (
          <UserMeta
            turnKey={item.key}
            text={item.text}
            timestamp={item.timestamp}
            deliveryState={item.deliveryState}
            canCollapse={item.canCollapse}
            onToggleTurn={onToggleTurn}
          >
            {actions}
          </UserMeta>
        )
      )}
    </div>
  );
}

export function ReplyBody({
  item,
  renderBody,
  beforeCopy,
  afterCopy,
  children,
}: {
  item: Extract<TimelineItem, { kind: 'text' }>;
  renderBody: (visibleText: string) => ReactNode;
  beforeCopy?: ReactNode;
  afterCopy?: ReactNode;
  children?: ReactNode;
}) {
  const displayedText = usePacedStreamingText(item.text, item.streaming);
  return (
    <div className="min-w-0 text-[calc(15rem/14)] leading-[calc(27rem/14)] [&_h1]:text-[calc(21rem/14)] [&_h2]:text-[calc(18rem/14)] [&_h3]:text-[calc(16rem/14)]">
      <div data-reply-body="" className="group/reply min-w-0">
        {renderBody(displayedText)}
        {item.turnEnd && !item.streaming && (
          <div
            data-reply-actions=""
            className="mt-1 flex flex-wrap items-center justify-end gap-1 text-muted-foreground transition-opacity duration-(--duration-quick) ease-(--ease-out) motion-reduce:transition-none [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover/reply:pointer-events-auto group-hover/reply:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
          >
            {beforeCopy}
            <CopyButton text={item.text} className={replyActionClass} />
            {afterCopy}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
