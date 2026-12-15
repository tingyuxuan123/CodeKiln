// @vitest-environment happy-dom
import type { ListModelsResult, ModelEntry, ModelProvider } from '@shared/types';
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PresetProvidersSection } from './PresetProvidersSection';

const h = vi.hoisted(() => ({
  state: {
    providers: [] as ModelProvider[],
    addProviders: vi.fn(),
    updateProvider: vi.fn(),
  },
  listModels: vi.fn(),
}));

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, token) => String(params?.[token] ?? token)),
  }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: Object.assign(
    (selector: (state: typeof h.state) => unknown) => selector(h.state),
    { getState: () => h.state }
  ),
}));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, disabled, onClick, ...rest }: ComponentProps<'button'>) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>
      {children}
    </button>
  ),
}));
vi.mock('@/components/ui/badge', () => ({
  Badge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock('@/components/ui/switch', () => ({
  Switch: ({
    checked,
    onCheckedChange,
    ...rest
  }: ComponentProps<'button'> & {
    checked?: boolean;
    onCheckedChange?: (next: boolean) => void;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange?.(!checked)}
      {...rest}
    />
  ),
}));
vi.mock('@/components/ui/toast', () => ({ addToast: vi.fn() }));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open?: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
vi.mock('@/components/ui/field', () => ({
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldLabel: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock('@/components/ui/input', () => ({
  Input: (props: ComponentProps<'input'>) => <input {...props} />,
}));

let root: Root;
let container: HTMLDivElement;

const MAGPIE_BASE = 'http://127.0.0.1:3425/v1';

function magpieProvider(overrides: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: 'preset-magpie',
    name: 'Magpie',
    api: 'openai-completions',
    apiKey: 'magpie',
    baseUrl: MAGPIE_BASE,
    enabled: true,
    catalogId: 'magpie',
    models: [{ id: 'auto/deepseek-v4.1-flash', enabled: true }],
    ...overrides,
  };
}

function ok(models: Array<{ id: string }>): ListModelsResult {
  return { ok: true, models };
}

function buttons() {
  return [...container.querySelectorAll('button')];
}

function buttonByText(text: string) {
  return buttons().find((button) => button.textContent?.trim() === text);
}

async function render() {
  await act(async () => root.render(<PresetProvidersSection />));
}

async function click(element: HTMLElement | undefined) {
  if (!element) throw new Error('element not found');
  await act(async () => element.click());
}

beforeEach(() => {
  vi.resetAllMocks();
  h.state.providers = [];
  h.state.updateProvider.mockImplementation((id: string, patch: Partial<ModelProvider>) => {
    h.state.providers = h.state.providers.map((item) =>
      item.id === id ? { ...item, ...patch } : item
    );
  });
  h.state.addProviders.mockImplementation((incoming: ModelProvider[]) => {
    h.state.providers = [...h.state.providers, ...incoming];
    return incoming.length;
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { providers: { listModels: h.listModels } },
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('预设服务商：启用', () => {
  it('未启用时显示「启用」按钮与默认地址', async () => {
    await render();
    expect(buttonByText('Enable')).toBeDefined();
    expect(container.textContent).toContain(MAGPIE_BASE);
  });

  it('拉取成功才落盘，条目带 catalogId、内置密钥与模型', async () => {
    h.listModels.mockResolvedValue(ok([{ id: 'a' }, { id: 'b' }]));
    await render();
    await click(buttonByText('Enable'));

    expect(h.listModels).toHaveBeenCalledWith({
      api: 'openai-completions',
      apiKey: 'magpie',
      baseUrl: MAGPIE_BASE,
    });
    expect(h.state.addProviders).toHaveBeenCalledTimes(1);
    const [incoming] = h.state.addProviders.mock.calls[0] as [ModelProvider[]];
    expect(incoming).toHaveLength(1);
    expect(incoming[0]).toMatchObject({
      catalogId: 'magpie',
      apiKey: 'magpie',
      baseUrl: MAGPIE_BASE,
      enabled: true,
    });
    expect(incoming[0].models.map((model: ModelEntry) => model.id)).toEqual(['a', 'b']);
  });

  it('拉取失败不落盘，并给出「本机服务未就绪」提示', async () => {
    h.listModels.mockResolvedValue({ ok: false, models: [], error: 'ECONNREFUSED' });
    await render();
    await click(buttonByText('Enable'));

    expect(h.state.addProviders).not.toHaveBeenCalled();
    expect(h.state.updateProvider).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Could not reach the local service');
  });

  it('返回 200 但清单为空同样不落盘 —— 空壳条目没有意义', async () => {
    h.listModels.mockResolvedValue(ok([]));
    await render();
    await click(buttonByText('Enable'));

    expect(h.state.addProviders).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Could not reach the local service');
  });

  it('已存在同端点同密钥的手动条目时复用它，不新增第二条', async () => {
    // 手动加的条目没有 catalogId，vendorOf 会分到 local 桶，applyIncomingProviders 合并不了
    h.state.providers = [
      magpieProvider({ id: 'manual-row', catalogId: undefined, enabled: false, models: [] }),
    ];
    h.listModels.mockResolvedValue(ok([{ id: 'a' }]));
    await render();
    // 该行仍按「未启用」渲染：catalogId 未标
    await click(buttonByText('Enable'));

    expect(h.state.addProviders).not.toHaveBeenCalled();
    expect(h.state.updateProvider).toHaveBeenCalledWith('manual-row', {
      catalogId: 'magpie',
      enabled: true,
      models: [{ id: 'a', enabled: true }],
    });
  });

  it('所有预设均已配置时隐藏区块，避免与「已配置提供商」重复展示', async () => {
    h.state.providers = [magpieProvider({ enabled: true })];
    await render();
    expect(container.querySelector('[data-settings-row="providers.presets"]')).toBeNull();
    expect(container.textContent).toBe('');

    // 即使在「已配置提供商」里暂时关闭开关，它仍属于已配置条目，不回退到预设发现区
    h.state.providers = [magpieProvider({ enabled: false })];
    await render();
    expect(container.querySelector('[data-settings-row="providers.presets"]')).toBeNull();
  });
});
