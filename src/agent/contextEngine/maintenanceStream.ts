import type { StreamFn } from '@earendil-works/pi-agent-core';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';

function result(message: AssistantMessage) {
  const stream = createAssistantMessageEventStream();
  const reason = message.stopReason;
  if (reason === 'aborted' || reason === 'error')
    stream.push({ type: 'error', reason, error: message });
  else if (reason === 'pending')
    stream.push({
      type: 'error',
      reason: 'error',
      error: {
        ...message,
        content: [],
        stopReason: 'error',
        errorMessage: 'BudgetBlocked: incomplete maintenance response.',
      },
    });
  else stream.push({ type: 'done', reason, message });
  return stream;
}

/** Return a terminal assistant error, not a thrown extension error (Pi swallows
 * extension errors) or a user abort (which would settle as cancelled). */
export function budgetBlocked(
  model: Parameters<StreamFn>[0],
  errorMessage = 'BudgetBlocked: 压缩请求也超出上下文预算，请手动压缩或缩短输入。'
) {
  return result({
    role: 'assistant',
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: Date.now(),
    content: [],
    stopReason: 'error',
    errorMessage,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
}

/** Maintenance is not an answer. Consume deltas privately so neither partial
 * text nor final prose can reach Pi's timeline, persistence or silent retry. */
export async function maintenanceResponse(stream: Awaited<ReturnType<StreamFn>>) {
  for await (const event of stream) {
    if (event.type === 'done' || event.type === 'error') break;
  }
  const message = await stream.result();
  if (message.stopReason === 'error' || message.stopReason === 'aborted') {
    return result({ ...message, content: [] });
  }
  const calls = message.content.filter((part) => part.type === 'toolCall');
  if (!calls.length) {
    return result({
      ...message,
      content: [],
      stopReason: 'error',
      errorMessage:
        'BudgetBlocked: 受限请求未调用压缩工具，上下文仍无法容纳完整请求。请手动压缩后继续。',
    });
  }
  // Pi still validates/executes calls (including denials) in its normal loop.
  // Preserve protocol-required signed thinking for providers that round-trip it.
  return result({ ...message, content: message.content.filter((part) => part.type !== 'text') });
}
