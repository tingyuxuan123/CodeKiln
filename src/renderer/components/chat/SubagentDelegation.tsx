import type { AgentRunProgress, SubagentRunSettlement } from '@shared/types/agent';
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
import {
  type CSSProperties,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
import { ChatSessionContext, useChatHost } from './chatHost';
import { SegmentedRing } from './SegmentedRing';
import { SubagentElapsed } from './SubagentElapsed';
import { AgentStatusLabel, AgentTabIcon, agentTabState, turnDetails } from './SubagentObservation';
import { delegationConclusion } from './subagentReceipt';
import { ToolNotices } from './ToolNotices';
import {
  agentCardTitle,
  delegationState,
  formatAgentActivity,
  settledAgentDurationMs,
  shortDelegationModel,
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

const runKey = (parent: string, agent: string, run: string, fallbackKey: string) =>
  run ? JSON.stringify([parent, agent, run]) : JSON.stringify([parent, 'pending', fallbackKey]);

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
        const key = runKey(parent, child.child.agentInstanceId, run.runId, '');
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
  saved: SeenRun,
  receivedAt: number | undefined
) {
  const current =
    branch.runId && runs
      ? runs.find((r) => r.agentId === branch.agentId && r.runId === branch.runId)
      : undefined;
  const settled = branch.runId && last?.runId === branch.runId ? last : saved.settlement;
  const terminal = ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(branch.status);
  const status = terminal ? branch.status : (settled?.status ?? current?.status ?? branch.status);
  const ended = ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(status);
  const foreground = current && !ended && current.status !== 'queued';
  const latest =
    !!branch.runId &&
    last?.runId === branch.runId &&
    entry?.status !== 'running' &&
    !runs?.some(
      (r) => r.agentId === branch.agentId && r.runId !== branch.runId && r.status !== 'queued'
    );
  const pending = foreground ? entry?.pending : undefined;
  const unknown = !ended && !current && !turnRunning;
  const label = { status, pending, ended, closed: false };
  const state: ReturnType<typeof agentTabState> = unknown ? 'idle' : agentTabState(label);
  const runningNow = !ended && (!!current || turnRunning);
  // entry.startedAt belongs to the instance's last settlement, possibly a different Run.
  const startedAt = settled?.startedAt ?? branch.startedAt;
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
    liveSince: runningNow ? (current ? receivedAt : startedAt) : undefined,
    duration: branch.durationMs ?? settledAgentDurationMs(startedAt, settled?.finishedAt),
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
  const shortModel = model ? shortDelegationModel(virtualModels, model) : undefined;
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
            : preview || t('Thinking…')
          : action
            ? t('Waiting for you to handle it')
            : '';
  const line = shortenPaths(summary.replace(/\s+/g, ' ').trim());
  const duration =
    view.duration !== undefined ? (
      formatDuration(view.duration)
    ) : view.liveSince !== undefined ? (
      <SubagentElapsed since={view.liveSince} elapsedMs={current?.elapsedMs} />
    ) : null;
  return (
    <button
      type="button"
      className="delegation-card"
      data-branch={branch.key}
      data-subagent-open={open ? branch.agentId : undefined}
      disabled={!open}
      onClick={open}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="delegation-role-icon" aria-hidden="true">
          <Icon className="size-3.5" />
        </span>
        <span className="truncate text-[calc(13rem/14)] font-medium text-foreground" title={title}>
          {title}
        </span>
        {branch.operation === 'send' && (
          <span className="delegation-badge shrink-0">{t('Follow-up')}</span>
        )}
        {shortModel && (
          <span className="delegation-model truncate" title={model}>
            {shortModel}
          </span>
        )}
        <span className="delegation-status ml-auto flex min-w-0 shrink-0 items-center gap-1">
          <AgentTabIcon state={state} />
          <span className="truncate">{status}</span>
        </span>
      </span>
      {branch.task && (
        <span className="truncate text-muted-foreground/90">{shortenPaths(branch.task)}</span>
      )}
      {line && (
        <span
          className={cn(
            'truncate',
            state === 'completed' ? 'text-foreground/90' : 'text-muted-foreground',
            animate && state === 'running' && 't-shimmer',
            (action || state === 'failed') && 'delegation-status'
          )}
          data-text={line}
        >
          {line}
        </span>
      )}
      <span className="flex items-center gap-2 tabular-nums">
        <span className="truncate">
          {duration}
          {duration && tools !== undefined && ' · '}
          {tools !== undefined && t('{{count}} tool calls', { count: tools })}
        </span>
        {open && (
          <span
            className={cn(
              'delegation-open ml-auto inline-flex shrink-0 items-center gap-0.5',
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
      // Start cleanly outside the ring stroke so paths never clip into the segmented arcs.
      const x = narrow ? circle.left - box.left + circle.width / 2 : circle.right - box.left + 3;
      const y = narrow ? circle.bottom - box.top + 3 : circle.top - box.top + circle.height / 2;
      setPaths(
        slots.map((slot) => {
          const rect = slot.getBoundingClientRect();
          const end = rect.left - box.left - 1;
          const mid = rect.top - box.top + rect.height / 2;
          const dx = Math.max(10, (end - x) * 0.52);
          const r = Math.min(10, Math.max(4, end - x), Math.max(4, Math.abs(mid - y)));
          return narrow
            ? `M${x} ${y} V${mid - r} Q${x} ${mid} ${x + r} ${mid} H${end}`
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

/** Clean concentric kiln center that sits calmly inside the segmented ring without clutter. */
function RingCore({
  state,
  reduced,
}: {
  state: 'running' | 'synthesizing' | 'settled' | 'attention' | 'error' | 'idle';
  reduced: boolean;
}) {
  // This component remounts with the disclosure. A check already present on mount is static.
  const previous = useRef(state);
  const check = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    check.current?.classList.toggle(
      'delegation-check',
      !reduced && ['running', 'attention', 'synthesizing'].includes(previous.current)
    );
    previous.current = state;
  }, [state, reduced]);
  if (state === 'settled') {
    return <Check ref={check} className="absolute size-[42%] text-success" strokeWidth={2.4} />;
  }
  if (state === 'synthesizing') {
    return (
      <svg viewBox="0 0 48 48" className="delegation-core" aria-hidden="true">
        <circle cx="24" cy="24" r="8" className="delegation-synth-halo" />
        <circle cx="24" cy="24" r="3.6" className="delegation-synth-seed" />
      </svg>
    );
  }
  if (state === 'running') {
    return (
      <svg viewBox="0 0 48 48" className="delegation-core" aria-hidden="true">
        <circle
          cx="24"
          cy="24"
          r="11"
          fill="none"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeDasharray="17 54"
          className="delegation-inner-orbit"
        />
        <circle cx="24" cy="24" r="3.2" className="delegation-inner-seed" />
      </svg>
    );
  }
  if (state === 'attention') {
    return (
      <svg viewBox="0 0 48 48" className="delegation-core" aria-hidden="true">
        <circle
          cx="24"
          cy="24"
          r="8"
          fill="none"
          strokeWidth="1.6"
          className="delegation-warn-halo"
        />
        <circle cx="24" cy="24" r="3.5" className="delegation-warn-seed" />
      </svg>
    );
  }
  if (state === 'error') {
    return (
      <svg viewBox="0 0 48 48" className="delegation-core" aria-hidden="true">
        <line
          x1="24"
          y1="17.5"
          x2="24"
          y2="25.5"
          strokeWidth="2.4"
          strokeLinecap="round"
          className="stroke-destructive"
        />
        <circle cx="24" cy="30.2" r="1.6" className="fill-destructive" />
      </svg>
    );
  }
  return null;
}

export function SubagentDelegation({
  batch,
  live,
  memory,
  waitProgress,
  children,
}: {
  batch: Delegation;
  live: boolean;
  memory?: DelegationMemory;
  waitProgress?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const glowId = `delegation-glow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const host = useChatHost();
  const parentId = useContext(ChatSessionContext) ?? host?.sessionId ?? '';
  const directory = useSubagentDirectory(parentId, false);
  const runs = useSubagentRunsStore((s) => s.byConversation[parentId]);
  const receivedAt = useSubagentRunsStore((s) => s.receivedAtByConversation[parentId]);
  const agentIds = useMemo(
    () => batch.branches.map((b) => b.agentId).filter(Boolean),
    [batch.branches]
  );
  const { openableAgentIds, openAgent } = useSubagentProcess(parentId, agentIds);
  const entries = batch.branches.map((b) =>
    b.agentId && openableAgentIds.has(b.agentId)
      ? directory.find((e) => e.agentId === b.agentId)
      : undefined
  );
  const last = useSessionsStore(
    useShallow((s) =>
      entries.map((e) => e && s.conversations[e.childConversationId]?.lastSubagentRun)
    )
  );
  const local = useRef<DelegationMemory>(new Map());
  const seen = memory ?? local.current;
  const keys = batch.branches.map((b) => runKey(parentId, b.agentId, b.runId, b.key));
  const views = batch.branches.map((b, i) =>
    branchView(b, entries[i], runs, last[i], batch.turnRunning, seen.get(keys[i]) ?? {}, receivedAt)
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
  const enterMotion = live && !reduced;
  const { flights, arrive } = useReturns(views, motion && expanded && paths.length > 0);
  const returning = motion && flights.size > 0;
  const fused = !returning && phase !== 'branches';
  const done = segments.filter((tone) => tone === 'done').length;
  const pending = segments.filter((tone) => tone === 'attention').length;
  const notices = useMemo(() => batch.rows.flatMap((row) => row.notices ?? []), [batch.rows]);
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
  const coreState: Parameters<typeof RingCore>[0]['state'] =
    fused && phase === 'settled'
      ? 'settled'
      : fused && phase === 'synthesizing'
        ? 'synthesizing'
        : segments.includes('active') || returning
          ? 'running'
          : pending > 0
            ? 'attention'
            : segments.includes('error')
              ? 'error'
              : 'idle';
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
          <span
            className={cn('truncate', motion && phase === 'synthesizing' && fused && 't-shimmer')}
            data-text={status}
            aria-live={live ? 'polite' : 'off'}
          >
            {status}
          </span>
          <ChevronRight
            className={cn('size-3.5 shrink-0 transition-transform', expanded && 'rotate-90')}
            aria-hidden
          />
        </button>
        {!host && children}
        {expanded && (
          <button
            type="button"
            className="delegation-toggle delegation-info-toggle ml-auto"
            aria-expanded={info}
            onClick={() => setInfo(!info)}
          >
            {t('Run info')}{' '}
            <ChevronRight
              className={cn('size-3 transition-transform', info && 'rotate-90')}
              aria-hidden
            />
          </button>
        )}
      </div>
      <AnimatedCollapse open={expanded}>
        <div ref={stage} className="delegation-stage">
          <svg className="delegation-links" aria-hidden="true">
            <defs>
              <filter id={glowId} x="-120%" y="-120%" width="340%" height="340%">
                <feGaussianBlur stdDeviation="1.8" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>
            {views.map(({ branch }, i) => {
              const path = paths[i];
              if (!path) return null;
              const flight = motion && flights.has(branch.key);
              const flowing = motion && !flight && segments[i] === 'active';
              const phaseDelay = i * 420;
              return (
                <g
                  key={branch.key}
                  data-tone={flight ? 'done' : segments[i]}
                  data-focus={focus < 0 ? undefined : focus === i}
                >
                  <path d={path} fill="none" />
                  {flowing && (
                    <>
                      <circle
                        r="1.4"
                        className="delegation-flow delegation-tail-2"
                        style={
                          {
                            offsetPath: `path('${path}')`,
                            animationDelay: `${phaseDelay + 110}ms`,
                          } as CSSProperties
                        }
                      />
                      <circle
                        r="2.1"
                        className="delegation-flow delegation-tail-1"
                        style={
                          {
                            offsetPath: `path('${path}')`,
                            animationDelay: `${phaseDelay + 55}ms`,
                          } as CSSProperties
                        }
                      />
                      <circle
                        r="3"
                        filter={`url(#${glowId})`}
                        className="delegation-flow"
                        style={
                          {
                            offsetPath: `path('${path}')`,
                            animationDelay: `${phaseDelay}ms`,
                          } as CSSProperties
                        }
                      />
                    </>
                  )}
                  {flight && (
                    <>
                      <circle
                        r="2.2"
                        className="delegation-return delegation-tail-1"
                        style={
                          {
                            offsetPath: `path('${path}')`,
                            animationDelay: '45ms',
                          } as CSSProperties
                        }
                      />
                      <circle
                        r="3.5"
                        filter={`url(#${glowId})`}
                        className="delegation-return"
                        style={{ offsetPath: `path('${path}')` } as CSSProperties}
                        onAnimationEnd={() => {
                          arrive(branch.key);
                          setRipple((n) => n + 1);
                        }}
                      />
                    </>
                  )}
                </g>
              );
            })}
          </svg>
          <div className="delegation-root">
            <div
              className="delegation-ring"
              data-fused={fused || undefined}
              ref={anchor}
              aria-hidden="true"
            >
              <SegmentedRing
                className="size-full"
                topology={{ focus, fused }}
                segments={segments.map((tone, i) =>
                  returning && flights.has(views[i].branch.key) ? 'active' : tone
                )}
              />
              <RingCore state={coreState} reduced={reduced} />
              {motion && ripple > 0 && <span key={ripple} className="delegation-ripple" />}
            </div>
            <span
              className={cn(motion && phase === 'synthesizing' && fused && 't-shimmer')}
              data-text={phase === 'synthesizing' && fused ? t('Summarizing results…') : undefined}
            >
              {phase === 'synthesizing' && fused ? t('Summarizing results…') : t('Main session')}
            </span>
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
                    if (node && enterMotion && !seen.has(keys[i]))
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
        <AnimatedCollapse open={info}>
          <div className="mt-1.5 max-h-80 overflow-auto rounded-[8px] bg-muted/40 p-2 font-mono text-[calc(11rem/14)]">
            {!host && waitProgress}
            {batch.rows.map((row) => (
              <pre key={row.key} className="mb-2 whitespace-pre-wrap">
                {[row.sentMessage, row.delegationCall?.output].filter(Boolean).join('\n')}
              </pre>
            ))}
          </div>
        </AnimatedCollapse>
        {notices.length > 0 && (
          <div className="mt-1 rounded-[8px] border border-border/50 bg-muted/20">
            <ToolNotices notices={notices} />
          </div>
        )}
      </AnimatedCollapse>
    </div>
  );
}
