import type { SessionWorktree, WorktreeStatus } from '@shared/types/worktree';

export function worktreeDisplayName(worktree: SessionWorktree): string {
  return worktree.name?.trim() || worktree.branch;
}

export interface WorkspaceTriggerLabel {
  text: string;
  /** `branch` 表示文字是分支/工作区名，`house` 表示只代表「本地」。 */
  icon: 'branch' | 'house';
}

/**
 * composer 工作区选择器按钮上的文字。
 *
 * 本地工作区（主工作树）不写「本地」——主工作树叫什么不重要，用户要确认的是
 * 「我改的是不是 main」。只有拿不到分支（非 git、还没读到）时才回落到「本地」。
 * 隔离工作区仍以工作区显示名为准，分支和名字不同且不是默认分支时才补一个后缀。
 */
export function workspaceTriggerLabel(
  input: {
    /** 隔离 worktree 的显示名；本地工作区为 null。 */
    worktreeName: string | null;
    currentBranch?: string | null;
    /** 有 head commit 但没分支 = detached HEAD。 */
    headCommit?: string | null;
    defaultBranch?: string | null;
  },
  labels: { local: string; detached: string }
): WorkspaceTriggerLabel {
  const branch = input.currentBranch ?? (input.headCommit ? labels.detached : null);
  if (!input.worktreeName)
    return branch ? { text: branch, icon: 'branch' } : { text: labels.local, icon: 'house' };
  const suffix =
    branch &&
    branch !== input.worktreeName &&
    (!input.defaultBranch || input.currentBranch !== input.defaultBranch)
      ? ` · ${branch}`
      : '';
  return { text: `${input.worktreeName}${suffix}`, icon: 'branch' };
}

type WorktreeConversation = {
  projectId: string;
  worktree?: SessionWorktree;
  parentId?: string;
  child?: unknown;
  archived?: boolean;
  worktreeMissing?: boolean;
  ended?: boolean;
  historyOnly?: boolean;
  workspaceMigrating?: boolean;
};

type Candidate = { conversationId: string; worktree: SessionWorktree };
type WorktreeIndex = Map<string, Candidate[]>;
const eligible = new WeakMap<WorktreeConversation, SessionWorktree | null>();
let index:
  | {
      conversations: Record<string, WorktreeConversation>;
      statuses: Record<string, WorktreeStatus>;
      projects: WorktreeIndex;
    }
  | undefined;

function availableWorktree(conversation: WorktreeConversation) {
  const cached = eligible.get(conversation);
  if (cached !== undefined) return cached;
  const worktree =
    conversation.parentId ||
    conversation.child ||
    conversation.worktreeMissing ||
    conversation.ended ||
    conversation.historyOnly ||
    conversation.workspaceMigrating
      ? null
      : (conversation.worktree ?? null);
  eligible.set(conversation, worktree);
  return worktree;
}

function indexWorktrees(
  conversations: Record<string, WorktreeConversation>,
  statuses: Record<string, WorktreeStatus>,
  previous?: WorktreeIndex
): WorktreeIndex {
  const groups = new Map<string, Map<string, Candidate>>();
  for (const [conversationId, conversation] of Object.entries(conversations)) {
    const worktree = availableWorktree(conversation);
    if (!worktree || statuses[conversationId]?.exists === false) continue;
    const { projectId } = conversation;
    let group = groups.get(projectId);
    if (!group) {
      group = new Map();
      groups.set(projectId, group);
    }
    if (group.has(worktree.path)) continue;
    const old = previous?.get(projectId)?.[group.size];
    group.set(
      worktree.path,
      old?.conversationId === conversationId && old.worktree === worktree
        ? old
        : { conversationId, worktree }
    );
  }
  const projects: WorktreeIndex = new Map();
  for (const [id, group] of groups) {
    const old = previous?.get(id);
    const next = Array.from(group.values());
    projects.set(
      id,
      old?.length === next.length && next.every((row, i) => row === old[i]) ? old : next
    );
  }
  return projects;
}

export function existingProjectWorktrees(
  conversations: Record<string, WorktreeConversation>,
  projectId: string,
  statuses: Record<string, WorktreeStatus>
): Candidate[] {
  return indexWorktrees(conversations, statuses).get(projectId) ?? [];
}

/** 稳定引用的项目 worktree 列表选择器：流式消息更新时不触发 WorktreePicker 重渲染 */
export function selectProjectWorktrees(
  conversations: Record<string, WorktreeConversation>,
  projectId: string,
  statuses: Record<string, WorktreeStatus>
): { conversationId: string; worktree: SessionWorktree }[] {
  if (!projectId) return EMPTY_WORKTREES;
  if (index?.conversations !== conversations || index.statuses !== statuses) {
    // 所有 picker 共用一次输入扫描。只有可用的 worktree 参与后续分组、去重。
    const projects = indexWorktrees(conversations, statuses, index?.projects);
    index = { conversations, statuses, projects };
  }
  return index.projects.get(projectId) ?? EMPTY_WORKTREES;
}

const EMPTY_WORKTREES: { conversationId: string; worktree: SessionWorktree }[] = [];

export function canAttachWorktree(conversation: {
  worktree?: SessionWorktree;
  parentId?: string;
  child?: unknown;
  started?: boolean;
  sessionFile?: string;
  messages: readonly unknown[];
  spawning?: boolean;
  status: string;
  workspaceMigrating?: boolean;
  reloading?: boolean;
  ended?: boolean;
  historyOnly?: boolean;
  archived?: boolean;
  forkedFromConversationId?: string;
}): boolean {
  return (
    !conversation.worktree &&
    !conversation.parentId &&
    !conversation.child &&
    !conversation.started &&
    !conversation.sessionFile &&
    conversation.messages.length === 0 &&
    !conversation.spawning &&
    conversation.status !== 'running' &&
    !conversation.workspaceMigrating &&
    !conversation.reloading &&
    !conversation.ended &&
    !conversation.historyOnly &&
    !conversation.archived &&
    !conversation.forkedFromConversationId
  );
}
