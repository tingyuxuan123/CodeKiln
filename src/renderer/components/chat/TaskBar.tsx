import type {
  BackgroundTaskInfo,
  SubagentActivity,
  SubagentInfo,
  TodoItem,
} from '@shared/types/agent';
import { modelDisplayName } from '@shared/virtualModels';
import {
  ArrowUpRight,
  Ban,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  CircleDot,
  Clock,
  Copy,
  FileText,
  LoaderCircle,
  MessageSquare,
  Search,
  Square,
  Terminal,
  TerminalSquare,
  Wrench,
  X,
} from 'lucide-react';
import { type ComponentType, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useSubagentDirectory } from '@/hooks/useSubagentDirectory';
import { useI18n } from '@/i18n';
import { parseMcpToolName, unwrapMcpProxyCall } from '@/lib/mcpToolName';
import { addSidePanelSubagent } from '@/lib/sidePanelDock';
import {
  resolveSubagentTarget,
  type SubagentDirectoryEntry,
  selectSubagentDirectory,
} from '@/lib/subagentTargets';
import { stripAnsi } from '@/lib/terminalText';
import { cn } from '@/lib/utils';
import { useSessionsStore } from '@/stores/sessions';
import { formatDuration } from '@/stores/sessions/stats';
import { useSettingsStore } from '@/stores/settings';
import { Markdown } from './Markdown';
import { SegmentedRing } from './SegmentedRing';
import { StepNode } from './StepNode';
import { summarizeSubagentToolArgs } from './subagentToolSummary';
import { TodoList } from './TodoBar';
import { shouldFollowTaskBarOutput } from './taskBarScroll';
import {
  agentCardTitle,
  agentDockSummary,
  agentDurationMs,
  agentRingSegments,
  bashDockSummary,
  bashRingSegments,
  DOCK_FILTERS,
  type DockFilter,
  type DockSummary,
  defaultDockFilter,
  dockAgentFilterCounts,
  dockTaskFilterCounts,
  filterDockAgents,
  filterDockTasks,
  formatAgentActivity,
  formatCommandForDisplay,
  isDockAgentRunning,
  latestSendBriefs,
  legacyAgentRingSegments,
  type RingTone,
  shortenPaths,
  spawnBriefs,
  type TodoDockSummary,
  todoDockSummary,
  todoRingSegments,
} from './taskDock';

interface TaskBarProps {
  sessionId: string;
  tasks: BackgroundTaskInfo[];
  /** 旧版 worker / 远程节点推送的子代理行；本机子代理以持久目录为准 */
  subagents: SubagentInfo[];
  /** 手机只读配对：停止会被 host 拦截，不给按钮 */
  readOnly?: boolean;
  /** 最新任务清单（「当前进度」按钮）；缺省不显示 */
  todos?: { id: string; todos: TodoItem[] } | null;
  /** 会话工作目录，用于折叠 `cd <cwd> &&` 前缀 */
  cwd?: string;
}

type DockKind = 'bash' | 'agent' | 'todo';

/**
 * 输入框上方的固定按钮条：「后台命令」「后台 Agent」「当前进度」各一枚，任务再多也只占一行。
 * 按钮直接带运行数与失败红点；点开在输入框上方弹出列表，可在「运行中 / 全部」间切换。
 * 子代理入口来自持久 child metadata：会话派过子代理就保留，全部结束后仍可回看。
 */
export function TaskBar({ sessionId, tasks, subagents, readOnly, todos, cwd }: TaskBarProps) {
  const { t } = useI18n();
  const directory = useSubagentDirectory(sessionId);
  const [open, setOpen] = useState<DockKind | null>(null);
  const [dismissedTodoId, setDismissedTodoId] = useState<string | null>(null);
  const bash = bashDockSummary(tasks);
  const progress = todoDockSummary(todos);
  const visibleProgress =
    progress && !(progress.completed && todos && dismissedTodoId === todos.id) ? progress : null;
  // 远程节点没有本机 child 会话，只有推送行；目录为空时退回推送行
  const legacyAgents = directory.length === 0 ? subagents : [];
  const agents =
    agentDockSummary(directory) ??
    (legacyAgents.length > 0
      ? {
          total: legacyAgents.length,
          running: legacyAgents.filter((agent) => agent.status === 'running').length,
          failed: legacyAgents.filter((agent) => agent.status === 'failed').length,
        }
      : null);
  const ref = useRef<HTMLDivElement>(null);

  const bashCounts = useMemo(() => dockTaskFilterCounts(tasks), [tasks]);
  const bashSegments = useMemo(() => bashRingSegments(tasks), [tasks]);
  const todoSegments = useMemo(() => (todos ? todoRingSegments(todos.todos) : []), [todos]);
  const agentSegments = useMemo(
    () =>
      directory.length > 0 ? agentRingSegments(directory) : legacyAgentRingSegments(legacyAgents),
    [directory, legacyAgents]
  );
  const agentCounts = useMemo<Record<DockFilter, number>>(() => {
    if (directory.length > 0) return dockAgentFilterCounts(directory);
    const runningCount = legacyAgents.filter((agent) => agent.status === 'running').length;
    return {
      recent: Math.min(legacyAgents.length, 6),
      running: runningCount,
      done: legacyAgents.length - runningCount,
      all: legacyAgents.length,
    };
  }, [directory, legacyAgents]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!bash && !agents && !visibleProgress) return null;
  const toggle = (kind: DockKind) => setOpen((current) => (current === kind ? null : kind));

  return (
    <div ref={ref} className="relative mb-1.5" data-task-dock="">
      {open === 'todo' && visibleProgress && todos && (
        <TodoPanel summary={visibleProgress} todos={todos.todos} onClose={() => setOpen(null)} />
      )}
      {open === 'bash' && bash && (
        <DockPanel
          icon={TerminalSquare}
          title={t('Background commands')}
          summary={bash}
          counts={bashCounts}
          onClose={() => setOpen(null)}
        >
          {(filter) => (
            <BashList
              sessionId={sessionId}
              tasks={filterDockTasks(tasks, filter)}
              readOnly={readOnly}
              cwd={cwd}
              filter={filter}
            />
          )}
        </DockPanel>
      )}
      {open === 'agent' && agents && (
        <DockPanel
          icon={Bot}
          title={t('Background Agent')}
          summary={agents}
          counts={agentCounts}
          onClose={() => setOpen(null)}
        >
          {(filter) =>
            directory.length > 0 ? (
              <AgentCards
                sessionId={sessionId}
                entries={filterDockAgents(directory, filter)}
                order={directory.map((entry) => entry.agentId)}
                readOnly={readOnly}
                filter={filter}
                onClose={() => setOpen(null)}
              />
            ) : (
              <LegacyAgentList
                sessionId={sessionId}
                agents={legacyAgents.filter(
                  (agent) => filter === 'all' || agent.status === 'running'
                )}
                readOnly={readOnly}
                filter={filter}
              />
            )
          }
        </DockPanel>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {bash && (
          <DockButton
            kind="bash"
            label={t('Background commands')}
            summary={bash}
            segments={bashSegments}
            open={open === 'bash'}
            onClick={() => toggle('bash')}
          />
        )}
        {agents && (
          <DockButton
            kind="agent"
            label={t('Background Agent')}
            summary={agents}
            segments={agentSegments}
            open={open === 'agent'}
            onClick={() => toggle('agent')}
          />
        )}
        {visibleProgress &&
          todos &&
          (visibleProgress.completed ? (
            <div
              data-task-dock-todo-completed=""
              className={cn(
                'inline-flex h-[calc(30rem/14)] max-w-full items-center overflow-hidden rounded-full bg-control/55 text-[calc(12.5rem/14)] transition-colors hover:bg-control/80',
                open === 'todo' && 'bg-control'
              )}
            >
              <button
                type="button"
                data-task-dock-button="todo"
                aria-expanded={open === 'todo'}
                aria-label={t('Current progress')}
                title={visibleProgress.displayTask}
                onClick={() => toggle('todo')}
                className="inline-flex h-full min-w-0 items-center gap-[8px] pr-[8px] pl-[12px] transition-colors"
              >
                <SegmentedRing segments={todoSegments} />
                <span className="max-w-[240px] truncate font-medium text-foreground">
                  {visibleProgress.displayTask ?? t('Current progress')}
                </span>
                <span className="shrink-0 text-muted-foreground/80 tabular-nums">
                  {visibleProgress.done}/{visibleProgress.total}
                </span>
              </button>
              <button
                type="button"
                data-task-dock-todo-dismiss=""
                aria-label={t('Dismiss')}
                title={t('Dismiss')}
                onClick={() => {
                  setDismissedTodoId(todos.id);
                  if (open === 'todo') setOpen(null);
                }}
                className="inline-flex h-full shrink-0 items-center pr-[10px] pl-[4px] text-muted-foreground/75 transition-colors hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              data-task-dock-button="todo"
              aria-expanded={open === 'todo'}
              aria-label={t('Current progress')}
              title={visibleProgress.displayTask}
              onClick={() => toggle('todo')}
              className={cn(
                'inline-flex h-[calc(30rem/14)] max-w-full items-center gap-[8px] rounded-full bg-control/55 px-[12px] text-[calc(12.5rem/14)] transition-colors hover:bg-control/85',
                open === 'todo' && 'bg-control'
              )}
            >
              <SegmentedRing segments={todoSegments} pulseActive={visibleProgress.active} />
              <span className="max-w-[240px] truncate font-medium text-foreground">
                {visibleProgress.displayTask ?? t('Current progress')}
              </span>
              <span className="shrink-0 text-muted-foreground/80 tabular-nums">
                {visibleProgress.done}/{visibleProgress.total}
              </span>
            </button>
          ))}
      </div>
    </div>
  );
}

/** 「当前进度」弹层：完整清单，无筛选（清单本身就是整表） */
export function TodoPanel({
  summary,
  todos,
  onClose,
}: {
  summary: TodoDockSummary;
  todos: TodoItem[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const percent = Math.round((summary.done / Math.max(1, summary.total)) * 100);
  const segments = useMemo(() => todoRingSegments(todos), [todos]);
  return (
    <div className="absolute right-0 bottom-full left-0 z-30 mb-[8px] flex max-h-[min(380px,60vh)] flex-col overflow-hidden rounded-[12px] border border-border/60 bg-popover shadow-float">
      <div className="flex min-h-[calc(42rem/14)] shrink-0 flex-wrap items-center gap-[8px] border-b border-border/40 px-[14px] py-[8px] text-[calc(12rem/14)]">
        <SegmentedRing segments={segments} pulseActive={summary.active} />
        <span className="font-medium text-foreground">{t('Current progress')}</span>
        <span className="text-muted-foreground tabular-nums">
          {summary.done}/{summary.total} ({percent}%)
        </span>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="scroll-stable min-h-0 flex-1 overflow-auto px-3.5 py-2.5">
        <div
          className="mb-[10px] h-[4px] overflow-hidden rounded-full bg-control/70"
          role="progressbar"
          aria-label={t('Current progress')}
          aria-valuenow={summary.done}
          aria-valuemax={summary.total}
        >
          <div
            className={cn(
              'h-full rounded-full transition-[width] duration-300 ease-out',
              summary.completed ? 'bg-success' : 'bg-primary'
            )}
            style={{ width: `${(summary.done / Math.max(1, summary.total)) * 100}%` }}
          />
        </div>
        <TodoList todos={todos} />
      </div>
    </div>
  );
}

function DockButton({
  kind,
  label,
  summary,
  segments,
  open,
  onClick,
}: {
  kind: DockKind;
  label: string;
  summary: DockSummary;
  segments: readonly RingTone[];
  open: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  const titleParts: string[] = [];
  if (summary.running > 0) titleParts.push(t('{{count}} running', { count: summary.running }));
  if (summary.failed > 0) titleParts.push(t('{{count}} failed', { count: summary.failed }));
  return (
    <button
      type="button"
      data-task-dock-button={kind}
      aria-expanded={open}
      onClick={onClick}
      title={titleParts.length > 0 ? titleParts.join(' · ') : undefined}
      className={cn(
        'inline-flex h-[calc(30rem/14)] items-center gap-[8px] rounded-full bg-control/55 px-[12px] text-[calc(12.5rem/14)] text-foreground/90 transition-colors hover:bg-control/85',
        open && 'bg-control text-foreground'
      )}
    >
      <SegmentedRing segments={segments} pulseActive={summary.running > 0} />
      <span className="font-medium">{label}</span>
      {summary.running > 0 ? (
        <span className="text-muted-foreground/85 tabular-nums">· {summary.running}</span>
      ) : (
        summary.total > 0 && (
          <span className="text-muted-foreground/80 tabular-nums">{summary.total}</span>
        )
      )}
      {summary.failed > 0 && (
        <span
          data-task-dock-failed=""
          className="text-[calc(11.5rem/14)] font-medium text-destructive tabular-nums"
        >
          · {summary.failed}
        </span>
      )}
    </button>
  );
}

export function DockPanel({
  icon: Icon,
  title,
  summary,
  counts,
  onClose,
  children,
}: {
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  title: string;
  summary: DockSummary;
  counts?: Partial<Record<DockFilter, number>>;
  onClose: () => void;
  children: (filter: DockFilter) => ReactNode;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<DockFilter>(() => defaultDockFilter(summary.running));
  const filterLabel: Record<DockFilter, string> = {
    recent: t('Recent'),
    running: t('In progress'),
    done: t('Completed'),
    all: t('All'),
  };
  return (
    <div
      data-task-dock-panel=""
      className="absolute right-0 bottom-full left-0 z-30 mb-[8px] flex max-h-[min(380px,55vh)] flex-col overflow-hidden rounded-[12px] border border-border/60 bg-popover shadow-float"
    >
      <div className="flex min-h-[calc(42rem/14)] shrink-0 flex-wrap items-center gap-[8px] border-b border-border/40 px-[14px] py-[8px] text-[calc(12rem/14)]">
        <Icon className="size-[calc(14rem/14)] text-muted-foreground" aria-hidden />
        <span className="font-medium text-foreground">{title}</span>
        <span className="text-muted-foreground tabular-nums">
          {t('{{count}} running', { count: summary.running })}
        </span>
        <div
          className="ml-auto flex h-[calc(26rem/14)] items-center gap-[2px] rounded-full bg-control/55 p-[2px]"
          role="tablist"
        >
          {DOCK_FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              data-task-dock-filter={value}
              onClick={() => setFilter(value)}
              className={cn(
                'inline-flex h-full items-center gap-1 rounded-full px-[9px] text-[calc(11rem/14)] text-muted-foreground transition-colors hover:text-foreground',
                filter === value && 'bg-popover font-medium text-foreground shadow-2xs'
              )}
            >
              <span>{filterLabel[value]}</span>
              {counts?.[value] !== undefined && (
                <span className="text-[calc(10rem/14)] font-normal tabular-nums opacity-70">
                  {counts[value]}
                </span>
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="scroll-stable min-h-0 flex-1 overflow-auto p-[10px]">{children(filter)}</div>
    </div>
  );
}

function EmptyDock({ filter }: { filter?: DockFilter }) {
  const { t } = useI18n();
  const message =
    filter === 'running'
      ? t('Nothing running.')
      : filter === 'done'
        ? t('No completed items.')
        : t('No items yet.');
  return (
    <p className="px-2 py-8 text-center text-[calc(11rem/14)] text-muted-foreground">{message}</p>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={copied ? t('Copied') : label}
      title={copied ? t('Copied') : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
      }}
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

export function BashList({
  sessionId,
  tasks,
  readOnly,
  cwd,
  filter,
}: {
  sessionId: string;
  tasks: BackgroundTaskInfo[];
  readOnly?: boolean;
  cwd?: string;
  filter?: DockFilter;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<string | null>(() =>
    tasks.length === 1 ? tasks[0].taskId : null
  );
  const prevStateRef = useRef<{ filter?: DockFilter; singleId: string | null }>({
    filter,
    singleId: tasks.length === 1 ? tasks[0].taskId : null,
  });
  useEffect(() => {
    const singleId = tasks.length === 1 ? tasks[0].taskId : null;
    const prev = prevStateRef.current;
    if (singleId && (prev.filter !== filter || prev.singleId !== singleId)) {
      setExpanded(singleId);
    }
    prevStateRef.current = { filter, singleId };
  }, [filter, tasks]);
  if (tasks.length === 0) return <EmptyDock filter={filter} />;
  return (
    <div className="flex flex-col gap-[6px]">
      {tasks.map((task) => {
        const formatted = formatCommandForDisplay(task.command, cwd);
        return (
          <div
            key={task.taskId}
            className="rounded-[10px] bg-muted/40 px-[13px] py-[9px] transition-colors hover:bg-muted/60"
          >
            <div className="flex min-h-[calc(24rem/14)] min-w-0 items-center gap-[6px] text-[calc(12rem/14)]">
              <StepNode
                icon={TerminalSquare}
                state={
                  task.status === 'running' ? 'running' : task.status === 'failed' ? 'error' : 'ok'
                }
              />
              <button
                type="button"
                aria-expanded={expanded === task.taskId}
                onClick={() => setExpanded(expanded === task.taskId ? null : task.taskId)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[calc(11rem/14)] text-muted-foreground"
                  title={task.command}
                >
                  $ {formatted.display}
                </span>
                <TaskMeta task={task} />
                <ChevronRight
                  className={cn(
                    'h-3 w-3 shrink-0 text-muted-foreground transition-transform',
                    expanded === task.taskId && 'rotate-90'
                  )}
                />
              </button>
              <CopyButton text={task.command} label={t('Copy command')} />
              {task.status === 'running' && !readOnly && (
                <button
                  type="button"
                  onClick={() => void window.electronAPI.agent.stopTask(sessionId, task.taskId)}
                  title={t('Stop task')}
                  className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                >
                  <Square className="h-3 w-3" />
                </button>
              )}
            </div>
            {expanded === task.taskId && (
              <TailView
                tail={task.tail}
                command={task.command}
                strippedCwd={formatted.strippedCwd}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function AgentCards({
  sessionId,
  entries,
  order,
  readOnly,
  filter,
  onClose,
}: {
  sessionId: string;
  entries: SubagentDirectoryEntry[];
  /** 全部子代理按派发先后的 agentId，决定卡片序号，不随筛选变化 */
  order: string[];
  readOnly?: boolean;
  filter?: DockFilter;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const virtualModels = useSettingsStore((state) => state.virtualModels);
  const messages = useSessionsStore((state) => state.conversations[sessionId]?.messages);
  const briefs = useMemo(() => spawnBriefs(messages ?? []), [messages]);
  const sendBriefs = useMemo(() => latestSendBriefs(messages ?? []), [messages]);
  const anyRunning = entries.some(isDockAgentRunning);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);
  if (entries.length === 0) return <EmptyDock filter={filter} />;
  const statusLabel = (entry: SubagentDirectoryEntry) =>
    isDockAgentRunning(entry)
      ? t('Running')
      : entry.status === 'failed'
        ? t('Failed')
        : entry.mode === 'coworker' && !entry.closed
          ? t('Collaborator standing by')
          : entry.status === 'cancelled'
            ? t('Cancelled')
            : t('Completed');
  return (
    <div className="grid grid-cols-1 gap-[6px] @min-[36rem]:grid-cols-2">
      {entries.map((entry) => {
        const running = isDockAgentRunning(entry);
        const index = order.indexOf(entry.agentId);
        const title = agentCardTitle(entry.title);
        const rawBrief = briefs.get(entry.agentId) ?? sendBriefs.get(entry.agentId);
        const fallbackBrief =
          entry.mode === 'task' ? t('One-off task') : t('Persistent collaborator');
        let summaryText = rawBrief ? shortenPaths(rawBrief) : fallbackBrief;
        let summaryTitle = rawBrief;
        let isErrorSummary = false;
        if (running && entry.activity) {
          if (entry.activity.phase === 'writing' && entry.previewText) {
            summaryText = shortenPaths(entry.previewText);
            summaryTitle = entry.previewText;
          } else {
            summaryText = formatAgentActivity(entry.activity, {
              thinking: t('Thinking…'),
              writing: t('Writing reply…'),
            });
            summaryTitle =
              entry.activity.phase === 'tool' && entry.activity.detail
                ? `${entry.activity.tool}: ${entry.activity.detail}`
                : summaryText;
          }
        } else if (entry.status === 'failed' && entry.error) {
          summaryText = shortenPaths(entry.error);
          summaryTitle = entry.error;
          isErrorSummary = true;
        }
        const duration = agentDurationMs({ ...entry, running }, now);
        const isStandby =
          !running && entry.status !== 'failed' && entry.mode === 'coworker' && !entry.closed;
        const isAborted = entry.status === 'cancelled' || entry.status === 'interrupted';
        return (
          <div
            key={entry.childConversationId}
            className={cn(
              'group/card relative flex min-w-0 flex-col rounded-[10px] bg-muted/40 transition-colors hover:bg-muted/70',
              entry.status === 'failed' &&
                'bg-destructive/[0.07] ring-1 ring-inset ring-destructive/25 hover:bg-destructive/[0.11]'
            )}
          >
            <button
              type="button"
              data-subagent-open={entry.agentId}
              title={t('View process')}
              onClick={() => {
                const target = resolveSubagentTarget(
                  useSessionsStore.getState().conversations,
                  sessionId,
                  entry.agentId
                );
                if (target) {
                  addSidePanelSubagent(target);
                  onClose();
                }
              }}
              className="flex min-w-0 flex-1 flex-col gap-[6px] px-[13px] py-[11px] text-left text-[calc(12rem/14)]"
            >
              <span className="flex min-w-0 items-baseline gap-1.5 pr-12">
                {index >= 0 && (
                  <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                )}
                <span
                  className="truncate text-[calc(13rem/14)] font-medium text-foreground"
                  title={entry.title}
                >
                  {title}
                </span>
              </span>
              <span
                data-subagent-brief=""
                className={cn(
                  'line-clamp-2 min-h-[2lh]',
                  isErrorSummary ? 'text-destructive/90' : 'text-muted-foreground'
                )}
                title={summaryTitle}
              >
                {summaryText}
              </span>
              {entry.modelId && (
                <span className="flex min-w-0 items-center gap-1 text-[calc(11rem/14)] text-muted-foreground/75">
                  <Bot className="h-3 w-3 shrink-0" aria-hidden />
                  <span className="truncate">{modelDisplayName(virtualModels, entry.modelId)}</span>
                </span>
              )}
              <span
                className={cn(
                  'flex items-center gap-1',
                  entry.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'
                )}
              >
                {running ? (
                  <LoaderCircle className="h-3 w-3 animate-spin text-primary" aria-hidden />
                ) : entry.status === 'failed' ? (
                  <CircleAlert className="h-3 w-3 text-destructive" aria-hidden />
                ) : isStandby ? (
                  <CircleDot className="h-3 w-3 text-info" aria-hidden />
                ) : isAborted ? (
                  <Ban className="h-3 w-3 text-muted-foreground" aria-hidden />
                ) : (
                  <Check className="h-3 w-3 text-success" aria-hidden />
                )}
                {statusLabel(entry)}
                {duration !== undefined && (
                  <span className="ml-auto flex items-center gap-1 text-muted-foreground tabular-nums">
                    <Clock className="h-3 w-3" aria-hidden />
                    {formatDuration(duration)}
                  </span>
                )}
              </span>
            </button>
            <div className="absolute top-[8px] right-[8px] flex items-center gap-0.5">
              {running && !readOnly && (
                <button
                  type="button"
                  aria-label={t('Stop subagent')}
                  title={t('Stop subagent')}
                  onClick={() => void window.electronAPI.agent.abort(entry.childConversationId)}
                  className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                >
                  <Square className="h-3 w-3" />
                </button>
              )}
              {entry.canOpenConversation && (
                <button
                  type="button"
                  aria-label={t('Open conversation')}
                  title={t('Open conversation')}
                  onClick={() => {
                    const state = useSessionsStore.getState();
                    if (
                      !selectSubagentDirectory(state.conversations, sessionId).find(
                        (item) => item.childConversationId === entry.childConversationId
                      )?.canOpenConversation
                    )
                      return;
                    state.selectConversation(sessionId);
                    state.selectTab(sessionId, entry.childConversationId);
                    onClose();
                  }}
                  className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <MessageSquare className="h-3 w-3" />
                </button>
              )}
              <span
                aria-hidden="true"
                className="pointer-events-none flex size-5 items-center justify-center text-muted-foreground/0 transition-colors group-hover/card:text-muted-foreground/70"
              >
                <ArrowUpRight className="h-3 w-3" />
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 远程节点没有本机 child 会话：沿用推送行，点开内嵌查看活动与报告 */
function LegacyAgentList({
  sessionId,
  agents,
  readOnly,
  filter,
}: {
  sessionId: string;
  agents: SubagentInfo[];
  readOnly?: boolean;
  filter?: DockFilter;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<string | null>(null);
  if (agents.length === 0) return <EmptyDock filter={filter} />;
  return (
    <div className="flex flex-col gap-0.5">
      {agents.map((agent) => (
        <div key={agent.id}>
          <div className="flex min-h-[calc(30rem/14)] min-w-0 items-center gap-2 rounded-md px-1.5 text-[calc(13rem/14)] hover:bg-muted/50">
            <StepNode
              icon={Bot}
              state={
                agent.status === 'running' ? 'running' : agent.status === 'failed' ? 'error' : 'ok'
              }
            />
            <button
              type="button"
              aria-expanded={expanded === agent.id}
              onClick={() => setExpanded(expanded === agent.id ? null : agent.id)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              {agent.agentType && <span className="shrink-0 font-medium">{agent.agentType}</span>}
              <span className="min-w-0 flex-1 truncate text-[calc(11rem/14)] text-muted-foreground">
                {agent.description}
              </span>
              <AgentMeta agent={agent} />
            </button>
            {agent.status === 'running' && !readOnly && (
              <button
                type="button"
                onClick={() => void window.electronAPI.agent.stopSubagent(sessionId, agent.id)}
                title={t('Stop subagent')}
                className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
              >
                <Square className="h-3 w-3" />
              </button>
            )}
          </div>
          {expanded === agent.id && <AgentDetails agent={agent} />}
        </div>
      ))}
    </div>
  );
}

function AgentDetails({ agent }: { agent: SubagentInfo }) {
  const { t } = useI18n();
  const activities = agent.activities ?? [];
  const ref = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 流式活动或终态报告变化时贴底
  useEffect(() => {
    const el = ref.current;
    if (el && followingRef.current) el.scrollTop = el.scrollHeight;
  }, [activities, agent.resultText]);
  return (
    <div
      ref={ref}
      className="scroll-stable max-h-96 space-y-2 overflow-auto px-3 py-2 text-sm"
      onScroll={(event) => {
        followingRef.current = shouldFollowTaskBarOutput(event.currentTarget);
      }}
    >
      {activities.map((activity) => (
        <AgentActivityView key={activity.id} activity={activity} />
      ))}
      {activities.length === 0 && !agent.resultText && (
        <pre className="font-mono text-[calc(11rem/14)] whitespace-pre-wrap text-muted-foreground">
          {(agent.activityLog ?? []).join('\n') || t('(no output yet)')}
        </pre>
      )}
      {agent.detailsPruned && (
        <div className="rounded-md border border-dashed px-2.5 py-2 text-[calc(11rem/14)] text-muted-foreground">
          {t('Earlier activity details were cleared; the final report is still available.')}
        </div>
      )}
      {agent.resultText && agent.status !== 'running' && (
        <section
          className={cn(
            'rounded-lg border px-3 py-2',
            agent.status === 'failed'
              ? 'border-destructive/30 bg-destructive/5'
              : 'border-blue-500/30 bg-blue-500/5'
          )}
        >
          <div className="mb-1.5 font-medium text-[calc(11rem/14)] text-foreground">
            {t('Final report')}
          </div>
          <Markdown text={agent.resultText} />
        </section>
      )}
    </div>
  );
}

export function AgentActivityView({ activity }: { activity: SubagentActivity }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  if (activity.type === 'assistant') {
    return (
      <section className="rounded-md bg-muted/30 px-2.5 py-2">
        <div className="mb-1 text-[calc(11rem/14)] font-medium tracking-wide text-muted-foreground uppercase">
          {t('Assistant')}
        </div>
        <FoldedContent text={activity.text} markdown />
      </section>
    );
  }
  const summary = summarizeSubagentToolArgs(activity.toolName, activity.argumentsText);
  const toolName = unwrapMcpProxyCall(activity.toolName, activity.argumentsText).name;
  const mcp = parseMcpToolName(toolName);
  const contentId = `subagent-tool-${activity.id.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  return (
    <section className="border-b border-border/40 last:border-b-0">
      <button
        type="button"
        aria-controls={contentId}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-[calc(11rem/14)] transition-colors hover:bg-muted/50"
      >
        <SubagentToolIcon toolName={toolName} />
        <span className="shrink-0 font-medium text-foreground/80">{mcp?.tool ?? toolName}</span>
        {summary && (
          <span
            className="min-w-0 flex-1 truncate font-mono text-[calc(11rem/14)] text-muted-foreground"
            title={summary}
          >
            {summary}
          </span>
        )}
        {!summary && <span className="min-w-0 flex-1" />}
        <SubagentToolStatus status={activity.status} label={t(activity.status)} />
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'h-3 w-3 shrink-0 text-muted-foreground transition-transform',
            expanded && 'rotate-90'
          )}
        />
      </button>
      {expanded && (
        <div id={contentId} className="ml-5 border-border/50 border-l pb-2 pl-2.5">
          {mcp && (
            <div className="mb-1 truncate font-mono text-[calc(11rem/14)] text-muted-foreground/70">
              {mcp.server}.{mcp.tool}
            </div>
          )}
          <div className="text-[calc(11rem/14)] text-muted-foreground/70">{t('Arguments')}</div>
          <pre className="scroll-stable max-h-28 overflow-auto font-mono text-[calc(11rem/14)] leading-relaxed whitespace-pre-wrap text-muted-foreground/80">
            {stripAnsi(activity.argumentsText)}
          </pre>
          {activity.outputText && (
            <div className="mt-1.5 border-border/40 border-t pt-1.5">
              <div className="mb-0.5 text-[calc(11rem/14)] text-muted-foreground">
                {t('Result')}
              </div>
              <pre className="overflow-auto font-mono text-[calc(11rem/14)] leading-relaxed whitespace-pre-wrap text-foreground/80">
                {stripAnsi(activity.outputText)}
              </pre>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function SubagentToolIcon({ toolName }: { toolName: string }) {
  const name = toolName.toLowerCase();
  const className = 'h-3.5 w-3.5 shrink-0 text-muted-foreground';
  if (name.includes('search') || name.includes('grep') || name === 'find') {
    return <Search aria-hidden="true" className={className} />;
  }
  if (
    name === 'read' ||
    name === 'write' ||
    name === 'edit' ||
    name === 'apply_patch' ||
    name.endsWith('_read')
  ) {
    return <FileText aria-hidden="true" className={className} />;
  }
  if (
    name === 'bash' ||
    name === 'exec' ||
    name === 'codemode' ||
    name.includes('shell') ||
    name.includes('terminal')
  ) {
    return <Terminal aria-hidden="true" className={className} />;
  }
  return <Wrench aria-hidden="true" className={className} />;
}

function SubagentToolStatus({
  status,
  label,
}: {
  status: Extract<SubagentActivity, { type: 'tool' }>['status'];
  label: string;
}) {
  const className = 'h-3.5 w-3.5';
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className={cn('shrink-0', status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}
    >
      {status === 'running' ? (
        <LoaderCircle aria-hidden="true" className={cn(className, 'animate-spin')} />
      ) : status === 'done' ? (
        <Check aria-hidden="true" className={className} />
      ) : status === 'failed' ? (
        <CircleAlert aria-hidden="true" className={className} />
      ) : (
        <Ban aria-hidden="true" className={className} />
      )}
    </span>
  );
}

function FoldedContent({
  text,
  label,
  markdown = false,
}: {
  text: string;
  label?: string;
  markdown?: boolean;
}) {
  const { t } = useI18n();
  const long = text.length > 800 || text.split('\n').length > 16;
  const body = markdown ? (
    <Markdown text={text} />
  ) : (
    <pre className="overflow-x-auto font-mono text-[calc(11rem/14)] leading-relaxed whitespace-pre-wrap text-muted-foreground">
      {stripAnsi(text)}
    </pre>
  );
  if (!long) {
    return (
      <div>
        {label && <div className="mb-0.5 text-[calc(11rem/14)] text-muted-foreground">{label}</div>}
        {body}
      </div>
    );
  }
  return (
    <details className="group/details">
      <summary className="cursor-pointer text-[calc(11rem/14)] text-muted-foreground hover:text-foreground">
        {label ? `${label} · ` : ''}
        {t('{{count}} chars', { count: text.length })}
      </summary>
      <div className="mt-1.5">{body}</div>
    </details>
  );
}

function AgentMeta({ agent }: { agent: SubagentInfo }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (agent.status !== 'running') return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [agent.status]);
  return (
    <span className="shrink-0 font-mono text-[calc(11rem/14)] text-muted-foreground/70 tabular-nums">
      {agent.steps > 0 ? `${agent.steps} steps · ` : ''}
      {agent.outputTokens ? `${agent.outputTokens} tok · ` : ''}
      {agent.status === 'running' ? formatDuration(Date.now() - agent.startedAt) : agent.status}
    </span>
  );
}

function TaskMeta({ task }: { task: BackgroundTaskInfo }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (task.status !== 'running') return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [task.status]);
  if (task.status === 'running') {
    return (
      <span className="shrink-0 font-mono text-[calc(11rem/14)] text-primary tabular-nums">
        {formatDuration(Date.now() - task.startedAt)}
      </span>
    );
  }
  if (task.exitCode !== undefined) {
    return (
      <span
        className={cn(
          'shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[calc(11rem/14)] tabular-nums',
          task.exitCode === 0 ? 'bg-success/15 text-success' : 'bg-destructive/12 text-destructive'
        )}
      >
        exit {task.exitCode}
      </span>
    );
  }
  return (
    <span
      className={cn(
        'shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[calc(11rem/14)]',
        task.status === 'failed'
          ? 'bg-destructive/12 text-destructive'
          : 'bg-muted text-muted-foreground'
      )}
    >
      {task.status}
    </span>
  );
}

/** 输出尾部：等宽流式，未上滑时新内容自动贴底 */
function TailView({
  tail,
  command,
  strippedCwd,
}: {
  tail: string;
  command: string;
  strippedCwd: boolean;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLPreElement>(null);
  const followingRef = useRef(true);
  const cleanTail = stripAnsi(tail);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tail 变化且未手动上滑时贴底
  useEffect(() => {
    const el = ref.current;
    if (el && followingRef.current) el.scrollTop = el.scrollHeight;
  }, [tail]);
  return (
    <div className="mt-2 rounded-[8px] border border-border/40 bg-background/70 p-2">
      {(strippedCwd || cleanTail) && (
        <div className="mb-1 flex items-center gap-2 px-1">
          {strippedCwd ? (
            <span
              className="min-w-0 flex-1 truncate font-mono text-[calc(10rem/14)] text-muted-foreground/75"
              title={command}
            >
              {command}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          {cleanTail && <CopyButton text={cleanTail} label={t('Copy output')} />}
        </div>
      )}
      <pre
        ref={ref}
        onScroll={(event) => {
          followingRef.current = shouldFollowTaskBarOutput(event.currentTarget);
        }}
        className="scroll-stable max-h-56 overflow-auto px-2.5 py-1.5 font-mono text-[calc(11rem/14)] leading-relaxed whitespace-pre-wrap text-muted-foreground"
      >
        {cleanTail || t('(no output yet)')}
      </pre>
    </div>
  );
}
