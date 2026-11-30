/**
 * 模型收藏：一项收藏 = `(providerId, modelId)`，不是「这个模型 id 曾经出现过」。
 *
 * 同一个网关下 `auto/x` 与另一条条目的 `auto/x` 是两个不同的模型，收藏不能互串；
 * 反过来，条目或模型被删掉时按引用解析，找不到就跳过——不制造幽灵行、也不猜替代项。
 */
import type { DefaultModelRef } from './defaultModel';
import type { ModelEntry, ModelProvider } from './types';

export function isSameModelRef(a: DefaultModelRef, b: DefaultModelRef): boolean {
  return a.providerId === b.providerId && a.modelId === b.modelId;
}

/**
 * 收藏 / 取消收藏。新收藏追加到末尾——收藏列表的顺序就是用户点星的顺序，
 * 不按厂商或 id 重排（用户刚收的那一条应该留在最下面，而不是跳走）。
 */
export function toggleModelFavorite(
  list: readonly DefaultModelRef[],
  ref: DefaultModelRef
): DefaultModelRef[] {
  let removed = false;
  const next = list.filter((item) => {
    if (removed || !isSameModelRef(item, ref)) return true;
    removed = true;
    return false;
  });
  return removed ? next : [...list, { providerId: ref.providerId, modelId: ref.modelId }];
}

export interface FavoriteModelRow {
  ref: DefaultModelRef;
  provider: ModelProvider;
  model: ModelEntry;
}

/** 收藏 → 可画的行。条目或模型已不在的收藏直接跳过（配置被手改过也一样）。 */
export function resolveFavoriteRows(
  list: readonly DefaultModelRef[],
  providers: readonly ModelProvider[]
): FavoriteModelRow[] {
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const rows: FavoriteModelRow[] = [];
  for (const ref of list) {
    const provider = byId.get(ref.providerId);
    if (!provider) continue;
    const model = provider.models.find((entry) => entry.id === ref.modelId);
    if (!model || model.enabled === false) continue;
    rows.push({ ref, provider, model });
  }
  return rows;
}

/** 丢掉指向已删除条目的收藏；模型级的失效留给渲染侧跳过，避免每次改模型都写一次配置。 */
export function pruneFavoriteModels(
  list: readonly DefaultModelRef[],
  providers: readonly ModelProvider[]
): DefaultModelRef[] {
  const ids = new Set(providers.map((provider) => provider.id));
  return list.filter((ref) => ids.has(ref.providerId));
}

/**
 * settings.json 可被外部手改：只留两个 id 都是非空字符串的项，并按引用去重。
 * 与 `pruneFavoriteModels` 的分工：这里只修「形状」，不管条目还在不在。
 */
export function normalizeFavoriteModels(value: unknown): DefaultModelRef[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: DefaultModelRef[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const { providerId, modelId } = item as { providerId?: unknown; modelId?: unknown };
    if (typeof providerId !== 'string' || typeof modelId !== 'string') continue;
    if (providerId.length === 0 || modelId.length === 0) continue;
    const key = `${providerId}\u0000${modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ providerId, modelId });
  }
  return out;
}
