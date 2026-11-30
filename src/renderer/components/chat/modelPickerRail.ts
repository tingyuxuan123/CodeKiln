/**
 * 模型选择浮层左侧「条目轨」的纯逻辑：条目 = 一个账号 / 网关，或虚拟模型。
 * 抽出来是因为这几件事都只在真机上才看得出来，算错会直接落到「点了 A 却列出 B 的模型」
 * 或者轨道整列消失：
 * - 打开浮层时该停在哪一条（当前模型所属的那个条目），
 * - 当前条目已经不在列表里（账号被删、设置页还没选模型）时退回哪一个，
 * - 只有一个条目时不画轨道（没有可切换的来源，空列只会让人以为还能切）。
 * - 图标位画厂商标还是首字母。
 */
import type { ModelProvider } from '@shared/types';
import { type ProviderLogo, resolveProviderLogo } from '@/components/settings/providerLogos';

/** 虚拟模型不是 provider，但要和 provider 一样占一个轨道入口。 */
export const VIRTUAL_RAIL_KEY = 'virtual';

/** 收藏也是来源之一（跨条目），和 provider 条目一起排第一。provider id 不会含这个前缀。 */
export const FAVORITES_RAIL_KEY = 'favorites';

/** provider 条目键；前缀是为了不和虚拟模型的键撞车。 */
export function providerRailKey(providerId: string): string {
  return `provider:${providerId}`;
}

/** 打开时停在当前选中模型所属的条目；找不到就退回第一项，空清单返回 undefined。 */
export function pickRailKey(keys: readonly string[], activeProviderId: string): string | undefined {
  if (keys.length === 0) return undefined;
  const wanted =
    activeProviderId === VIRTUAL_RAIL_KEY ? VIRTUAL_RAIL_KEY : providerRailKey(activeProviderId);
  return keys.includes(wanted) ? wanted : keys[0];
}

/** 只有一个条目时不画轨道。 */
export function showsPickerRail(keys: readonly string[]): boolean {
  return keys.length > 1;
}

/**
 * 条目轨图标位：厂商标 vs 首字母。
 *
 * 首字母的意义是**区分同名条目**（同一厂商的多个订阅账号、多个自建网关），所以只要条目有
 * 自己的身份就不能换成厂商标。只有「身份就是厂商本身」的条目——向导/预设显式声明了
 * `catalogId` 的 API-key 条目（如本机 Magpie 网关）——才用厂商标，这时首字母只是厂商名的
 * 第一个字母，画出来只剩下重复信息。
 *
 * ⛔ 不用 `vendorOf` 推断出的厂商做判断：它会把任意 127.0.0.1 网关并进 `local` 桶，
 * 于是「任意自建网关」都会被画成 Ollama 标——那是别的品牌，比没有图标更糟。
 */
export function railLogoOf(
  provider: Pick<ModelProvider, 'oauthAccountKey' | 'oauthAccountPool' | 'catalogId'>,
  vendorId: string
): ProviderLogo | null {
  if (provider.oauthAccountKey || provider.oauthAccountPool) return null;
  if (!provider.catalogId) return null;
  const logo = resolveProviderLogo(vendorId);
  // 认不出的厂商只有字母兜底，和首字母重复，交给调用方继续画首字母
  return logo && logo.kind !== 'letter' ? logo : null;
}
