/**
 * 投递意图与反向回声切断（Adapted from Open-Vetta Swarm, Apache-2.0）。
 */

export type DeliveryIntent = 'question' | 'inform';

export interface WorkInProgress {
  readonly askedBy?: string;
  readonly integratingRepliesFrom: readonly string[];
}

/** 处理某成员触发的工作时，再向触发者发 question 自动降级为 inform，防止互发死循环。 */
export function deliveryIntentFor(
  requested: DeliveryIntent,
  recipientId: string,
  work: WorkInProgress | undefined
): DeliveryIntent {
  if (requested !== 'question' || !work) return requested;
  const triggeredByRecipient =
    work.askedBy === recipientId || work.integratingRepliesFrom.includes(recipientId);
  return triggeredByRecipient ? 'inform' : requested;
}
