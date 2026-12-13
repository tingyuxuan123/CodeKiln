import type { BrowserTarget } from '@shared/browser/target';
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleDashed,
  CirclePause,
  Globe,
  LoaderCircle,
  Minus,
  RotateCw,
} from 'lucide-react';
import { useContext } from 'react';
import { addToast } from '@/components/ui/toast';
import { type TFunction, useI18n } from '@/i18n';
import { focusExistingBrowserTab } from '@/lib/sidePanelDock';
import { cn } from '@/lib/utils';
import { useBrowserProgress } from '@/stores/browserProgress';
import {
  type BrowserLabel,
  type BrowserStepView,
  type BrowserToolView,
  browserFeedback,
} from '@/stores/sessions/browserPresentation';
import { formatDuration } from '@/stores/sessions/stats';
import type { TimelineItem } from '@/stores/sessions/timeline';
import { ApprovalReviewBar } from './ApprovalReviewBar';
import { ChatSessionContext } from './chatHost';
import { ToolSummaryRow } from './ToolSummaryRow';

const labelText = (label: BrowserLabel, t: TFunction) =>
  label.text ??
  t(label.key ?? 'Operate browser', label.target ? { target: label.target } : undefined);

/** 回执说了哪个浏览器就说哪个；没有回执时什么也不说。 */
const targetText = (target: BrowserTarget | undefined, t: TFunction) =>
  target === 'external' ? t('Your browser') : target === 'builtin' ? t('Built-in browser') : null;

function ViewTab({ tabId }: { tabId: string }) {
  const { t } = useI18n();
  // Remote and observation timelines have no local chat owner. Never use the active session.
  const owner = useContext(ChatSessionContext);
  if (!owner) return null;
  return (
    <button
      type="button"
      className="inline-flex min-h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[calc(12rem/14)] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      title={t('View browser tab')}
      onClick={() => {
        if (!focusExistingBrowserTab(owner, tabId)) {
          addToast({ type: 'warning', title: t('This browser tab is no longer available.') });
        }
      }}
    >
      <span className="@max-[26rem]/browser:sr-only">{t('View browser tab')}</span>
      <ArrowUpRight aria-hidden className="size-3.5" />
    </button>
  );
}

const stepIcons = {
  completed: Check,
  running: LoaderCircle,
  failed: CircleAlert,
  pending: Circle,
  unknown: CircleDashed,
  'not-dispatched': Minus,
};

/** Deliberately no JSON/argument/output card. Full technical results remain in authoritative history. */
export function BrowserActivityRow({
  item,
  view,
}: {
  item: Extract<TimelineItem, { kind: 'tool' }>;
  view: BrowserToolView;
}) {
  const { t } = useI18n();
  const target = targetText(view.target, t);
  const reviewing = item.state === 'reviewing';
  const active = useBrowserProgress(
    useContext(ChatSessionContext),
    item.state === 'running' ? item.callId : undefined
  );
  const manual = active?.state.phase === 'manual';
  const running = item.state === 'running' && !manual;
  const progress =
    active?.state.phase === 'running' && active.state.total === view.steps.length
      ? active.state
      : undefined;
  const stopped = view.attention === 'cancelled' || view.attention === 'interrupted';
  const failed = item.state === 'error' && !view.attention && !view.retried;
  const singleStatus = running
    ? 'running'
    : reviewing || stopped
      ? 'pending'
      : failed
        ? 'failed'
        : view.attention === 'verify'
          ? 'unknown'
          : 'completed';
  const labels: BrowserStepView[] = view.steps.length
    ? view.steps
    : [{ ordinal: 0, label: view.label, status: singleStatus }];
  const message = browserFeedback(view);
  const detail = item.nested || view.steps.length > 1;
  return (
    <div
      data-browser-activity=""
      aria-busy={running}
      data-tool-nested={item.nested ? '' : undefined}
      className="@container/browser min-w-0 space-y-1"
    >
      {labels.map((original, index) => {
        const step: BrowserStepView = progress
          ? {
              ...original,
              status:
                index < progress.completed
                  ? 'completed'
                  : index === progress.completed
                    ? 'running'
                    : 'pending',
            }
          : original;
        const label = labelText(step.label, t);
        const Icon = reviewing ? CirclePause : detail ? stepIcons[step.status] : Globe;
        const live = running && (progress ? step.status === 'running' : view.steps.length <= 1);
        const pending = step.status === 'pending';
        const repeats = step.repeats ?? view.repeats;
        if (view.retried && step.status === 'not-dispatched')
          return (
            <details
              key={step.ordinal}
              className="group/retry text-[calc(12rem/14)] text-muted-foreground"
            >
              <summary className="flex min-h-6 cursor-pointer list-none items-center gap-2 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                <RotateCw className="mx-[calc(5rem/14)] size-3 shrink-0" aria-hidden />
                <span className="min-w-0 truncate" title={label}>
                  {label}
                </span>
                <span className="shrink-0">{t('Retried')}</span>
                <ChevronRight
                  aria-hidden
                  className="size-3 shrink-0 transition-transform group-open/retry:rotate-90"
                />
              </summary>
              <div className="ml-[calc(29rem/14)] mt-1 leading-relaxed [overflow-wrap:anywhere]">
                {t('Input not sent')} · {t(message || 'Browser action did not finish.')}
              </div>
              {index === 0 && view.tabId && <ViewTab tabId={view.tabId} />}
            </details>
          );
        return (
          <div
            key={`${item.key}:${step.ordinal}`}
            data-step-state={progress ? step.status : undefined}
            className={cn(
              'flex min-w-0 items-center gap-2 text-[calc(13rem/14)] text-muted-foreground',
              detail ? 'min-h-[calc(24rem/14)]' : 'min-h-[calc(30rem/14)] text-foreground/80',
              pending && !reviewing && 'text-muted-foreground/75',
              live && 'font-medium text-foreground',
              failed && step.status === 'failed' && 'text-destructive',
              (step.status === 'unknown' || (failed && step.status === 'not-dispatched')) &&
                'text-warning'
            )}
          >
            <span
              className={cn(
                'inline-flex size-[calc(22rem/14)] shrink-0 items-center justify-center',
                !detail &&
                  'rounded-[calc(7rem/14)] border border-border/55 bg-secondary/50 text-muted-foreground',
                step.status === 'completed' && detail && 'opacity-65',
                live && (detail ? 'text-brand' : 'codekiln-step-icon-live')
              )}
              title={target ?? undefined}
            >
              <Icon
                aria-hidden
                className={cn(
                  'size-[calc(13rem/14)]',
                  pending && !reviewing && detail && 'size-2.5',
                  Icon === LoaderCircle && 'motion-safe:animate-spin'
                )}
              />
            </span>
            <span
              className={cn('min-w-0 [overflow-wrap:anywhere]', live && 't-shimmer')}
              data-text={live ? label : undefined}
            >
              {label}
            </span>
            {repeats && (
              <span className="shrink-0 text-[calc(12rem/14)] tabular-nums text-muted-foreground">
                ×{repeats}
              </span>
            )}
            {index === 0 && target && (
              <span
                className={view.target === 'builtin' ? 'sr-only' : 'shrink-0 text-xs opacity-70'}
                data-browser-target={view.target}
              >
                {target}
              </span>
            )}
            {step.status === 'failed' && <span className="shrink-0 text-xs">{t('Failed')}</span>}
            {item.state === 'error' && !view.retried && step.status === 'completed' && (
              <span className="shrink-0 text-xs">{t('Completed')}</span>
            )}
            {step.status === 'not-dispatched' && (
              <span className="shrink-0 text-xs">{t('Input not sent')}</span>
            )}
            {step.status === 'unknown' && (
              <span className="shrink-0 text-xs">{t('Needs verification')}</span>
            )}
            {item.state === 'error' && pending && step.ordinal > 0 && (
              <span className="shrink-0 text-xs">{t('Not executed')}</span>
            )}
            {reviewing && !item.nested && (
              <span className="shrink-0 text-xs">{t('Pending approval')}</span>
            )}
            {live && !item.nested && (
              <span className="shrink-0 text-xs text-muted-foreground">{t('In progress')}</span>
            )}
            {index === 0 && !item.nested && manual && (
              <span className="shrink-0 text-xs">{t('Manual control')}</span>
            )}
            {index === 0 && !item.nested && active && <ViewTab tabId={active.tabId} />}
            {index === 0 && view.tabId && <ViewTab tabId={view.tabId} />}
          </div>
        );
      })}
      {!view.retried && (item.state === 'error' || message) && (
        <div
          role="status"
          className={cn(
            'ml-[calc(29rem/14)] text-[calc(12rem/14)] leading-relaxed [overflow-wrap:anywhere]',
            failed && !view.steps.some((s) => s.status === 'not-dispatched')
              ? 'text-destructive'
              : stopped
                ? 'text-muted-foreground'
                : 'text-warning'
          )}
        >
          {view.invalidWaitStep
            ? t('Step {{step}} is missing the text to wait for. No steps were executed.', {
                step: view.invalidWaitStep,
              })
            : t(message || 'Browser action did not finish.')}
        </div>
      )}
      {item.approvalReview && <ApprovalReviewBar value={item.approvalReview} />}
    </div>
  );
}

export function BrowserActivityHead({
  item,
  onToggle,
}: {
  item: Extract<TimelineItem, { kind: 'tool-group' }>;
  onToggle?: (key: string) => void;
}) {
  const { t } = useI18n();
  const browser = item.browser!;
  const target = targetText(browser.target, t);
  const active = useBrowserProgress(useContext(ChatSessionContext), browser.activeCallId);
  const manual = active?.state.phase === 'manual';
  const progress = active?.state.phase === 'running' ? active.state : undefined;
  const batch = active
    ? item.children.find((child) => child.kind === 'tool' && child.callId === browser.activeCallId)
    : undefined;
  const currentStep =
    batch?.kind === 'tool' && progress && batch.browser?.steps.length === progress.total
      ? batch.browser.steps[progress.completed]
      : undefined;
  const running = item.exploring && !browser.reviewing && !manual;
  const currentLabel = currentStep?.label ?? (!progress ? browser.liveLabel : undefined);
  const issue = !!(browser.failed || browser.warnings || browser.stopped);
  const purpose = browser.label ? labelText(browser.label, t) : undefined;
  const title =
    purpose ??
    (issue || item.exploring
      ? t('Operate browser')
      : t('Used browser {{count}} times', { count: browser.count }));
  const meta: string[] = [];
  if (manual) meta.push(t('Manual control'));
  else if (progress)
    meta.push(
      progress.completed === progress.total
        ? t('Checking the page')
        : `${progress.completed + 1}/${progress.total}`
    );
  else if (browser.planned) {
    if (running) meta.push(t('In progress'));
    meta.push(t('{{count}} steps', { count: browser.planned }));
  } else if (issue) {
    if (browser.completed) meta.push(t('{{count}} completed', { count: browser.completed }));
    else if (browser.count === 0 && !browser.warnings) meta.push(t('Not executed'));
  } else if (purpose) meta.push(t('{{count}} actions', { count: browser.count }));
  if (browser.durationMs !== undefined && !issue && !item.exploring)
    meta.push(formatDuration(browser.durationMs));
  if (target && browser.target === 'external') meta.push(target);
  const hint = [
    title,
    target,
    browser.retried && t('Retried'),
    browser.thinkingMs !== null &&
      t('Thought for {{duration}}', { duration: formatDuration(browser.thinkingMs) }),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div data-browser-group="" aria-busy={running} className="@container/browser min-w-0">
      <ToolSummaryRow
        icon={manual || browser.reviewing || browser.stopped ? CirclePause : Globe}
        title={hint}
        summary={
          <span
            className={cn('min-w-0 truncate font-medium', running && 't-shimmer')}
            data-text={running ? title : undefined}
          >
            {title}
          </span>
        }
        trailing={
          meta.length ? (
            <span
              data-browser-target={browser.target}
              className={cn(
                'shrink-0 text-[calc(12rem/14)] text-muted-foreground tabular-nums',
                issue && '@max-[26rem]/browser:sr-only'
              )}
            >
              {meta.join(' · ')}
            </span>
          ) : undefined
        }
        status={
          issue || browser.reviewing ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-[calc(12rem/14)] font-medium">
              {browser.reviewing && <span>{t('Pending approval')}</span>}
              {browser.stopped && (
                <span className="text-muted-foreground">
                  {t(browser.stopped === 'cancelled' ? 'Cancelled' : 'Interrupted')}
                </span>
              )}
              {browser.failed > 0 && (
                <span className="shrink-0 text-destructive">
                  {t('{{count}} failed', { count: browser.failed })}
                </span>
              )}
              {browser.warnings > 0 && (
                <span className="inline-flex items-center gap-1 text-warning">
                  <CircleAlert aria-hidden className="size-3.5" />
                  {browser.verifyStep
                    ? t('Step {{step}} needs verification', { step: browser.verifyStep })
                    : t('{{count}} to verify', { count: browser.warnings })}
                </span>
              )}
            </span>
          ) : undefined
        }
        actions={
          active ? (
            <ViewTab tabId={active.tabId} />
          ) : browser.tabId ? (
            <ViewTab tabId={browser.tabId} />
          ) : undefined
        }
        running={running}
        failed={browser.failed > 0}
        expanded={item.expanded}
        onToggle={() => onToggle?.(item.key)}
      />
      {running && currentLabel && !item.expanded && (
        <div
          role="status"
          className="ml-[calc(29rem/14)] flex min-w-0 items-center gap-1.5 text-[calc(12rem/14)] text-muted-foreground"
        >
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-brand motion-safe:animate-pulse"
          />
          <span className="truncate">{labelText(currentLabel, t)}</span>
        </div>
      )}
    </div>
  );
}
