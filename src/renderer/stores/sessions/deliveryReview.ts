import { conversationHasRunningChild } from '@shared/conversationDotTone';
import type { SwarmPhase } from '@shared/swarm';
import type { ContextOccupancy, RendererAgentEvent } from '@shared/types/agent';
import type { Conversation } from './index';

type Conversations = Record<string, Conversation | undefined>;

export function deliveryTodos(context: NonNullable<ContextOccupancy['autonomous']>) {
  const scope = context.deliveryTodoIds && new Set(context.deliveryTodoIds);
  return context.working.todos.filter(
    (todo) => todo.status === 'open' && todo.before_delivery && (!scope || scope.has(todo.id))
  );
}

/** A coordinator yielding to workers is idle too. Check at settlement AND before showing/sending. */
export function deliveryContext(
  conversations: Conversations,
  id: string,
  swarmPhase: SwarmPhase['kind'] | undefined,
  hasRuns: boolean,
  allowCold = false
) {
  const chat = conversations[id];
  const context = chat?.occupancy?.autonomous;
  if (!chat || !context || context.restricted || chat.occupancy?.autonomousUnavailable) return;
  if (
    !chat.started ||
    chat.parentId ||
    chat.btwParentId ||
    chat.historyOnly ||
    chat.ended ||
    chat.status !== 'idle' ||
    chat.spawning ||
    chat.error ||
    chat.retry ||
    chat.abortRequested ||
    chat.rewinding ||
    chat.restoringFiles ||
    chat.workspaceMigrating ||
    chat.worktreeMissing ||
    chat.compaction ||
    chat.queuedMessages?.length ||
    chat.planState?.active ||
    chat.planState?.pending ||
    chat.pendingApprovals?.length ||
    chat.pendingAsks?.length ||
    chat.pendingCapabilityAsks?.length ||
    chat.activeOauthAsk ||
    (chat.goal && chat.goal.status !== 'completed') ||
    (swarmPhase && swarmPhase !== 'ended') ||
    hasRuns ||
    chat.backgroundTasks?.some((task) => task.status === 'running') ||
    conversationHasRunningChild(chat, conversations)
  )
    return;
  const last = chat.messages.at(-1);
  if (!last && allowCold && chat.sessionFile) return context;
  if (
    last?.role !== 'assistant' ||
    last.errorMessage ||
    (last.stopReason && last.stopReason !== 'stop') ||
    !last.content.some((part) => part.type === 'text' && part.text.trim())
  )
    return;
  return context;
}

export function deliveryReviewForTurn(
  event: Extract<RendererAgentEvent, { type: 'turn-completed' }>,
  conversations: Conversations,
  swarmPhase: SwarmPhase['kind'] | undefined,
  hasRuns: boolean
) {
  if (event.aborted || event.requestBudgetStop || !event.digest?.assistantText.trim()) return;
  const context = deliveryContext(
    conversations,
    event.identity.sessionId,
    swarmPhase,
    hasRuns,
    true
  );
  if (!context || !deliveryTodos(context).length) return;
  return { turnId: event.turnId, revision: context.working.revision };
}
