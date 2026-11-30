import { describe, expect, it } from 'vitest';
import {
  pickRailKey,
  providerRailKey,
  railLogoOf,
  showsPickerRail,
  VIRTUAL_RAIL_KEY,
} from './modelPickerRail';

describe('modelPickerRail', () => {
  it('条目 id 与 provider id 一一对应，虚拟模型单独一个键', () => {
    expect(providerRailKey('api')).toBe('provider:api');
    expect(VIRTUAL_RAIL_KEY).toBe('virtual');
    expect(VIRTUAL_RAIL_KEY).not.toBe(providerRailKey('virtual'));
  });

  it('打开时停在当前选中模型所属的条目上', () => {
    const keys = [VIRTUAL_RAIL_KEY, providerRailKey('api'), providerRailKey('gateway')];
    expect(pickRailKey(keys, 'gateway')).toBe(providerRailKey('gateway'));
    expect(pickRailKey(keys, 'virtual')).toBe(VIRTUAL_RAIL_KEY);
  });

  it('当前条目已不在列表里（账号被删、设置页未选模型）时退回第一项，不落在空列表上', () => {
    const keys = [providerRailKey('api'), providerRailKey('gateway')];
    expect(pickRailKey(keys, 'removed')).toBe(providerRailKey('api'));
    expect(pickRailKey(keys, '')).toBe(providerRailKey('api'));
  });

  it('没有条目时不返回键', () => {
    expect(pickRailKey([], 'api')).toBeUndefined();
  });

  it('只有一个条目时不画条目轨——没有可切换的来源，占一列只会让人以为还能切', () => {
    expect(showsPickerRail([])).toBe(false);
    expect(showsPickerRail([providerRailKey('api')])).toBe(false);
    expect(showsPickerRail([providerRailKey('api'), VIRTUAL_RAIL_KEY])).toBe(true);
  });
});

describe('railLogoOf 条目轨图标位', () => {
  it('身份就是厂商本身的网关用厂商标（预设 Magpie 有专属图标）', () => {
    expect(railLogoOf({ catalogId: 'magpie' }, 'magpie')).toMatchObject({
      kind: 'asset',
      appearance: 'monochrome',
    });
  });

  it('只按 hostname 猜出来的厂商是桶不是品牌，仍用首字母', () => {
    // 127.0.0.1 上的任意本机网关都会被并进 local 桶，画成 Ollama 标就是错的品牌
    expect(railLogoOf({}, 'local')).toBeNull();
  });

  it('订阅账号保留首字母——同厂商多账号就靠它区分', () => {
    expect(railLogoOf({ catalogId: 'openai' }, 'openai')).toMatchObject({
      kind: 'asset',
      appearance: 'monochrome',
    });
    expect(railLogoOf({ oauthAccountKey: 'openai-codex' }, 'openai')).toBeNull();
    expect(
      railLogoOf(
        { oauthAccountPool: { accountKeys: ['openai-codex', 'openai-codex#2'] } },
        'openai'
      )
    ).toBeNull();
  });

  it('Custom 没有品牌标，也不拿字母当厂商标', () => {
    expect(railLogoOf({ catalogId: '__custom' }, '__custom')).toBeNull();
  });
});
