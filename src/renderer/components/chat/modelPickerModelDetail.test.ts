import type { ModelEntry, ModelMeta, ModelProvider } from '@shared/types';
import { describe, expect, it } from 'vitest';
import { canRefreshProviderModels, modelDetailFacts } from './modelPickerModelDetail';

const provider = (overrides: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'magpie',
  name: 'Magpie',
  api: 'openai-completions',
  apiKey: 'magpie',
  baseUrl: 'http://127.0.0.1:3425/v1',
  enabled: true,
  models: [],
  ...overrides,
});

const meta = (overrides: Partial<ModelMeta> = {}): ModelMeta => ({
  modelId: 'auto/x',
  source: 'catalog',
  ...overrides,
});

describe('canRefreshProviderModels', () => {
  it('有端点与密钥的 API-key 条目可以重新拉清单', () => {
    expect(canRefreshProviderModels(provider())).toBe(true);
  });

  it('订阅账号没有可拉的端点：清单由 Main 下发，浮层不假装能刷新', () => {
    expect(canRefreshProviderModels(provider({ apiKey: '', oauthAccountKey: 'anthropic' }))).toBe(
      false
    );
  });

  it('没有密钥 / 没有条目时不画刷新', () => {
    expect(canRefreshProviderModels(provider({ apiKey: '  ' }))).toBe(false);
    expect(canRefreshProviderModels(undefined)).toBe(false);
  });
});

describe('modelDetailFacts', () => {
  const model: ModelEntry = { id: 'auto/x', label: 'X' };

  it('订阅条目按 Main 下发的 meta 取值（窗口 / 档位 / 输入模态）', () => {
    const facts = modelDetailFacts({
      provider: provider({ apiKey: '', oauthAccountKey: 'anthropic' }),
      model,
      meta: meta({
        contextWindow: 200_000,
        maxTokens: 64_000,
        reasoning: true,
        thinkingLevels: ['low', 'medium', 'high'],
        input: ['text', 'image'],
      }),
    });
    expect(facts).toEqual({
      contextWindow: 200_000,
      maxTokens: 64_000,
      reasoning: true,
      thinkingLevels: ['low', 'medium', 'high'],
      inputModalities: ['text', 'image'],
    });
  });

  it('API-key 条目：行覆盖优先于 catalog，与行内窗口值同一套分层', () => {
    const facts = modelDetailFacts({
      provider: provider(),
      model: { id: 'auto/x', contextWindow: 128_000, maxTokens: 8_000 },
      meta: meta({ contextWindow: 1_000_000, maxTokens: 64_000 }),
    });
    expect(facts.contextWindow).toBe(128_000);
    expect(facts.maxTokens).toBe(8_000);
  });

  it('视觉能力：行覆盖优先，其次 catalog 声明', () => {
    const overridden = modelDetailFacts({
      provider: provider(),
      model: { id: 'auto/x', vision: false },
      meta: meta({ input: ['text', 'image'] }),
    });
    expect(overridden.inputModalities).toEqual(['text']);

    const fromCatalog = modelDetailFacts({
      provider: provider(),
      model,
      meta: meta({ input: ['text', 'image'] }),
    });
    expect(fromCatalog.inputModalities).toEqual(['text', 'image']);
  });

  it('未知就说未知：不编造窗口、不把「未知」画成「只能文本」', () => {
    const facts = modelDetailFacts({
      provider: provider(),
      model,
      meta: { modelId: 'auto/x', source: 'unknown' },
    });
    expect(facts.contextWindow).toBeUndefined();
    expect(facts.maxTokens).toBeUndefined();
    expect(facts.inputModalities).toBeUndefined();
  });
});
