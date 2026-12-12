import type { ProjectedMessage } from '@shared/types/agent';
import { computeStats, type SessionStats } from '@/stores/sessions/stats';

export type RunUsage = Pick<SessionStats, 'outputTokens' | 'tokensPerSecond'>;

/** 只取本次运行、最近一条用户消息后的模型回报。没有回报时不按字数估算。 */
export function runUsage(messages: ProjectedMessage[], startedAt?: number): RunUsage | undefined {
  if (startedAt === undefined) return undefined;
  const steps: ProjectedMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'user') break;
    if (message.role !== 'assistant') continue;
    const at = message.timing?.stepStartMs ?? message.timestamp;
    if (at === undefined) continue;
    if (at < startedAt) break;
    if (message.usage && message.usage.output > 0) steps.push(message);
  }
  if (!steps.length) return undefined;
  const { outputTokens, tokensPerSecond } = computeStats(steps.reverse());
  return { outputTokens, tokensPerSecond };
}
