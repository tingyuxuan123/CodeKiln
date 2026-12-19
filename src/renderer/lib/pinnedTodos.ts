import type { ProjectedMessage, TodoItem } from '@shared/types/agent';

/** todo 是整表替换：只看最后一份清单，仍有未完成项才固定显示 */
export function latestUnfinishedTodos(
  messages: readonly ProjectedMessage[]
): { id: string; todos: TodoItem[] } | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message.role !== 'toolResult' ||
      (message.toolName !== 'todo' && message.toolName !== 'working_state_update') ||
      !message.todos
    )
      continue;
    return message.todos.some((todo) => todo.status !== 'completed')
      ? { id: message.toolCallId ?? String(index), todos: message.todos }
      : null;
  }
  return null;
}

/**
 * 固定进度按钮数据源：有未完成项时持续保留；
 * 若最新清单已全部完成且本轮尚未发出新的 user 消息，则暂时保留以便确认/回看。
 */
export function latestPinnedTodos(
  messages: readonly ProjectedMessage[]
): { id: string; todos: TodoItem[] } | null {
  let seenUserAfter = false;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user') {
      seenUserAfter = true;
      continue;
    }
    if (
      message.role !== 'toolResult' ||
      (message.toolName !== 'todo' && message.toolName !== 'working_state_update') ||
      !message.todos
    )
      continue;
    if (message.todos.length === 0) return null;
    const hasUnfinished = message.todos.some((todo) => todo.status !== 'completed');
    if (hasUnfinished || !seenUserAfter) {
      return { id: message.toolCallId ?? String(index), todos: message.todos };
    }
    return null;
  }
  return null;
}
