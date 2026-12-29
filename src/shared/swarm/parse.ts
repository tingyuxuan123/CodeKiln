import { MODEL_REASONING_OVERRIDES, MODEL_THINKING_LEVEL_OVERRIDES } from '../types/llm';
import type { SwarmEvent } from './events';
import type { Delivery, Landing, Member, Post, SwarmId, SwarmRecord, Work } from './model';
import { isVerificationVerdict, SWARM_MODEL_SOURCES } from './model';
import { parseSwarmThinking } from './protocol';
import { isRetryBudget } from './retryBudget';

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStr(value: unknown): value is string {
  return typeof value === 'string';
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidSwarmRecord(value: unknown): value is SwarmRecord {
  if (!isObj(value)) return false;
  return (
    isStr(value.id) &&
    value.id.length > 0 &&
    isInt(value.rev) &&
    value.rev >= 1 &&
    isNum(value.startedAt) &&
    isObj(value.phase) &&
    isStr(value.phase.kind) &&
    isObj(value.coordinator) &&
    isStr(value.coordinator.kind) &&
    (value.workspace === 'copy' || value.workspace === 'shared') &&
    Array.isArray(value.tasks)
  );
}

function isValidModelPreset(value: unknown): boolean {
  return (
    isObj(value) &&
    Object.keys(value).every((key) => key === 'reasoning' || key === 'thinkingLevel') &&
    (value.reasoning === undefined ||
      MODEL_REASONING_OVERRIDES.some((v) => v === value.reasoning)) &&
    (value.thinkingLevel === undefined ||
      MODEL_THINKING_LEVEL_OVERRIDES.some((v) => v === value.thinkingLevel))
  );
}

function isValidMember(value: unknown): value is Member {
  if (!isObj(value)) return false;
  const hasModel = isStr(value.model) && value.model.length > 0;
  return (
    isStr(value.name) &&
    value.name.length > 0 &&
    isInt(value.rev) &&
    value.rev >= 1 &&
    isInt(value.colorIndex) &&
    isInt(value.hiveSlot) &&
    (value.model === null || value.model === undefined || isStr(value.model)) &&
    (value.modelPreset === undefined || (hasModel && isValidModelPreset(value.modelPreset))) &&
    (value.thinking === undefined || (hasModel && parseSwarmThinking(value.thinking) !== null)) &&
    (value.modelSource === undefined ||
      (hasModel && SWARM_MODEL_SOURCES.some((source) => source === value.modelSource))) &&
    (value.kind === 'general' || value.kind === 'readonly' || value.kind === 'verifier') &&
    isObj(value.activity) &&
    isStr(value.activity.kind) &&
    isObj(value.usage)
  );
}

function isValidPost(value: unknown): value is Post {
  if (!isObj(value)) return false;
  if (
    value.verdict !== undefined &&
    (value.source !== 'model' ||
      !isVerificationVerdict(value.verdict) ||
      !('copyHash' in value.verdict) ||
      !isStr(value.verdict.copyHash) ||
      !value.verdict.copyHash)
  )
    return false;
  return (
    isInt(value.seq) &&
    value.seq >= 1 &&
    isNum(value.at) &&
    (value.source === 'model' ||
      value.source === 'auto-reply' ||
      value.source === 'system' ||
      value.source === 'user-directive') &&
    Array.isArray(value.to)
  );
}

function isValidWork(value: unknown): value is Work {
  if (!isObj(value)) return false;
  return (
    isInt(value.id) &&
    value.id >= 1 &&
    isInt(value.rev) &&
    value.rev >= 1 &&
    isStr(value.assignee) &&
    isStr(value.asker) &&
    isInt(value.triggerSeq) &&
    Array.isArray(value.parents) &&
    isRetryBudget(value.retry) &&
    isStr(value.status)
  );
}

function isValidDelivery(value: unknown): value is Delivery {
  if (!isObj(value)) return false;
  return (
    isInt(value.seq) &&
    value.seq >= 1 &&
    isStr(value.recipient) &&
    isInt(value.rev) &&
    value.rev >= 1 &&
    (value.status === 'pending' || value.status === 'delivered' || value.status === 'void') &&
    typeof value.wakes === 'boolean'
  );
}

function isValidLanding(value: unknown): value is Landing {
  if (!isObj(value)) return false;
  return (
    isStr(value.id) &&
    value.id.length > 0 &&
    isInt(value.rev) &&
    value.rev >= 1 &&
    isStr(value.member) &&
    (value.kind === 'landed' || value.kind === 'discarded') &&
    isNum(value.at) &&
    isStr(value.status)
  );
}

/**
 * 从 JSONL custom entry 严格收窄解析 SwarmEvent；未知类型或损坏结构安全返回 null。
 */
export function parseSwarmEvent(customType: string, data: unknown): SwarmEvent | null {
  if (!isObj(data) || !isStr(data.swarmId) || !data.swarmId) return null;
  const swarmId = data.swarmId as SwarmId;
  switch (customType) {
    case 'swarm_state_v1':
      return isValidSwarmRecord(data.swarm)
        ? { type: 'swarm_state_v1', swarmId, swarm: data.swarm }
        : null;
    case 'swarm_member_v1':
      return isValidMember(data.member)
        ? { type: 'swarm_member_v1', swarmId, member: data.member }
        : null;
    case 'swarm_post_v1':
      return isValidPost(data.post) ? { type: 'swarm_post_v1', swarmId, post: data.post } : null;
    case 'swarm_work_v1':
      return isValidWork(data.work) ? { type: 'swarm_work_v1', swarmId, work: data.work } : null;
    case 'swarm_delivery_v1':
      return isValidDelivery(data.delivery)
        ? { type: 'swarm_delivery_v1', swarmId, delivery: data.delivery }
        : null;
    case 'swarm_landing_v1':
      return isValidLanding(data.landing)
        ? { type: 'swarm_landing_v1', swarmId, landing: data.landing }
        : null;
    default:
      return null;
  }
}
