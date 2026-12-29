// @vitest-environment happy-dom
import type { ModelProvider } from '@shared/types';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  favorites: [] as Array<{ providerId: string; modelId: string }>,
  toggledFavorites: [] as Array<{ providerId: string; modelId: string }>,
  updatedProviders: [] as Array<{ id: string; updates: Record<string, unknown> }>,
  listModels: null as null | ((config: unknown) => unknown),
  // 必须恒定引用：ModelMetaBridge 的 effect 依赖它，新对象会导致无限重渲染
  meta: {},
}));

vi.mock('@/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

vi.mock('@/stores/modelMeta', () => ({
  useModelMeta: () => harness.meta,
}));

vi.mock('@/hooks/useAccountUsage', () => ({
  prefetchAccountUsage: () => {},
  useCachedAccountUsage: () => undefined,
}));

vi.mock('./ThinkingLevelSlider', () => ({
  ThinkingLevelSlider: () => <i data-slider="true" />,
}));

// 行与轨道项都包一层 div：真实点击会从内层按钮冒泡上来，正好用来验「点星标不该选中模型」
vi.mock('@/components/ui/menu', () => {
  const Wrap = ({ children }: { children?: import('react').ReactNode }) => <div>{children}</div>;
  const MenuItem = ({
    children,
    onClick,
    ...rest
  }: {
    children?: import('react').ReactNode;
    onClick?: () => void;
    [key: `data-${string}`]: unknown;
  }) => {
    const data = Object.fromEntries(
      Object.entries(rest).filter(([key]) => key.startsWith('data-'))
    );
    return (
      <div
        role="menuitem"
        tabIndex={0}
        onClick={onClick}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') onClick?.();
        }}
        {...data}
      >
        {children}
      </div>
    );
  };
  return {
    Menu: Wrap,
    MenuGroup: Wrap,
    MenuGroupLabel: Wrap,
    MenuItem,
    MenuPopup: Wrap,
    MenuSub: Wrap,
    MenuSubPopup: Wrap,
    MenuSubTrigger: Wrap,
    MenuTrigger: ({
      children,
      title,
    }: {
      children?: import('react').ReactNode;
      title?: string;
    }) => (
      <button type="button" title={title}>
        {children}
      </button>
    ),
  };
});

vi.mock('@/stores/settings', () => {
  const state = {
    get favoriteModels() {
      return harness.favorites;
    },
    toggleFavoriteModel: (ref: { providerId: string; modelId: string }) => {
      harness.toggledFavorites.push(ref);
      const exists = harness.favorites.some(
        (item) => item.providerId === ref.providerId && item.modelId === ref.modelId
      );
      harness.favorites = exists
        ? harness.favorites.filter(
            (item) => !(item.providerId === ref.providerId && item.modelId === ref.modelId)
          )
        : [...harness.favorites, ref];
    },
    updateProvider: (id: string, updates: Record<string, unknown>) => {
      harness.updatedProviders.push({ id, updates });
    },
  };
  const useSettingsStore = <T,>(selector: (value: typeof state) => T): T => selector(state);
  useSettingsStore.getState = () => state;
  return { useSettingsStore };
});

import { ModelPicker } from './ModelPicker';

const provider = (overrides: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'api',
  name: 'API entry',
  api: 'openai-completions',
  apiKey: 'secret',
  baseUrl: 'https://example.test/v1',
  enabled: true,
  models: [{ id: 'model', label: 'Chosen model' }],
  ...overrides,
});

const props = {
  providers: [provider()],
  providerId: 'api',
  modelId: 'model',
  reasoningEnabled: true,
  thinkingLevel: 'medium' as const,
  onSelect: vi.fn(),
  onReasoningChange: vi.fn(),
  onThinkingChange: vi.fn(),
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  harness.favorites = [];
  harness.toggledFavorites = [];
  harness.updatedProviders = [];
  harness.listModels = async () => ({
    ok: true,
    models: [{ id: 'model' }, { id: 'fresh-model' }],
  });
  vi.stubGlobal('electronAPI', {
    providers: {
      listOauth: async () => [],
      listModels: (config: unknown) => harness.listModels?.(config),
    },
  });
  props.onSelect.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(element: React.ReactElement) {
  await act(async () => root.render(element));
}

function button(label: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`button not found: ${label}`);
  return found;
}

describe('模型浮层的行内操作', () => {
  it('Magpie 已选 GPT 有独立的闪电与 Fast 开关，开关不换模型也不改推理', async () => {
    const modelId = 'gonshi/gpt-6.3-astra';
    const onFastModeChange = vi.fn();
    const options = {
      ...props,
      providers: [provider({ api: 'openai-responses', models: [{ id: modelId }] })],
      modelId,
      onFastModeChange,
      thinkingLevel: 'max' as const,
    };
    await render(<ModelPicker {...options} />);
    const bolt = container.querySelector<HTMLButtonElement>(
      'button[aria-pressed][aria-label="Fast mode"]'
    );
    expect(bolt?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => bolt?.click());
    expect(onFastModeChange).toHaveBeenCalledWith(true);
    await render(<ModelPicker {...options} fastMode />);
    expect(bolt?.getAttribute('aria-pressed')).toBe('true');
    const control = container.querySelector<HTMLElement>('[role="switch"][aria-label="Fast mode"]');
    expect(control?.getAttribute('aria-checked')).toBe('true');
    await act(async () => control?.click());
    expect(onFastModeChange.mock.calls.map(([enabled]) => enabled)).toEqual([true, false]);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onReasoningChange).not.toHaveBeenCalled();
    expect(props.onThinkingChange).not.toHaveBeenCalled();
    await render(<ModelPicker {...options} reasoningEnabled={false} />);
    expect(bolt?.isConnected).toBe(true);
  });

  it('按网关声明和 Codex 账号判断 Fast，其他协议、普通模型和设置选择器不显示闪电', async () => {
    const id = 'gpt-6.3-astra';
    for (const [entry, visible] of [
      [provider({ models: [{ id: 'alias', supportsFast: true }] }), true],
      [provider({ models: [{ id, supportsFast: false }] }), false],
      [provider({ models: [{ id: 'auto/deepseek-v4.1-flash' }] }), false],
      [provider({ models: [{ id }], oauthAccountKey: 'openai-codex#2' }), true],
      [provider({ models: [{ id }], oauthAccountKey: 'anthropic' }), false],
      [provider({ models: [{ id }], api: 'anthropic-messages' }), false],
    ] as const) {
      await render(
        <ModelPicker
          {...props}
          providers={[entry]}
          modelId={entry.models[0].id}
          onFastModeChange={vi.fn()}
        />
      );
      expect(Boolean(container.querySelector('[aria-label="Fast mode"]')), entry.models[0].id).toBe(
        visible
      );
    }
    await render(
      <ModelPicker {...props} providers={[provider({ models: [{ id }] })]} modelId={id} />
    );
    expect(container.querySelector('[aria-label="Fast mode"]')).toBeNull();
  });

  it('点星标只切换收藏，不当成选中该模型', async () => {
    await render(<ModelPicker {...props} />);
    await act(async () => button('Add to favorites').click());

    expect(harness.toggledFavorites).toEqual([{ providerId: 'api', modelId: 'model' }]);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('把收藏行从收藏轨里列出来（跨条目）', async () => {
    const gateway = provider({
      id: 'gateway',
      name: 'Magpie',
      models: [{ id: 'auto/x', label: 'Starred model' }],
    });
    harness.favorites = [{ providerId: 'gateway', modelId: 'auto/x' }];
    await render(<ModelPicker {...props} providers={[provider(), gateway]} />);

    const favoritesTab = container.querySelector<HTMLElement>(
      '[data-model-picker-rail="favorites"]'
    );
    expect(favoritesTab).not.toBeNull();
    await act(async () => favoritesTab?.click());

    expect(container.textContent).toContain('Starred model');
    // 收藏行的星标已经是「已收藏」状态
    expect(button('Remove from favorites').getAttribute('aria-pressed')).toBe('true');
  });

  it('刷新拉回新清单并写回该条目，用户改过的字段交给 merge 保留', async () => {
    await render(<ModelPicker {...props} />);
    await act(async () => button('Refresh models').click());

    expect(harness.updatedProviders).toHaveLength(1);
    expect(harness.updatedProviders[0]?.id).toBe('api');
    const models = harness.updatedProviders[0]?.updates.models as Array<{ id: string }>;
    expect(models.map((model) => model.id)).toEqual(['model', 'fresh-model']);
  });
});
