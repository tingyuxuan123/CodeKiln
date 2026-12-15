// @vitest-environment happy-dom
import type { ListModelsResult, ModelProvider } from '@shared/types';
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProvidersSettings } from './ProvidersSettings';

const h = vi.hoisted(() => ({
  state: {
    providers: [] as ModelProvider[],
    updateProvider: vi.fn(),
    addProviders: vi.fn(),
    removeProvider: vi.fn(),
  },
  listModels: vi.fn(),
  modelMeta: vi.fn(),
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
vi.mock('@/stores/modelDirectory/useProviders', () => ({
  useMaterializedProviders: () => h.state.providers,
}));
vi.mock('@/stores/oauthCredentials', () => ({
  useOauthCredentialStore: (selector: (state: unknown) => unknown) =>
    selector({ snapshot: { revision: 1 } }),
}));
vi.mock('@/hooks/useAccountUsage', () => ({ useCachedAccountUsage: () => null }));
vi.mock('@/components/oauth/OauthCredentialBootstrap', () => ({
  refreshOauthCredentialState: vi.fn(),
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
vi.mock('@/components/chat/ConfirmDialog', () => ({ ConfirmDialog: () => null }));
vi.mock('./DefaultModelPicker', () => ({ DefaultModelPicker: () => null }));
vi.mock('./VirtualModelsSettings', () => ({ VirtualModelsSettings: () => null }));
vi.mock('./TitleSummaryPicker', () => ({ TitleSummaryPicker: () => null }));
vi.mock('./ApprovalReviewerPicker', () => ({ ApprovalReviewerPicker: () => null }));
vi.mock('./SubagentModelsSettings', () => ({ SubagentModelsSettings: () => null }));
vi.mock('./LocalImportDialog', () => ({ LocalImportDialog: () => null }));
vi.mock('./ProviderSetupWizard', () => ({ ProviderSetupWizard: () => null }));
vi.mock('./ProviderEditDialog', () => ({ ProviderEditDialog: () => null }));
vi.mock('./NewSessionBadge', () => ({ NewSessionBadge: () => null }));
vi.mock('./OauthProvidersDialog', () => ({ AccountUsageBlock: () => null }));

let root: Root;
let container: HTMLDivElement;

const MAGPIE_BASE = 'http://127.0.0.1:3425/v1';

function apiProvider(id: string): ModelProvider {
  return {
    id,
    name: id,
    api: 'openai-completions',
    apiKey: `enso-secret:${id}`,
    baseUrl: `https://${id}.example`,
    enabled: true,
    models: [],
  };
}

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

function buttons(scope: ParentNode = container) {
  return [...scope.querySelectorAll('button')];
}

function buttonByText(text: string, scope: ParentNode = container) {
  return buttons(scope).find((button) => button.textContent?.trim() === text);
}

function refreshButton() {
  return buttons().find((button) => button.textContent?.includes('Refresh all models'));
}

async function click(element: HTMLElement | null | undefined) {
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
    value: {
      providers: { listModels: h.listModels, modelMeta: h.modelMeta, listOauth: async () => [] },
    },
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

describe('模型中心批量刷新入口', () => {
  it('没有供应商时头部按钮禁用', async () => {
    await act(async () => root.render(<ProvidersSettings />));
    expect(refreshButton()).toBeDefined();
    expect(refreshButton()?.disabled).toBe(true);
  });

  it('执行中禁用且防重复请求，完成后显示每项结果及成功失败汇总', async () => {
    h.state.providers = [apiProvider('good'), apiProvider('bad')];
    let finish!: (value: ListModelsResult) => void;
    const pending = new Promise<ListModelsResult>((resolve) => {
      finish = resolve;
    });
    h.listModels.mockImplementation(({ apiKey }: { apiKey: string }) =>
      apiKey === 'enso-secret:good'
        ? pending
        : Promise.resolve({ ok: false, models: [], error: 'Denied' })
    );
    await act(async () => root.render(<ProvidersSettings />));
    expect(refreshButton()?.disabled).toBe(false);
    await act(async () => {
      refreshButton()?.click();
      refreshButton()?.click();
    });
    expect(h.listModels).toHaveBeenCalledTimes(2);
    expect(refreshButton()?.disabled).toBe(true);
    expect(container.querySelector('[data-settings-row="providers.bad"]')?.textContent).toContain(
      'Model refresh failed: Denied'
    );
    await act(async () => finish({ ok: true, models: [{ id: 'new' }] }));
    expect(refreshButton()?.disabled).toBe(false);
    expect(container.querySelector('[data-settings-row="providers.good"]')?.textContent).toContain(
      'Fetched 1 models'
    );
    expect(container.textContent).toContain('Model refresh: 1 succeeded, 1 failed, 0 skipped');
  });
});

describe('模型中心：已配置预设服务商合并展示与操作', () => {
  it('已配置的预设服务商归入「已配置提供商」，不与下方预设区重复出现', async () => {
    h.state.providers = [magpieProvider()];
    await act(async () => root.render(<ProvidersSettings />));

    const row = container.querySelector('[data-settings-row="providers.preset-magpie"]');
    expect(row).not.toBeNull();
    expect(container.querySelector('[data-settings-row="providers.presets"]')).toBeNull();
    expect(buttonByText(':3425', row!)).toBeDefined();
    expect(
      buttons(row!).find((b) => b.getAttribute('aria-label') === 'Refresh models')
    ).toBeDefined();
  });

  it('行内刷新预设服务商时同步移除上游缺席模型，且不传落盘的 secret 引用', async () => {
    h.state.providers = [
      magpieProvider({
        apiKey: 'enso-secret:deadbeef',
        models: [
          { id: 'kept', enabled: true },
          { id: 'retired', enabled: true },
        ],
      }),
    ];
    h.listModels.mockResolvedValue(ok([{ id: 'kept' }]));
    await act(async () => root.render(<ProvidersSettings />));

    const row = container.querySelector('[data-settings-row="providers.preset-magpie"]')!;
    await click(buttons(row).find((b) => b.getAttribute('aria-label') === 'Refresh models'));

    expect(h.listModels).toHaveBeenCalledWith({
      api: 'openai-completions',
      apiKey: 'magpie',
      baseUrl: MAGPIE_BASE,
    });
    expect(h.state.updateProvider).toHaveBeenCalledWith('preset-magpie', {
      models: [{ id: 'kept', enabled: true }],
    });
  });

  it('行内刷新预设失败时保留原清单并在该行提示服务未就绪', async () => {
    h.state.providers = [magpieProvider({ models: [{ id: 'kept', enabled: true }] })];
    h.listModels.mockResolvedValue({ ok: false, models: [], error: 'boom' });
    await act(async () => root.render(<ProvidersSettings />));

    const row = container.querySelector('[data-settings-row="providers.preset-magpie"]')!;
    await click(buttons(row).find((b) => b.getAttribute('aria-label') === 'Refresh models'));

    expect(h.state.updateProvider).not.toHaveBeenCalled();
    expect(row.textContent).toContain('Could not reach the local service');
  });

  it('行内开关直接翻转 enabled，不发请求', async () => {
    h.state.providers = [magpieProvider()];
    await act(async () => root.render(<ProvidersSettings />));

    const row = container.querySelector('[data-settings-row="providers.preset-magpie"]')!;
    await click(row.querySelector('[role="switch"]') as HTMLElement);

    expect(h.listModels).not.toHaveBeenCalled();
    expect(h.state.updateProvider).toHaveBeenCalledWith('preset-magpie', { enabled: false });
  });

  it('行内改端口先用内置密钥拉通新地址再连同明文 apiKey 写回，拉不通则不保存', async () => {
    h.state.providers = [
      magpieProvider({
        apiKey: 'enso-secret:deadbeef',
        models: [{ id: 'old', enabled: true }],
      }),
    ];
    h.listModels.mockResolvedValueOnce({ ok: false, models: [], error: 'ECONNREFUSED' });
    await act(async () => root.render(<ProvidersSettings />));

    const row = container.querySelector('[data-settings-row="providers.preset-magpie"]')!;
    await click(buttonByText(':3425', row));

    const setPort = async (value: string) => {
      const input = container.querySelector('input') as HTMLInputElement;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    await setPort('3426');
    await click(buttonByText('Save'));
    expect(h.state.updateProvider).not.toHaveBeenCalled();

    h.listModels.mockResolvedValueOnce(ok([{ id: 'fresh' }]));
    await click(buttonByText('Save'));

    expect(h.listModels).toHaveBeenLastCalledWith({
      api: 'openai-completions',
      apiKey: 'magpie',
      baseUrl: 'http://127.0.0.1:3426/v1',
    });
    expect(h.state.updateProvider).toHaveBeenCalledWith('preset-magpie', {
      baseUrl: 'http://127.0.0.1:3426/v1',
      apiKey: 'magpie',
      models: [{ id: 'fresh', enabled: true }],
    });
  });

  it('单条厂商分组不显示多余的数量角标，多条分组才显示数量', async () => {
    h.state.providers = [
      magpieProvider(),
      { ...apiProvider('oai-1'), baseUrl: 'https://api.openai.com/v1', name: 'OpenAI A' },
      { ...apiProvider('oai-2'), baseUrl: 'https://api.openai.com/v1', name: 'OpenAI B' },
    ];
    await act(async () => root.render(<ProvidersSettings />));

    const magpieGroup = container.querySelector('[data-provider-group="magpie"]');
    const openaiGroup = container.querySelector('[data-provider-group="openai"]');
    expect(magpieGroup?.querySelector('[data-group-count]')).toBeNull();
    expect(openaiGroup?.querySelector('[data-group-count]')?.textContent).toContain('2');
  });
});
