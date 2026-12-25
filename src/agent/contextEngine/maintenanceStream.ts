import type { StreamFn } from '@earendil-works/pi-agent-core';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import {
  type BudgetConfig,
  type BudgetReport,
  effectiveOutputReserve,
} from '@shared/contextEngine';

function formatTokenSummary(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) {
    const value = tokens / 1_000_000;
    return `${value >= 10 || tokens % 1_000_000 === 0 ? Math.round(value) : value.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const value = tokens / 1_000;
    return `${value >= 100 || tokens % 1_000 === 0 ? Math.round(value) : value.toFixed(1)}K`;
  }
  return String(Math.round(tokens));
}

export function formatBudgetBlockedMessage(
  kind: 'maintenance-overflow' | 'no-history',
  config?: BudgetConfig,
  report?: BudgetReport
): string {
  const details = (() => {
    if (!config || !report) return '';
    let reserveText = '';
    try {
      const reserve = effectiveOutputReserve(config, kind === 'maintenance-overflow');
      reserveText = `，输出预留 ${formatTokenSummary(reserve)}`;
    } catch {
      reserveText = '';
    }
    const required = report.estimate + report.safetyMargin + report.toolReserve;
    return `（预估输入 ${formatTokenSummary(report.estimate)}，含余量与预留共 ${formatTokenSummary(required)} / 有效输入容量 ${formatTokenSummary(report.capacity)}；窗口 ${formatTokenSummary(config.contextWindow)}${reserveText}）`;
  })();
  if (kind === 'no-history') {
    return `BudgetBlocked: 当前输入和工具定义超出本地预算${details}，没有可压缩的历史。请缩短输入、减少启用的工具或使用更大上下文的模型。`;
  }
  return `BudgetBlocked: 压缩请求也超出上下文预算${details}。请使用 /compact 手动压缩、缩短输入或切换更大上下文的模型。`;
}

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
  errorMessage = formatBudgetBlockedMessage('maintenance-overflow')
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
