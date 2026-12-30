import type { TodoItem } from '@shared/types/agent';
import { Circle, CircleCheck, CircleDot } from 'lucide-react';
import { useMemo } from 'react';
import { latestPinnedTodos } from '@/lib/pinnedTodos';
import { cn } from '@/lib/utils';
import { type Conversation, useSessionsStore } from '@/stores/sessions';
import { useSettingsStore } from '@/stores/settings';

/** ✓/●/○ 清单；时间线 todo 行与输入框上方「当前进度」弹层共用 */
export function TodoList({ todos }: { todos: TodoItem[] }) {
  const seen = new Map<string, number>();
  return (
    <ul data-enso="todo" className="space-y-[6px] text-[calc(13rem/14)] leading-[calc(20rem/14)]">
      {todos.map((todo) => {
        const occurrence = (seen.get(todo.content) ?? 0) + 1;
        seen.set(todo.content, occurrence);
        const key = occurrence === 1 ? todo.content : `${todo.content}#${occurrence}`;
        return (
          <li key={key} className="flex items-start gap-[10px]">
            {todo.status === 'completed' ? (
              <CircleCheck className="mt-[3px] size-[calc(14rem/14)] shrink-0 text-success" />
            ) : todo.status === 'in_progress' ? (
              <CircleDot className="mt-[3px] size-[calc(14rem/14)] shrink-0 animate-pulse will-change-[opacity] motion-reduce:animate-none text-warning" />
            ) : (
              <Circle className="mt-[3px] size-[calc(14rem/14)] shrink-0 text-faint" />
            )}
            <span
              className={cn(
                'min-w-0 flex-1 [overflow-wrap:anywhere]',
                todo.status === 'completed'
                  ? 'text-muted-foreground/80 line-through decoration-muted-foreground/40 decoration-1'
                  : todo.status === 'in_progress'
                    ? 'font-medium text-foreground'
                    : 'text-muted-foreground'
              )}
            >
              {todo.content}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 输入框上方「当前进度」按钮的数据：最新清单仍有未完成项（或本轮刚全部完成）时返回，否则 null。
 * 受「固定未完成待办」设置控制；关闭后不显示按钮。
 */
export function usePinnedTodos(conversationId: string): { id: string; todos: TodoItem[] } | null {
  const enabled = useSettingsStore((s) => s.pinUnfinishedTodos);
  const select = useMemo(() => {
    let previous: ReturnType<typeof latestPinnedTodos> = null;
    let lastMessages: Conversation['messages'] | undefined;
    return (state: { conversations: Record<string, Conversation> }) => {
      const messages = enabled ? state.conversations[conversationId]?.messages : undefined;
      if (messages === lastMessages) return previous;
      lastMessages = messages;
      const next = messages ? latestPinnedTodos(messages) : null;
      // 快照会重建整表，内容与顺序相同就复用上次的选择结果。
      const before = previous?.todos;
      if (
        next &&
        before &&
        next.id === previous?.id &&
        (next.todos === before ||
          (next.todos.length === before.length &&
            next.todos.every(
              (item, i) => item.content === before[i].content && item.status === before[i].status
            )))
      )
        return previous;
      previous = next;
      return next;
    };
  }, [conversationId, enabled]);
  return useSessionsStore(select);
}
