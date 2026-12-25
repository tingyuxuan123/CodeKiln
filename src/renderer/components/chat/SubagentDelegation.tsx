import type { AgentRunProgress, SubagentRunSettlement } from '@shared/types/agent';
import { modelDisplayName } from '@shared/virtualModels';
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronRight,
  CodeXml,
  FlaskConical,
  GitFork,
  ScanSearch,
  ShieldCheck,
} from 'lucide-react';
import { type ReactNode, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSubagentDirectory } from '@/hooks/useSubagentDirectory';
import { useSubagentProcess } from '@/hooks/useSubagentProcess';
import { useI18n } from '@/i18n';
import type { SubagentDirectoryEntry } from '@/lib/subagentTargets';
import { cn } from '@/lib/utils';
import { useSessionsStore } from '@/stores/sessions';
import type { Delegation, DelegationBranch } from '@/stores/sessions/delegation';
import { formatDuration } from '@/stores/sessions/stats';
import { useSettingsStore } from '@/stores/settings';
import { useSubagentRunsStore } from '@/stores/subagentRuns';
import { AnimatedCollapse } from './AnimatedCollapse';
import { CodeKilnWorkingIcon } from './CodeKilnWorkingIcon';
import { ChatSessionContext, useChatHost } from './chatHost';
import { SegmentedRing } from './SegmentedRing';
import { AgentStatusLabel, AgentTabIcon, agentTabState, turnDetails } from './SubagentObservation';
import { delegationConclusion } from './subagentReceipt';
import {
  agentCardTitle,
  agentDurationMs,
  delegationState,
  formatAgentActivity,
  shortenPaths,
} from './taskDock';
import { useReducedMotion } from './WorkingStatus';
import './subagentDelegation.css';

const roleIcons = new Map([
  ['scout', ScanSearch],
  ['reviewer', ShieldCheck],
  ['tester', FlaskConical],
  ['worker', CodeXml],
]);

/** Owned by one chat session. Retain a bounded preview, never a second child transcript. */
type SeenRun = {
  settlement?: SubagentRunSettlement;
  text?: string;
  tools?: number;
  model?: string;
};
export type DelegationMemory = Map<string, SeenRun>;

const runKey = (parent: string, agent: string, run: string) => JSON.stringify([parent, agent, run]);

/** A virtualized row can miss several consecutive settlements of the same coworker. */
export function useDelegationMemory(parent: string, active: boolean) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: switching conversations discards the projection
  const memory = useMemo<DelegationMemory>(() => new Map(), [parent]);
  useLayoutEffect(() => {
    if (!parent || !active) return;
    const capture = ({ conversations }: ReturnType<typeof useSessionsStore.getState>) => {
      for (const id of conversations[parent]?.coworkerIds ?? []) {
        const child = conversations[id];
        const run = child?.lastSubagentRun;
        if (
          !run ||
          child.parentId !== parent ||
          child.child?.parentId !== parent ||
          child.child.dispatchOrigin !== 'agent-tool'
        )
          continue;
        const key = runKey(parent, child.child.agentInstanceId, run.runId);
        const saved = memory.get(key) ?? {};
        if (saved.settlement === run) continue;
        saved.settlement = run;
        if (run.startedAt !== undefined && child.messages.length && child.status !== 'running') {
          const details = turnDetails(child.messages, run.startedAt);
          saved.text = details.text;
          saved.tools = details.tools;
          saved.model = child.lastModelId;
        }
        memory.set(key, saved);
      }
    };
    capture(useSessionsStore.getState());
    return useSessionsStore.subscribe(capture);
  }, [parent, active, memory]);
  return memory;
}

/** The directory describes an instance, not a Run. Don't let a later send rewrite an earlier card. */
function branchView(
  branch: DelegationBranch,
  entry: SubagentDirectoryEntry | undefined,
  runs: AgentRunProgress[] | undefined,
  last: SubagentRunSettlement | undefined,
  turnRunning: boolean,
  saved: SeenRun
) {
  const current = runs?.find((r) => r.agentId === branch.agentId && r.runId === branch.runId);
  const settled = last?.runId === branch.runId ? last : saved.settlement;
  const terminal = ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(branch.status);
  const status = terminal ? branch.status : (settled?.status ?? current?.status ?? branch.status);
  const ended = ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(status);
  const foreground = current && !ended && current.status !== 'queued';
  const latest =
    last?.runId === branch.runId &&
    entry?.status !== 'running' &&
    !runs?.some(
      (r) => r.agentId === branch.agentId && r.runId !== branch.runId && r.status !== 'queued'
    );
  const pending = foreground ? entry?.pending : undefined;
  const unknown = !ended && !current && !turnRunning;
  const label = { status, pending, ended, closed: false };
  const state: ReturnType<typeof agentTabState> = unknown ? 'idle' : agentTabState(label);
  return {
    branch,
    entry,
    state,
    label,
    current,
    saved,
    settled,
    latest,
    unknown,
    error: settled?.error,
    duration:
      branch.durationMs ??
      agentDurationMs(
        {
          createdAt: 0,
          running: !!current && !ended,
          elapsedMs: current?.elapsedMs,
          startedAt: settled?.startedAt,
          finishedAt: settled?.finishedAt,
        },
        Date.now()
      ),
    childId: ((latest || foreground) && entry?.childConversationId) || undefined,
  } as const;
}

type View = ReturnType<typeof branchView>;

function BranchCard({ view, open, animate }: { view: View; open?: () => void; animate: boolean }) {
  const { t } = useI18n();
  const { branch, entry, label, state, current, childId, latest } = view;
  const virtualModels = useSettingsStore((s) => s.virtualModels);
  const messages = useSessionsStore((s) =>
    childId ? s.conversations[childId]?.messages : undefined
  );
  const start = useSessionsStore((s) =>
    childId
      ? latest
        ? s.conversations[childId]?.lastSubagentRun?.startedAt
        : s.conversations[childId]?.runStartedAt
      : undefined
  );
  const details = useMemo(
    () => (messages?.length && start !== undefined ? turnDetails(messages, start) : undefined),
    [messages, start]
  );
  const tools = branch.tools ?? details?.tools ?? view.saved.tools;
  const title = agentCardTitle(branch.title || entry?.title || current?.title || t('Subagent'));
  const model = branch.model ?? (childId ? entry?.modelId : undefined) ?? view.saved.model;
  const Icon =
    roleIcons.get(branch.role ?? entry?.agentTypeKey?.replace(/^agent:/, '') ?? '') ?? Bot;
  const action = state === 'attention' || state === 'waiting';
  const activity = current?.activity;
  const preview = current?.text?.trim() || (latest ? details?.text : undefined) || view.saved.text;
  useLayoutEffect(() => {
    if (!latest) return;
    if (model) view.saved.model = model;
    if (details) {
      view.saved.text = details.text;
      view.saved.tools = details.tools;
    }
  }, [latest, details, model, view.saved]);
  const status = view.unknown ? t('Status unknown') : <AgentStatusLabel entry={label} />;
  const summary =
    state === 'completed'
      ? delegationConclusion({ summary: branch.summary, text: branch.text || preview })
      : state === 'failed'
        ? view.error || branch.text || t('Failed')
        : state === 'running'
          ? activity && (activity.phase !== 'writing' || !preview)
            ? formatAgentActivity(activity, {
                thinking: t('Thinking…'),
                writing: t('Writing reply…'),
              })
            : preview || t('Running')
          : action
            ? t('Waiting for you to handle it')
            : '';
  const line = shortenPaths(summary.replace(/\s+/g, ' ').trim());
  const metrics = [
    view.duration !== undefined && formatDuration(view.duration),
    tools !== undefined && t('{{count}} tool calls', { count: tools }),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      className="delegation-card"
      data-branch={branch.key}
      data-subagent-open={open ? branch.agentId : undefined}
      disabled={!open}
      onClick={open}
    >
      <span className="flex items-center gap-1.5">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate text-[calc(13rem/14)] font-medium text-foreground" title={title}>
          {title}
        </span>
        <span className="shrink-0">
          {branch.operation === 'send' ? t('Follow-up') : t('New dispatch')}
        </span>
        {model && (
          <span className="delegation-model truncate" title={model}>
            {modelDisplayName(virtualModels, model)}
          </span>
        )}
        <span className="delegation-status ml-auto flex min-w-0 shrink-0 items-center gap-1">
          <AgentTabIcon state={state} />
          <span className="truncate">{status}</span>
        </span>
      </span>
      {branch.task && <span className="truncate">{shortenPaths(branch.task)}</span>}
      {line && (
        <span
          className={cn(
            'truncate text-foreground/90',
            animate && state === 'running' && 't-shimmer',
            (action || state === 'failed') && 'delegation-status'
          )}
          data-text={line}
        >
          {line}
        </span>
      )}
      <span className="flex items-center gap-2 tabular-nums">
        <span className="truncate">{metrics}</span>
        {open && (
          <span
            className={cn(
              'ml-auto inline-flex shrink-0 items-center gap-0.5',
              action && 'text-warning font-medium'
            )}
          >
            {action ? t('Review now') : t('Details')}
            <ArrowUpRight className="size-3" aria-hidden />
          </span>
        )}
      </span>
    </button>
  );
}

/** Measure only the stationary slots. Entrance transforms on their children never affect d. */
function usePaths(count: number, expanded: boolean) {
  const stage = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: appended slots need observing too
  useLayoutEffect(() => {
    const root = stage.current;
    const ring = anchor.current;
    if (!expanded || !root || !ring) return;
    const slots = [...root.querySelectorAll<HTMLElement>('.delegation-slot')];
    const measure = () => {
      const box = root.getBoundingClientRect();
      if (!box.width) return;
      const circle = ring.getBoundingClientRect();
      const narrow = box.width < 460;
      const x = circle.left - box.left + circle.width * (narrow ? 0.5 : 0.92);
      const y = circle.top - box.top + circle.height * (narrow ? 0.92 : 0.5);
      setPaths(
        slots.map((slot) => {
          const rect = slot.getBoundingClientRect();
          const end = rect.left - box.left;
          const mid = rect.top - box.top + rect.height / 2;
          const dx = (end - x) * 0.53;
          return narrow
            ? `M${x} ${y} V${mid - 10} Q${x} ${mid} ${x + 10} ${mid} H${end}`
            : `M${x} ${y} C${x + dx} ${y} ${end - dx} ${mid} ${end} ${mid}`;
        })
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of [root, ring, ...slots]) observer.observe(el);
    return () => observer.disconnect();
  }, [count, expanded]);
  return { stage, anchor, paths };
}

/** One shot per observed transition. Reflow, ordinary progress ticks and hover cannot restart it. */
function useReturns(views: View[], enabled: boolean) {
  const previous = useRef(new Map<string, View['state']>());
  const [flights, setFlights] = useState<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    const next = new Map(views.map((v) => [v.branch.key, v.state]));
    const returning = new Set<string>();
    for (const [key, state] of next) {
      const from = previous.current.get(key);
      if (
        enabled &&
        state === 'completed' &&
        (flights.has(key) || from === 'running' || from === 'waiting' || from === 'attention')
      )
        returning.add(key);
    }
    previous.current = next;
    if (returning.size !== flights.size || [...returning].some((key) => !flights.has(key)))
      setFlights(returning);
  });
  return {
    flights,
    arrive: (key: string) =>
      setFlights((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      }),
  };
}

export function SubagentDelegation({
  batch,
  live,
  memory,
  children,
}: {
  batch: Delegation;
  live: boolean;
  memory?: DelegationMemory;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const host = useChatHost();
  const parentId = useContext(ChatSessionContext) ?? host?.sessionId ?? '';
  const directory = useSubagentDirectory(parentId, false);
  const runs = useSubagentRunsStore((s) => s.byConversation[parentId]);
  const { openableAgentIds, openAgent } = useSubagentProcess(
    parentId,
    batch.branches.map((b) => b.agentId)
  );
  const entries = batch.branches.map((b) =>
    openableAgentIds.has(b.agentId) ? directory.find((e) => e.agentId === b.agentId) : undefined
  );
  const last = useSessionsStore(
    useShallow((s) =>
      entries.map((e) => e && s.conversations[e.childConversationId]?.lastSubagentRun)
    )
  );
  const local = useRef<DelegationMemory>(new Map());
  const seen = memory ?? local.current;
  const keys = batch.branches.map((b) => runKey(parentId, b.agentId, b.runId));
  const views = batch.branches.map((b, i) =>
    branchView(b, entries[i], runs, last[i], batch.turnRunning, seen.get(keys[i]) ?? {})
  );
  useLayoutEffect(() => {
    for (const [i, view] of views.entries()) {
      if (view.settled) view.saved.settlement = view.settled;
      seen.set(keys[i], view.saved);
    }
  }, [views, keys, seen]);
  const [expanded, setExpanded] = useState(true);
  const [info, setInfo] = useState(false);
  const [focus, setFocus] = useState(-1);
  const reduced = useReducedMotion();
  const { stage, anchor, paths } = usePaths(views.length, expanded);
  const { segments, phase, animate } = delegationState(
    views.map((v) => v.state),
    { live, turnRunning: batch.turnRunning, hasFollowingText: batch.hasFollowingText }
  );
  const motion = animate && !reduced;
  const { flights, arrive } = useReturns(views, motion && expanded && paths.length > 0);
  const returning = motion && flights.size > 0;
  const fused = !returning && phase !== 'branches';
  const done = segments.filter((tone) => tone === 'done').length;
  const pending = segments.filter((tone) => tone === 'attention').length;
  const status =
    phase === 'synthesizing' && fused
      ? t('Summarizing results…')
      : pending
        ? t('{{count}} waiting', { count: pending })
        : segments.includes('error')
          ? t('Failed')
          : segments.includes('active')
            ? t('Running')
            : done === views.length
              ? t('Completed')
              : '';
  const [ripple, setRipple] = useState(0);
  return (
    <div
      className="delegation"
      data-delegation={phase}
      data-motion={motion}
      data-single={views.length === 1}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="delegation-toggle"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded);
            setFocus(-1);
          }}
        >
          <GitFork className="size-4 shrink-0 rotate-[-90deg]" aria-hidden />
          <span className="font-medium text-foreground">{t('Delegation')}</span>
          <span className="tabular-nums">
            {done}/{views.length}
          </span>
          <span className="truncate" aria-live={live ? 'polite' : 'off'}>
            {status}
          </span>
          <ChevronRight className={cn('size-3.5 shrink-0', expanded && 'rotate-90')} aria-hidden />
        </button>
        {!host && children}
      </div>
      <AnimatedCollapse open={expanded}>
        <div ref={stage} className="delegation-stage">
          <svg className="delegation-links" aria-hidden="true">
            {views.map(({ branch }, i) => {
              const path = paths[i];
              if (!path) return null;
              const flight = motion && flights.has(branch.key);
              return (
                <g
                  key={branch.key}
                  data-tone={segments[i]}
                  data-focus={focus < 0 ? undefined : focus === i}
                >
                  <path d={path} fill="none" />
                  {motion && (flight || segments[i] === 'active') && (
                    <circle
                      key={flight ? 'return' : 'flow'}
                      r="2.3"
                      className={flight ? 'delegation-return' : 'delegation-flow'}
                      style={{ offsetPath: `path('${path}')` }}
                      onAnimationEnd={
                        flight
                          ? () => {
                              arrive(branch.key);
                              setRipple((n) => n + 1);
                            }
                          : undefined
                      }
                    />
                  )}
                </g>
              );
            })}
          </svg>
          <div className="delegation-root">
            <div className="delegation-ring" ref={anchor} aria-hidden="true">
              <SegmentedRing
                className="size-full"
                topology={{ focus, fused }}
                segments={segments.map((tone, i) =>
                  returning && flights.has(views[i].branch.key) ? 'active' : tone
                )}
              />
              {fused && phase === 'settled' ? (
                <Check className="absolute size-1/2 text-success" />
              ) : (
                (segments.includes('active') || returning || phase === 'synthesizing') && (
                  <CodeKilnWorkingIcon />
                )
              )}
              {motion && ripple > 0 && <span key={ripple} className="delegation-ripple" />}
            </div>
            <span>{t('Main session')}</span>
          </div>
          <div className="delegation-list">
            {views.map((view, i) => (
              <div
                key={view.branch.key}
                className="delegation-slot"
                data-tone={segments[i]}
                data-focus={focus < 0 ? undefined : focus === i}
                onMouseEnter={() => setFocus(i)}
                onMouseLeave={() => setFocus(-1)}
                onFocus={() => setFocus(i)}
                onBlur={() => setFocus(-1)}
              >
                <div
                  ref={(node) => {
                    if (node && motion && !seen.has(keys[i]))
                      node.classList.add('delegation-enter');
                  }}
                >
                  <BranchCard
                    view={view}
                    animate={motion}
                    open={view.entry ? () => openAgent(view.branch.agentId) : undefined}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
        <button
          type="button"
          className="delegation-toggle ml-auto"
          aria-expanded={info}
          onClick={() => setInfo(!info)}
        >
          {t('Run info')} <ChevronRight className={cn('size-3', info && 'rotate-90')} aria-hidden />
        </button>
        <AnimatedCollapse open={info}>
          <div className="max-h-80 overflow-auto rounded-[8px] bg-muted/40 p-2 font-mono text-[calc(11rem/14)]">
            {batch.rows.map((row) => (
              <pre key={row.key} className="mb-2 whitespace-pre-wrap">
                {[row.sentMessage, row.delegationCall?.output].filter(Boolean).join('\n')}
              </pre>
            ))}
          </div>
        </AnimatedCollapse>
      </AnimatedCollapse>
    </div>
  );
}
