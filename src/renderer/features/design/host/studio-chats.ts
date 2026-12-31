import type { Conversation } from '@/stores/sessions';

export function studioConversations(
  projectId: string,
  conversations: Record<string, Conversation>
) {
  return Object.values(conversations).filter(
    (c) =>
      c.projectId === projectId &&
      !c.parentId &&
      !c.btwParentId &&
      !c.historyOnly &&
      !c.ended &&
      !c.superAssistant &&
      !c.archived &&
      !c.worktree &&
      !c.worktreeMissing &&
      !c.workspaceMigrating
  );
}

export function canChangeChat(c: Conversation) {
  return (
    c.status !== 'running' &&
    !c.spawning &&
    !c.compaction &&
    !c.rewinding &&
    !c.reloading &&
    !c.restoringFiles &&
    !c.queuedMessages?.length &&
    !c.pendingApprovals?.length &&
    !c.pendingAsks?.length
  );
}
