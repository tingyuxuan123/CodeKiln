import { resolveCustomModelView } from '@shared/modelCatalog';
import type { ModelEntry, ModelMeta, ModelProvider } from '@shared/types';
import type { ThinkingLevel } from '@shared/types/agent';

/**
 * 模型浮层里「详情卡」与「刷新清单」的判定。抽成纯函数是因为这两件事都取决于
 * **条目类型**（订阅账号 / API-key 网关）而不是当前选中项，算错会直接给出错的信息：
 * 把订阅账号的窗口算成 API-key 的乐观默认，或者对着没有端点的订阅条目画一个永远失败的刷新。
 */

/**
 * 浮层里能不能重新拉这个条目的模型清单。
 * 订阅账号的清单由 Main 在登录/刷新凭证时按 catalog 下发，浮层里没有可信的重新拉取入口——
 * 与其画一个必然失败的按钮，不如不画。
 */
export function canRefreshProviderModels(provider: ModelProvider | undefined): boolean {
  if (!provider) return false;
  if (provider.oauthAccountKey || provider.oauthAccountPool) return false;
  return provider.apiKey.trim().length > 0 && provider.baseUrl.trim().length > 0;
}

export interface ModelDetailFacts {
  contextWindow?: number;
  maxTokens?: number;
  /** 明确支持的输入模态；`undefined` = 数据层不知道（此时整行不显示，不猜「只能文本」） */
  inputModalities?: string[];
  reasoning?: boolean;
  thinkingLevels?: ThinkingLevel[];
}

/**
 * 详情卡要展示的事实。与行内、推理栏同一套分层：**行覆盖 > catalog 精确 id 命中 > 未知**。
 * 订阅条目只信 Main 下发的 meta（那条路径没有行级 catalog 可叠）。
 */
export function modelDetailFacts({
  provider,
  model,
  meta,
}: {
  provider: ModelProvider | undefined;
  model: ModelEntry;
  meta: ModelMeta | undefined;
}): ModelDetailFacts {
  if (provider?.oauthAccountKey || provider?.oauthAccountPool) {
    return {
      contextWindow: meta?.contextWindow,
      maxTokens: meta?.maxTokens,
      inputModalities: meta?.input?.length ? [...meta.input] : undefined,
      reasoning: meta?.reasoning,
      thinkingLevels: meta?.thinkingLevels,
    };
  }
  const view = resolveCustomModelView(model, meta);
  // 视觉能力：显式覆盖优先；否则用 catalog 声明的 input；都没有就是未知
  const inputModalities =
    typeof model.vision === 'boolean'
      ? ['text', ...(model.vision ? ['image'] : [])]
      : meta?.input?.length
        ? [...meta.input]
        : undefined;
  return {
    contextWindow: view.contextWindow,
    maxTokens: view.maxTokens,
    inputModalities,
    reasoning: view.reasoning,
    thinkingLevels: view.thinkingLevels,
  };
}
