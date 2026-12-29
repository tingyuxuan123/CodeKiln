import { workingTodosToLegacyTodoItems } from '@shared/contextEngine/workingState';
import { DELIVERY_CONTINUATION } from '@shared/titleContinuation';
import { ChevronDown, ListChecks } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { hasPendingDeviceAccess, usePendingDeviceAccess } from '@/stores/deviceAccess';
import { useSessionsStore } from '@/stores/sessions';
import { deliveryContext, deliveryTodos } from '@/stores/sessions/deliveryReview';
import { useSubagentRunsStore } from '@/stores/subagentRuns';
import { useSwarmStore } from '@/stores/swarm';
import { TodoList } from './TodoBar';

export function DeliveryReviewFooter({
  conversationId: id,
  onContinue,
}: {
  conversationId: string;
  onContinue?: (text: string) => Promise<string | null>;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const phase = useSwarmStore((s) => s.viewByConversation[id]?.phase);
  const hasRuns = useSubagentRunsStore((s) => Boolean(s.byConversation[id]?.length));
  const deviceBlocked = usePendingDeviceAccess(id);
  const review = useSessionsStore((s) => s.conversations[id]?.deliveryReview);
  const context = useSessionsStore((s) => deliveryContext(s.conversations, id, phase, hasRuns));
  if (!review || !context || context.working.revision !== review.revision || deviceBlocked)
    return null;
  const todos = deliveryTodos(context);
  if (!todos.length) return null;

  const resume = async () => {
    const state = useSessionsStore.getState();
    const chat = state.conversations[id];
    // 视图与点击之间可能换会话、进入等待或已经开始下一轮。
    if (
      !onContinue ||
      inFlight.current ||
      state.activeId !== id ||
      chat?.activeTabId ||
      chat?.deliveryReview !== review ||
      hasPendingDeviceAccess(id) ||
      deliveryContext(
        state.conversations,
        id,
        useSwarmStore.getState().viewByConversation[id]?.phase,
        Boolean(useSubagentRunsStore.getState().byConversation[id]?.length)
      ) !== context
    )
      return;
    inFlight.current = true;
    setSending(true);
    setFailed(false);
    try {
      const error = await onContinue(t(DELIVERY_CONTINUATION.en));
      if (error) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <div data-slot="delivery-review" className="mt-2 text-[calc(12rem/14)] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
        <span className="mr-1 inline-flex items-center gap-1.5">
          <ListChecks className="size-3.5" aria-hidden="true" />
          {todos.length === 1
            ? t('1 task not yet confirmed')
            : t('{{count}} tasks not yet confirmed', { count: todos.length })}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="px-2"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t('Hide tasks') : t('View tasks')}
          <ChevronDown
            className="size-3 transition-transform motion-reduce:transition-none [[aria-expanded=true]_&]:rotate-180"
            aria-hidden="true"
          />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="px-2 text-foreground"
          disabled={sending || !onContinue}
          onClick={() => void resume()}
        >
          {t('Continue work')}
        </Button>
      </div>
      {expanded && (
        <div className="mt-1.5 max-h-52 overflow-y-auto py-1">
          <TodoList todos={workingTodosToLegacyTodoItems(todos)} />
        </div>
      )}
      {failed && (
        <p role="status" className="text-destructive">
          {t('Could not continue the task.')}
        </p>
      )}
    </div>
  );
}
