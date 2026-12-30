import { conversationHasRunningChild } from '@shared/conversationDotTone';
import { canSelectCoworkerTab } from './coworkerTabPolicy';
import { directoryRevision } from './directoryRevision';

export type SidebarView = 'projects' | 'conversations';

export function newSidebarConversationProjectId(
  projects: readonly { id: string; kind?: string }[],
  activeProjectId: string | undefined,
  view: SidebarView
): string | undefined {
  if (view === 'conversations') return projects.find((project) => project.kind === 'scratch')?.id;
  const regular = projects.filter((project) => project.kind !== 'scratch');
  return regular.find((project) => project.id === activeProjectId)?.id ?? regular[0]?.id;
}

/** 先按项目 / 临时对话收窄目录，活跃、置顶、归档与快捷键沿用同一范围。 */
export function sidebarViewOrder(
  order: readonly string[],
  conversations: Record<string, { projectId: string } | undefined>,
  projects: readonly { id: string; kind?: string }[],
  view: SidebarView
): string[] {
  const scratchIds = new Set(
    projects.filter((project) => project.kind === 'scratch').map((project) => project.id)
  );
  return order.filter((id) => {
    const conversation = conversations[id];
    return (
      conversation !== undefined &&
      scratchIds.has(conversation.projectId) === (view === 'conversations')
    );
  });
}

export interface SidebarDirectoryEntry {
  id: string;
  title: string;
  status: string;
  spawning: boolean;
  /** 子会话 / subagent 仍在跑：侧栏蓝点，即使本会话 idle */
  hasRunningChild?: boolean;
  pinned?: boolean;
  archived?: boolean;
  archivedAt?: number;
  muted?: boolean;
  createdAt: number;
  projectId: string;
  lastActiveAt?: number;
  messages: { timestamp?: number }[];
  forkedFromConversationId?: string;
  unread?: boolean;
  pendingAsks?: readonly { requestId: string }[];
  pendingApprovals?: readonly unknown[];
  pendingCapabilityAsks?: readonly unknown[];
  coworkerIds?: readonly string[];
  coworkerName?: string;
  child?: { agentInstanceName?: string };
  subagents?: readonly { status: string }[];
  parentId?: string;
  sessionFile?: string;
  worktree?: { path?: string };
}

type Source = {
  id?: string;
  title: string;
  status?: string;
  spawning?: boolean;
  pinned?: boolean;
  archived?: boolean;
  archivedAt?: number;
  muted?: boolean;
  createdAt: number;
  projectId: string;
  lastActiveAt?: number;
  messages: { timestamp?: number }[];
  forkedFromConversationId?: string;
  unread?: boolean;
  pendingAsks?: readonly { requestId: string }[];
  pendingApprovals?: readonly unknown[];
  pendingCapabilityAsks?: readonly unknown[];
  coworkerIds?: readonly string[];
  coworkerName?: string;
  child?: {
    agentInstanceName?: string;
    agentInstanceId?: string;
    agentTypeKey?: string;
    mode?: 'task' | 'coworker';
  };
  subagents?: readonly { status: string }[];
  parentId?: string;
  sessionFile?: string;
  worktree?: { path?: string };
  reloading?: boolean;
  btwParentId?: string;
  hiddenCoworkerIds?: readonly string[];
  ended?: boolean;
  historyOnly?: boolean;
  superAssistant?: boolean;
};

function lastActiveAt(conversation: Source): number | undefined {
  return conversation.messages.at(-1)?.timestamp ?? conversation.lastActiveAt;
}

function project(conversation: Source, hasRunningChild: boolean): SidebarDirectoryEntry {
  return {
    id: conversation.id ?? '',
    title: conversation.title,
    status: conversation.status ?? 'idle',
    spawning: conversation.spawning === true,
    hasRunningChild,
    pinned: conversation.pinned,
    archived: conversation.archived,
    archivedAt: conversation.archivedAt,
    muted: conversation.muted,
    createdAt: conversation.createdAt,
    projectId: conversation.projectId,
    lastActiveAt: lastActiveAt(conversation),
    messages: [],
    forkedFromConversationId: conversation.forkedFromConversationId,
    unread: conversation.unread,
    pendingAsks: conversation.pendingAsks,
    pendingApprovals: conversation.pendingApprovals,
    pendingCapabilityAsks: conversation.pendingCapabilityAsks,
    coworkerIds: conversation.coworkerIds,
    coworkerName: conversation.coworkerName,
    child: conversation.child,
    subagents: conversation.subagents,
    parentId: conversation.parentId,
    sessionFile: conversation.sessionFile,
    worktree: conversation.worktree,
  };
}

type DirectoryRow = { value: SidebarDirectoryEntry; print: string };
const directoryRows = new WeakMap<Source, DirectoryRow>();

let cached: {
  revision: object;
  rows: Map<string, DirectoryRow>;
  value: Record<string, SidebarDirectoryEntry>;
} | null = null;

export function selectSidebarConversations(
  conversations: Record<string, Source | undefined>
): Record<string, SidebarDirectoryEntry> {
  const revision = directoryRevision(conversations);
  if (cached?.revision === revision) return cached.value;
  const rows = new Map<string, DirectoryRow>();
  const previousIds = cached?.rows.keys();
  let changed = !cached;
  for (const [id, conversation] of Object.entries(conversations)) {
    if (!conversation) continue;
    if (conversation.btwParentId || conversation.superAssistant) continue;
    let row = directoryRows.get(conversation);
    // 子孙活动来自其它会话，不能随父对象一起冻结。
    const running =
      row && !conversation.coworkerIds?.length
        ? row.value.hasRunningChild
        : conversationHasRunningChild(conversation, conversations);
    const previous = cached?.rows.get(id);
    if (!row || running !== row.value.hasRunningChild) {
      const value = project(conversation, running === true);
      const print = JSON.stringify(value);
      row = previous?.print === print ? previous : { value, print };
      directoryRows.set(conversation, row);
    }
    if (row !== previous || previousIds?.next().value !== id) changed = true;
    rows.set(id, row);
  }
  const value =
    cached && !changed && cached.rows.size === rows.size
      ? cached.value
      : Object.fromEntries(Array.from(rows, ([id, row]) => [id, row.value]));
  cached = { revision, rows, value };
  return value;
}

export interface ChatCandidateConversation {
  id: string;
  title: string;
  projectId: string;
  parentId?: string;
  sessionFile?: string;
  createdAt: number;
}

const candidateRows = new WeakMap<Source, ChatCandidateConversation>();
let cachedChatCandidates: {
  revision: object;
  value: ChatCandidateConversation[];
} | null = null;

/** 只投影 @chat 候选实际使用的字段，流式正文和状态变化时保持引用稳定。 */
export function selectChatCandidateConversations(
  conversations: Record<string, Source | undefined>
): ChatCandidateConversation[] {
  const revision = directoryRevision(conversations);
  if (cachedChatCandidates?.revision === revision) return cachedChatCandidates.value;
  const next: ChatCandidateConversation[] = [];
  for (const [id, conversation] of Object.entries(conversations)) {
    if (
      !conversation ||
      conversation.parentId ||
      conversation.btwParentId ||
      conversation.superAssistant ||
      !conversation.sessionFile
    )
      continue;
    const candidateId = conversation.id ?? id;
    let row = candidateRows.get(conversation);
    if (!row || row.id !== candidateId) {
      const { title, projectId, sessionFile, createdAt } = conversation;
      const previous = cachedChatCandidates?.value[next.length];
      row =
        previous?.id === candidateId &&
        previous.title === title &&
        previous.projectId === projectId &&
        previous.sessionFile === sessionFile &&
        previous.createdAt === createdAt
          ? previous
          : { id: candidateId, title, projectId, sessionFile, createdAt };
      candidateRows.set(conversation, row);
    }
    next.push(row);
  }
  const previous = cachedChatCandidates?.value;
  const value =
    previous?.length === next.length && previous.every((row, i) => row === next[i])
      ? previous
      : next;
  cachedChatCandidates = { revision, value };
  return value;
}

export interface CoworkerTabConversation {
  id: string;
  title: string;
  status: string;
  spawning: boolean;
  pendingApprovalCount: number;
  pendingAskCount: number;
  pendingCapabilityAskCount: number;
  coworkerName?: string;
  child?: { agentInstanceName?: string; agentTypeKey?: string };
  mode: 'task' | 'coworker';
  reloading: boolean;
  canObserve: boolean;
}

interface CoworkerTabsCache {
  parentId: string;
  print: string;
  value: CoworkerTabConversation[];
}

const EMPTY_COWORKER_TABS: CoworkerTabConversation[] = [];
function createTabCache() {
  return {
    // 父会话流式换对象时目录版本不变，同一版本内按父会话隔离。
    byRevision: new WeakMap<object, Map<string, CoworkerTabConversation[]>>(),
    // 跨版本仅比较最近的标签投影，不持有已经驱逐的会话正文或旧表。
    byMembers: new WeakMap<readonly string[], CoworkerTabsCache>(),
  };
}
const cachedCoworkerTabs = createTabCache();
const cachedAllCoworkerTabs = createTabCache();

/** 当前 tab 条的窄投影，避免其它会话事件触发 CoworkerTabs 重渲染。 */
export function selectCoworkerTabConversations(
  conversations: Record<string, Source | undefined>,
  parentId: string,
  includeHidden = false
): CoworkerTabConversation[] {
  const cache = includeHidden ? cachedAllCoworkerTabs : cachedCoworkerTabs;
  const revision = directoryRevision(conversations);
  let byParent = cache.byRevision.get(revision);
  const hit = byParent?.get(parentId);
  if (hit) return hit;
  const parent = conversations[parentId];
  if (!parent) return EMPTY_COWORKER_TABS;
  if (!byParent) {
    byParent = new Map();
    cache.byRevision.set(revision, byParent);
  }
  if (!parent.coworkerIds?.length) {
    byParent.set(parentId, EMPTY_COWORKER_TABS);
    return EMPTY_COWORKER_TABS;
  }
  const next = parent.coworkerIds.flatMap((id): CoworkerTabConversation[] => {
    const conversation = conversations[id];
    return conversation &&
      canSelectCoworkerTab(conversations, parentId, id) &&
      (includeHidden || !(parent.hiddenCoworkerIds ?? []).includes(id))
      ? [
          {
            id: conversation.id ?? id,
            title: conversation.title,
            status: conversation.status ?? 'idle',
            spawning: conversation.spawning === true,
            pendingApprovalCount: conversation.pendingApprovals?.length ?? 0,
            pendingAskCount: conversation.pendingAsks?.length ?? 0,
            pendingCapabilityAskCount: conversation.pendingCapabilityAsks?.length ?? 0,
            coworkerName: conversation.coworkerName,
            child: conversation.child?.agentInstanceName
              ? {
                  agentInstanceName: conversation.child.agentInstanceName,
                  agentTypeKey: conversation.child.agentTypeKey,
                }
              : undefined,
            mode: conversation.child?.mode === 'task' ? 'task' : 'coworker',
            reloading: conversation.reloading === true,
            canObserve: Boolean(conversation.child?.agentInstanceId),
          },
        ]
      : [];
  });
  const print = JSON.stringify(next);
  const cached = cache.byMembers.get(parent.coworkerIds);
  const value = cached?.parentId === parentId && cached.print === print ? cached.value : next;
  cache.byMembers.set(parent.coworkerIds, { parentId, print, value });
  byParent.set(parentId, value);
  return value;
}
