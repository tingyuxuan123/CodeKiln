import { isModelStrength } from '@shared/collaboration';
import type { CoworkerTabTone } from '@shared/conversationDotTone';
import type {
  AgentRunActivity,
  BackgroundTaskInfo,
  ProjectedMessage,
  SubagentInfo,
  TodoItem,
} from '@shared/types/agent';
import { modelDisplayName, type VirtualModelEntry } from '@shared/virtualModels';
import type { SubagentDirectoryEntry } from '@/lib/subagentTargets';
import { splitTrailingJson } from '@/stores/sessions/timeline';

/** 弹层筛选：最近（最新若干条）/ 进行中 / 已完成 / 全部 */
export type DockFilter = 'recent' | 'running' | 'done' | 'all';
export const DOCK_FILTERS: readonly DockFilter[] = ['recent', 'running', 'done', 'all'];
/** 「最近」显示的条数 */
const RECENT_LIMIT = 6;

export interface DockSummary {
  total: number;
  running: number;
  failed: number;
}

export const defaultDockFilter = (running: number): DockFilter =>
  running > 0 ? 'running' : 'recent';

/** 分段进度环的语义色阶 */
export type RingTone = 'done' | 'active' | 'attention' | 'error' | 'standby' | 'pending';

const RING_TONE_ORDER: Record<RingTone, number> = {
  done: 0,
  standby: 1,
  active: 2,
  attention: 2,
  error: 3,
  pending: 4,
};

const BRANCH_TONE: Record<CoworkerTabTone | 'completed' | 'stopped', RingTone> = {
  running: 'active',
  attention: 'attention',
  waiting: 'attention',
  failed: 'error',
  completed: 'done',
  stopped: 'pending',
  idle: 'pending',
};

/** Unlike the task dock, the angle of each segment belongs to a specific dispatch. */
export function delegationState(
  states: readonly (keyof typeof BRANCH_TONE)[],
  context: { live: boolean; turnRunning: boolean; hasFollowingText: boolean }
) {
  const segments = states.map((state) => BRANCH_TONE[state]);
  const complete = segments.length > 0 && segments.every((tone) => tone === 'done');
  const hasActiveBranch = segments.some((tone) => tone === 'active' || tone === 'attention');
  const synthesizing = complete && context.live && context.turnRunning && !context.hasFollowingText;
  const animate = hasActiveBranch || synthesizing;
  const phase = !complete ? 'branches' : synthesizing ? 'synthesizing' : 'settled';
  return { segments, phase, animate } as const;
}

/** Prefer configured display name; otherwise strip routing prefixes like `m/auto/`. */
export function shortDelegationModel(
  virtualModels: readonly VirtualModelEntry[] | undefined,
  modelId: string
): string {
  const resolved = modelDisplayName(virtualModels, modelId);
  if (resolved !== modelId) return resolved;
  const slash = modelId.lastIndexOf('/');
  return slash >= 0 && slash < modelId.length - 1 ? modelId.slice(slash + 1) : modelId;
}

function sortRingSegments(segments: RingTone[]): RingTone[] {
  return segments.sort((a, b) => RING_TONE_ORDER[a] - RING_TONE_ORDER[b]);
}

/** 输入框上方「当前进度」按钮：最新清单的 已完成/总数、当前进行中项与完成态 */
export interface TodoDockSummary {
  done: number;
  total: number;
  /** 有进行中的项 */
  active: boolean;
  /** 全部条目已完成 */
  completed: boolean;
  /** 第一条进行中的任务文本 */
  currentTask?: string;
  /** 胶囊主显示任务文本：优先进行中 -> 全部完成取最后一条 -> 下一条待办 */
  displayTask?: string;
}

export function todoDockSummary(
  list: { id: string; todos: readonly TodoItem[] } | null | undefined
): TodoDockSummary | null {
  if (!list || list.todos.length === 0) return null;
  const done = list.todos.filter((todo) => todo.status === 'completed').length;
  const total = list.todos.length;
  const completed = done === total;
  const current = list.todos.find((todo) => todo.status === 'in_progress')?.content.trim();
  const displayTask =
    current ||
    (completed
      ? [...list.todos]
          .reverse()
          .find((todo) => todo.status === 'completed')
          ?.content.trim()
      : list.todos.find((todo) => todo.status === 'pending')?.content.trim()) ||
    undefined;
  return {
    done,
    total,
    active: list.todos.some((todo) => todo.status === 'in_progress'),
    completed,
    ...(current ? { currentTask: current } : {}),
    ...(displayTask ? { displayTask } : {}),
  };
}

export function todoRingSegments(todos: readonly TodoItem[]): RingTone[] {
  return sortRingSegments(
    todos.map((todo) =>
      todo.status === 'completed' ? 'done' : todo.status === 'in_progress' ? 'active' : 'pending'
    )
  );
}

export function agentRingSegments(entries: readonly SubagentDirectoryEntry[]): RingTone[] {
  return sortRingSegments(
    entries.map((entry) => {
      if (isDockAgentRunning(entry)) return 'active';
      if (entry.status === 'failed') return 'error';
      if (entry.mode === 'coworker' && !entry.closed) return 'standby';
      return 'done';
    })
  );
}

export function legacyAgentRingSegments(agents: readonly SubagentInfo[]): RingTone[] {
  return sortRingSegments(
    agents.map((agent) =>
      agent.status === 'running' ? 'active' : agent.status === 'failed' ? 'error' : 'done'
    )
  );
}

export function bashRingSegments(tasks: readonly BackgroundTaskInfo[]): RingTone[] {
  return sortRingSegments(
    tasks.map((task) =>
      task.status === 'running' ? 'active' : task.status === 'failed' ? 'error' : 'done'
    )
  );
}

/** 活跃 Run：与侧边栏 Agents 目录同口径，待命协作者与已结束实例不算运行 */
export const isDockAgentRunning = (
  entry: Pick<SubagentDirectoryEntry, 'closed' | 'ended' | 'status'>
): boolean => !entry.closed && !entry.ended && entry.status !== 'waiting';

export function bashDockSummary(tasks: readonly BackgroundTaskInfo[]): DockSummary | null {
  if (tasks.length === 0) return null;
  return {
    total: tasks.length,
    running: tasks.filter((task) => task.status === 'running').length,
    failed: tasks.filter((task) => task.status === 'failed').length,
  };
}

/** 会话派过子代理就保留入口；全部结束后按钮仍在，只是运行数为 0 */
export function agentDockSummary(entries: readonly SubagentDirectoryEntry[]): DockSummary | null {
  if (entries.length === 0) return null;
  return {
    total: entries.length,
    running: entries.filter(isDockAgentRunning).length,
    failed: entries.filter((entry) => entry.status === 'failed').length,
  };
}

const applyFilter = <T>(
  items: T[],
  filter: DockFilter,
  running: (item: T) => boolean,
  done: (item: T) => boolean
): T[] =>
  filter === 'running'
    ? items.filter(running)
    : filter === 'done'
      ? items.filter(done)
      : filter === 'recent'
        ? items.slice(0, RECENT_LIMIT)
        : items;

export function filterDockTasks(
  tasks: readonly BackgroundTaskInfo[],
  filter: DockFilter
): BackgroundTaskInfo[] {
  return applyFilter(
    [...tasks].sort((a, b) => b.startedAt - a.startedAt),
    filter,
    (task) => task.status === 'running',
    (task) => task.status !== 'running'
  );
}

export function filterDockAgents(
  entries: readonly SubagentDirectoryEntry[],
  filter: DockFilter
): SubagentDirectoryEntry[] {
  return applyFilter(
    [...entries].sort((a, b) => b.createdAt - a.createdAt),
    filter,
    isDockAgentRunning,
    (entry) => entry.closed || entry.ended
  );
}

function buildFilterCounts<T>(
  items: readonly T[],
  running: (item: T) => boolean,
  done: (item: T) => boolean
): Record<DockFilter, number> {
  const total = items.length;
  let runningCount = 0;
  let doneCount = 0;
  for (const item of items) {
    if (running(item)) runningCount += 1;
    if (done(item)) doneCount += 1;
  }
  return {
    recent: Math.min(total, RECENT_LIMIT),
    running: runningCount,
    done: doneCount,
    all: total,
  };
}

export function dockTaskFilterCounts(
  tasks: readonly BackgroundTaskInfo[]
): Record<DockFilter, number> {
  return buildFilterCounts(
    tasks,
    (task) => task.status === 'running',
    (task) => task.status !== 'running'
  );
}

export function dockAgentFilterCounts(
  entries: readonly SubagentDirectoryEntry[]
): Record<DockFilter, number> {
  return buildFilterCounts(entries, isDockAgentRunning, (entry) => entry.closed || entry.ended);
}

/** Main 生成的实例名是 `标题-<instanceId 前 8 位>`；卡片只显示标题 */
export function agentCardTitle(instanceName: string): string {
  return instanceName.replace(/-[0-9a-f]{8}$/i, '') || instanceName;
}

/**
 * 卡片耗时，全部用 Main 时钟：已结束 = Run 结束 − Run 开始；运行中优先 Main 推送的 elapsedMs，
 * 缺失时用本地创建时刻兜底。子会话 createdAt 是渲染层收到事件的时刻，不能和 Main 的结束时间相减。
 */
export function agentDurationMs(
  entry: {
    createdAt: number;
    startedAt?: number;
    finishedAt?: number;
    elapsedMs?: number;
    running?: boolean;
  },
  now: number
): number | undefined {
  if (entry.running) {
    if (entry.elapsedMs !== undefined) return entry.elapsedMs;
    return entry.createdAt && now >= entry.createdAt ? now - entry.createdAt : undefined;
  }
  return settledAgentDurationMs(entry.startedAt, entry.finishedAt);
}

export function settledAgentDurationMs(
  startedAt?: number,
  finishedAt?: number
): number | undefined {
  return startedAt !== undefined && finishedAt !== undefined && finishedAt >= startedAt
    ? finishedAt - startedAt
    : undefined;
}

/** Only worker-issued spawn receipts carry selection. Never infer a reason from a prompt or today's preferences. */
export function dispatchSelection(messages: readonly ProjectedMessage[], agentId: string) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (
      message.role !== 'toolResult' ||
      message.toolName !== 'subagent' ||
      !message.toolCallId ||
      message.isError
    )
      continue;
    const text = message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    if (!text.includes('"selection"')) continue;
    const receipt = splitTrailingJson(text)?.value;
    if (receipt?.agentId !== agentId || typeof receipt.runId !== 'string' || !receipt.runId)
      continue;
    const selection = receipt.selection;
    if (
      !selection ||
      typeof selection !== 'object' ||
      !('model' in selection) ||
      typeof selection.model !== 'string' ||
      !selection.model.trim()
    )
      continue;
    const reason =
      'reason' in selection && typeof selection.reason === 'string'
        ? selection.reason.trim().slice(0, 160)
        : undefined;
    const strength =
      'strength' in selection && isModelStrength(selection.strength)
        ? selection.strength
        : undefined;
    return { model: selection.model.trim().slice(0, 240), reason, strength };
  }
  return undefined;
}

/**
 * 父会话里 subagent spawn 调用的 prompt，按回执 agentId 索引，作为卡片的任务摘要。
 * 只认本会话真实发生且拿到回执的 spawn；正文被回收时返回空表，卡片不显示摘要。
 */
export function spawnBriefs(messages: readonly ProjectedMessage[]): Map<string, string> {
  const prompts = new Map<string, string>();
  const briefs = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const part of message.content) {
        if (part.type !== 'toolCall' || part.name !== 'subagent') continue;
        const args = part.arguments as Record<string, unknown> | undefined;
        if (args?.operation !== 'spawn' || typeof args.prompt !== 'string') continue;
        const prompt = args.prompt.replace(/\s+/g, ' ').trim();
        if (prompt) prompts.set(part.id, prompt);
      }
      continue;
    }
    if (message.role !== 'toolResult' || message.toolName !== 'subagent' || !message.toolCallId)
      continue;
    const prompt = prompts.get(message.toolCallId);
    if (!prompt) continue;
    const text = message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    const agentId = splitTrailingJson(text)?.value.agentId;
    if (typeof agentId === 'string' && agentId) briefs.set(agentId, prompt);
  }
  return briefs;
}

/**
 * 提取每个 coworker 最近一次 `subagent send` 的消息内容，作为没有 spawn 回执时的任务摘要兜底。
 */
export function latestSendBriefs(messages: readonly ProjectedMessage[]): Map<string, string> {
  const briefs = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.content) {
      if (part.type !== 'toolCall' || part.name !== 'subagent') continue;
      const args = part.arguments as Record<string, unknown> | undefined;
      if (
        args?.operation !== 'send' ||
        typeof args.agentId !== 'string' ||
        !args.agentId ||
        typeof args.message !== 'string'
      ) {
        continue;
      }
      const text = args.message.replace(/\s+/g, ' ').trim();
      if (text) briefs.set(args.agentId, text);
    }
  }
  return briefs;
}

/** 将文本中 3 段及以上的绝对路径折叠为 `…/<parent>/<basename>`，避免挤占两行摘要 */
export function shortenPaths(text: string): string {
  return text.replace(
    /(^|[\s"'([:：])((?:\/[^\s"'`<>()[\],;：:/]+){3,}\/?)/g,
    (full, prefix: string, rawPath: string) => {
      const segments = rawPath.split('/').filter(Boolean);
      if (segments.length < 3) return full;
      return `${prefix}…/${segments.slice(-2).join('/')}`;
    }
  );
}

export function formatAgentActivity(
  activity: AgentRunActivity,
  labels: { thinking: string; writing: string }
): string {
  if (activity.phase === 'tool') {
    return activity.detail ? `${activity.tool}: ${shortenPaths(activity.detail)}` : activity.tool;
  }
  return activity.phase === 'thinking' ? labels.thinking : labels.writing;
}

function normalizePosixDir(dir: string): string {
  const trimmed = dir.trim().replace(/\/+$/, '');
  return trimmed || '/';
}

/** 若命令以 `cd <当前会话 cwd> && ` 开头，则折叠该前缀突出真实命令 */
export function formatCommandForDisplay(
  command: string,
  cwd?: string
): { display: string; strippedCwd: boolean } {
  const normalizedCwd = cwd?.trim() ? normalizePosixDir(cwd) : '';
  if (!normalizedCwd) return { display: command, strippedCwd: false };
  const match = /^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&\s*([\s\S]+)$/.exec(command.trimStart());
  if (!match) return { display: command, strippedCwd: false };
  const target = normalizePosixDir(match[1] ?? match[2] ?? match[3] ?? '');
  const rest = match[4]?.trim();
  if (target !== normalizedCwd || !rest) return { display: command, strippedCwd: false };
  return { display: rest, strippedCwd: true };
}
