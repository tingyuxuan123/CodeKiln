import { describe, expect, it } from 'vitest';
import {
  isSameModelRef,
  normalizeFavoriteModels,
  pruneFavoriteModels,
  resolveFavoriteRows,
  toggleModelFavorite,
} from './modelFavorites';
import type { ModelProvider } from './types';

const provider = (id: string, models: string[]): ModelProvider => ({
  id,
  name: id,
  api: 'openai-completions',
  apiKey: 'k',
  baseUrl: `https://${id}.test/v1`,
  enabled: true,
  models: models.map((modelId) => ({ id: modelId })),
});

describe('toggleModelFavorite', () => {
  it('新收藏追加到末尾，保持用户点星的顺序', () => {
    const first = toggleModelFavorite([], { providerId: 'magpie', modelId: 'auto/a' });
    const second = toggleModelFavorite(first, { providerId: 'magpie', modelId: 'gonshi/b' });
    expect(second).toEqual([
      { providerId: 'magpie', modelId: 'auto/a' },
      { providerId: 'magpie', modelId: 'gonshi/b' },
    ]);
  });

  it('再点一次取消，只删这一条', () => {
    const list = [
      { providerId: 'magpie', modelId: 'auto/a' },
      { providerId: 'magpie', modelId: 'auto/b' },
    ];
    expect(toggleModelFavorite(list, { providerId: 'magpie', modelId: 'auto/a' })).toEqual([
      { providerId: 'magpie', modelId: 'auto/b' },
    ]);
  });

  it('同名模型来自不同条目时互不影响', () => {
    // 两个网关都挂着 auto/gpt-6.2-sol：收藏一个不该点亮另一个
    const list = toggleModelFavorite([], { providerId: 'a', modelId: 'auto/gpt-6.2-sol' });
    expect(isSameModelRef(list[0], { providerId: 'b', modelId: 'auto/gpt-6.2-sol' })).toBe(false);
    expect(
      toggleModelFavorite(list, { providerId: 'b', modelId: 'auto/gpt-6.2-sol' })
    ).toHaveLength(2);
  });

  it('取消不存在的收藏是空操作，不产生重复项', () => {
    const list = [{ providerId: 'a', modelId: 'x' }];
    expect(toggleModelFavorite(list, { providerId: 'a', modelId: 'x' })).toEqual([]);
    expect(toggleModelFavorite([], { providerId: 'a', modelId: 'x' })).toHaveLength(1);
  });
});

describe('resolveFavoriteRows', () => {
  const providers = [provider('magpie', ['auto/a', 'gonshi/b']), provider('local', ['m'])];

  it('按引用解析出 provider 与模型', () => {
    const rows = resolveFavoriteRows(
      [
        { providerId: 'magpie', modelId: 'auto/a' },
        { providerId: 'local', modelId: 'm' },
      ],
      providers
    );
    expect(rows.map((row) => `${row.provider.id}/${row.model.id}`)).toEqual([
      'magpie/auto/a',
      'local/m',
    ]);
  });

  it('条目或模型已被删掉的收藏跳过，不画空行', () => {
    const rows = resolveFavoriteRows(
      [
        { providerId: 'gone', modelId: 'auto/a' },
        { providerId: 'magpie', modelId: 'deleted' },
        { providerId: 'magpie', modelId: 'auto/a' },
      ],
      providers
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.model.id).toBe('auto/a');
  });

  it('被关闭的模型不出现（关掉它就是因为不想再看到）', () => {
    const withDisabled: ModelProvider[] = [
      { ...provider('magpie', ['auto/a']), models: [{ id: 'auto/a', enabled: false }] },
    ];
    expect(
      resolveFavoriteRows([{ providerId: 'magpie', modelId: 'auto/a' }], withDisabled)
    ).toEqual([]);
  });
});

describe('pruneFavoriteModels', () => {
  it('删掉条目时一并清掉它的收藏，别的条目不动', () => {
    const providers = [provider('magpie', ['auto/a'])];
    expect(
      pruneFavoriteModels(
        [
          { providerId: 'magpie', modelId: 'auto/a' },
          { providerId: 'gone', modelId: 'x' },
        ],
        providers
      )
    ).toEqual([{ providerId: 'magpie', modelId: 'auto/a' }]);
  });
});

describe('normalizeFavoriteModels', () => {
  it('settings.json 被手改坏时退回空清单，而不是让浮层崩掉', () => {
    expect(normalizeFavoriteModels(undefined)).toEqual([]);
    expect(normalizeFavoriteModels('magpie')).toEqual([]);
    expect(normalizeFavoriteModels([null, 1, 'x', []])).toEqual([]);
    expect(normalizeFavoriteModels([{ providerId: 'magpie' }, { modelId: 'x' }])).toEqual([]);
  });

  it('剔掉空 id 并按引用去重，其余保持原顺序', () => {
    expect(
      normalizeFavoriteModels([
        { providerId: 'magpie', modelId: 'auto/a' },
        { providerId: '', modelId: 'auto/b' },
        { providerId: 'magpie', modelId: 'auto/a' },
        { providerId: 'local', modelId: 'm' },
      ])
    ).toEqual([
      { providerId: 'magpie', modelId: 'auto/a' },
      { providerId: 'local', modelId: 'm' },
    ]);
  });
});
