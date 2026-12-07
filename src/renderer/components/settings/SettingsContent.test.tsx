// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsContent } from './SettingsContent';

const h = vi.hoisted(() => ({
  state: {
    disabledBuiltinTools: [] as string[],
    providers: [{ id: 'p-1', name: 'OpenAI Main' }],
    skills: [],
    mcpServers: [],
    instructions: [],
  },
  deepLinkListener: null as ((link: { category: string; rowId: string }) => void) | null,
  lastProvidersTab: undefined as string | undefined,
  lastAppearanceTab: undefined as string | undefined,
}));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (state: typeof h.state) => unknown) => selector(h.state),
}));
vi.mock('./GeneralSettings', () => ({ GeneralSettings: () => <div data-page="general" /> }));
vi.mock('./ChatSettings', () => ({ ChatSettings: () => <div data-page="chat" /> }));
vi.mock('./KeybindingsSettings', () => ({
  KeybindingsSettings: () => <div data-page="shortcuts" />,
}));
vi.mock('./AppearanceSettings', () => ({
  AppearanceSettings: ({ requestedTab }: { requestedTab?: { tab: string } }) => {
    h.lastAppearanceTab = requestedTab?.tab;
    return <div data-page="appearance" data-tab={requestedTab?.tab ?? 'theme'} />;
  },
}));
vi.mock('./ProvidersSettings', () => ({
  ProvidersSettings: ({ requestedTab }: { requestedTab?: { tab: string } }) => {
    h.lastProvidersTab = requestedTab?.tab;
    return <div data-page="providers" data-tab={requestedTab?.tab ?? 'providers'} />;
  },
}));
vi.mock('./InstructionsSettings', () => ({
  InstructionsSettings: () => <div data-page="instructions" />,
}));
vi.mock('./AgentTypesSettings', () => ({
  AgentTypesSettings: () => <div data-page="agents" />,
}));
vi.mock('./BuiltinToolsSettings', () => ({
  BuiltinToolsSettings: ({ focusRowId }: { focusRowId?: string | null }) => (
    <div data-page="tools" data-focus-row={focusRowId ?? ''} />
  ),
}));
vi.mock('./DevicesSettings', () => ({ DevicesSettings: () => <div data-page="phone" /> }));
vi.mock('./SshSettings', () => ({ SshSettings: () => <div data-page="ssh" /> }));
vi.mock('./UsageSettings', () => ({ UsageSettings: () => <div data-page="usage" /> }));
vi.mock('./ResourcesSettings', () => ({
  ResourcesSettings: () => <div data-page="resources" />,
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  h.state.disabledBuiltinTools = [];
  h.deepLinkListener = null;
  h.lastProvidersTab = undefined;
  h.lastAppearanceTab = undefined;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      window: {
        consumeSettingsDeepLink: vi.fn(async () => null),
        onSettingsDeepLink: vi.fn((cb: (link: { category: string; rowId: string }) => void) => {
          h.deepLinkListener = cb;
          return () => {
            h.deepLinkListener = null;
          };
        }),
      },
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('SettingsContent', () => {
  it('renders 4 grouped navigation sections and drops the categories moved to Extensions', async () => {
    await act(async () => root.render(<SettingsContent />));
    const navText = container.querySelector('[data-slot="settings-navigation"]')?.textContent ?? '';
    for (const heading of ['Preferences', 'Models & Agents', 'Remote & Devices', 'Insights']) {
      expect(navText).toContain(heading);
    }
    expect(navText).not.toContain('Extensions');
    for (const moved of ['Skills', 'MCP Servers', 'Claude Code plugins']) {
      expect(navText).not.toContain(moved);
    }
    expect(navText).toContain('Conversations');
    expect(navText).toContain('Instruction Files');
    expect(container.querySelector('[data-page="general"]')).not.toBeNull();
  });

  it('falls back to General when a deep link points at a category that moved to Extensions', async () => {
    await act(async () => root.render(<SettingsContent />));
    await act(async () => {
      h.deepLinkListener?.({ category: 'mcp', rowId: 'mcp.root' });
    });
    expect(container.querySelector('[data-page="general"]')).not.toBeNull();
  });

  it('opens the Extensions page instead of a settings page for moved search hits', async () => {
    const openSettings = vi.fn();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        window: {
          openSettings,
          consumeSettingsDeepLink: vi.fn(async () => null),
          onSettingsDeepLink: vi.fn(() => () => {}),
        },
      },
    });
    await act(async () => root.render(<SettingsContent />));
    const input = container.querySelector('input[type="text"]') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setValue?.call(input, 'MCP Servers');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const hit = [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="settings-search-results"] button'
      ),
    ].find((btn) => btn.getAttribute('data-external') === 'true');
    expect(hit).toBeDefined();
    expect(hit?.textContent).toContain('Open in Extensions');

    await act(async () => {
      hit?.click();
    });
    expect(openSettings).toHaveBeenCalledWith({ category: 'mcp', rowId: 'mcp.root' });
    // 设置窗口保持搜索结果，不做本地跳转。
    expect(container.querySelector('[data-slot="settings-search-results"]')).not.toBeNull();
  });

  it('switches to the matching category and sub-tab on deep link', async () => {
    await act(async () => root.render(<SettingsContent />));
    await act(async () => {
      h.deepLinkListener?.({ category: 'providers', rowId: 'providers.subagentModels' });
    });
    expect(container.querySelector('[data-page="providers"]')?.getAttribute('data-tab')).toBe(
      'routing'
    );

    await act(async () => {
      h.deepLinkListener?.({ category: 'appearance', rowId: 'appearance.chatTypography' });
    });
    expect(container.querySelector('[data-page="appearance"]')?.getAttribute('data-tab')).toBe(
      'typography'
    );

    await act(async () => {
      h.deepLinkListener?.({ category: 'chat', rowId: 'general.smartCompactEnabled' });
    });
    expect(container.querySelector('[data-page="chat"]')).not.toBeNull();
  });

  it('shows right-pane grouped search results with sidebar match counts and jumps on click', async () => {
    await act(async () => root.render(<SettingsContent />));
    const input = container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setValue?.call(input, 'Subagent models');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const results = container.querySelector('[data-slot="settings-search-results"]');
    expect(results).not.toBeNull();
    expect(results?.textContent).toContain('Subagent models');

    const providersNav = [
      ...container.querySelectorAll<HTMLButtonElement>('[data-slot="settings-navigation"] button'),
    ].find((btn) => btn.textContent?.includes('Model Providers'));
    expect(providersNav?.textContent).toContain('1');

    const hit = [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="settings-search-results"] button'
      ),
    ].find((btn) => btn.textContent?.includes('Subagent models'));
    expect(hit).toBeDefined();

    await act(async () => {
      hit?.click();
    });
    expect(container.querySelector('[data-slot="settings-search-results"]')).toBeNull();
    expect(container.querySelector('[data-page="providers"]')?.getAttribute('data-tab')).toBe(
      'routing'
    );
    expect(input.value).toBe('');
  });
});
