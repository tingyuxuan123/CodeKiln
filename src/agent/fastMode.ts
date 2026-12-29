import type { InlineExtension } from '@earendil-works/pi-coding-agent';
import { acceptsServiceTier } from '@shared/modelFastMode';
import { isSameModelRef } from '@shared/modelFavorites';
import type { ModelRef, SpawnModelConfig } from '@shared/types/agent';

function targetFor(model: SpawnModelConfig): ModelRef | undefined {
  if (model.virtual || !acceptsServiceTier(model)) return undefined;
  return { providerId: model.settingsProviderId, modelId: model.modelId };
}

/**
 * Fast 只属于当前主会话。Pi 的 streamSimple 不转发 serviceTier，且多个会话共用
 * 同一个 runtime，所以在会话请求序列化后设置，不修改 provider 或独立摘要请求。
 */
export function createSessionFastMode(model: SpawnModelConfig) {
  let target = targetFor(model);
  let enabled = false;
  const extension: InlineExtension = {
    name: 'session-fast-mode',
    hidden: true,
    factory(pi) {
      pi.on('before_provider_request', ({ payload }) => {
        if (
          enabled &&
          target &&
          payload &&
          typeof payload === 'object' &&
          'model' in payload &&
          payload.model === target.modelId
        ) {
          return { ...payload, service_tier: 'priority' };
        }
      });
    },
  };
  return {
    extension,
    set(ref: ModelRef | null) {
      enabled = !!ref && !!target && isSameModelRef(ref, target);
    },
    select(next: SpawnModelConfig) {
      const previous = target;
      target = targetFor(next);
      if (!target || !previous || !isSameModelRef(previous, target)) enabled = false;
    },
  };
}
