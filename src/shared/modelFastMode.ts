import { isCodexAccountKey } from './oauthAccountPool';
import type { ModelProvider } from './types/llm';

/** 协议与账号都要匹配，不能给恰好同名的其它订阅发送 OpenAI 参数。 */
export function acceptsServiceTier(
  provider: Pick<ModelProvider, 'api' | 'oauthAccountKey'>
): boolean {
  return provider.oauthAccountKey
    ? isCodexAccountKey(provider.oauthAccountKey)
    : provider.api === 'openai-responses' || provider.api === 'openai-completions';
}

/** 优先采用网关声明。旧清单和 Codex 订阅没有 service_tiers，按真实 ID 末段兼容。 */
export function supportsFastMode(provider: ModelProvider | undefined, modelId: string): boolean {
  if (!provider?.enabled || !acceptsServiceTier(provider) || !Array.isArray(provider.models))
    return false;
  const model = provider.models.find((entry) => entry?.id === modelId);
  if (!model || model.enabled === false) return false;
  if (typeof model.supportsFast === 'boolean') return model.supportsFast;
  return /^(?:gpt-6(?:\.\d+)?-(?:astra|sol)|gpt-5\.(?:4|5|6-sol))(?:-\d{4}-\d{2}-\d{2})?$/i.test(
    modelId.slice(modelId.lastIndexOf('/') + 1)
  );
}
