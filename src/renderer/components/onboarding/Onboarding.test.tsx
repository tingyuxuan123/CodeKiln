// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Onboarding } from './Onboarding';

const setOnboarded = vi.fn();
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useOverlayGuard', () => ({ useOverlayGuard: () => {} }));
vi.mock('@/stores/modelDirectory/useProviders', () => ({ useMaterializedProviders: () => [] }));
vi.mock('@/stores/oauthCredentials', () => ({
  useOauthCredentialStore: (select: (s: object) => unknown) => select({ snapshot: {} }),
  oauthCredentialContext: () => ({}),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (s: object) => unknown) =>
    select({
      setOnboarded,
      virtualModels: [],
      skills: [],
      mcpServers: [],
      instructions: [],
      presets: [],
      defaultModel: null,
    }),
}));
vi.mock('../settings/AgentTypesSettings', () => ({ AgentTypeList: () => null }));
vi.mock('../settings/LocalAssetImportDialog', () => ({
  LocalAssetImportDialog: ({ kind }: { kind: string }) => <div role="dialog">Import {kind}</div>,
}));
vi.mock('../settings/LocalImportDialog', () => ({
  LocalImportDialog: ({ open }: { open: boolean }) => open && <div role="dialog">Local apps</div>,
}));
vi.mock('../settings/ProviderSetupWizard', () => ({
  ProviderSetupWizard: ({ open }: { open: boolean }) =>
    open && <div role="dialog">Provider setup</div>,
}));

let root: Root;
let container: HTMLDivElement;
let trigger: HTMLButtonElement;
beforeEach(() => {
  setOnboarded.mockClear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  trigger = document.createElement('button');
  trigger.textContent = 'underlying';
  container = document.createElement('div');
  document.body.append(trigger, container);
  trigger.focus();
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  trigger.remove();
  vi.unstubAllGlobals();
});

function button(name: string) {
  const target = [...container.querySelectorAll('button')].find(
    (el) => (el.getAttribute('aria-label') ?? el.textContent) === name
  );
  if (!target) throw new Error(`Missing button: ${name}`);
  return target;
}

async function click(name: string) {
  await act(async () => button(name).click());
}

function checkbox(name: string) {
  const target = container.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${name}"]`);
  if (!target) throw new Error(`Missing checkbox: ${name}`);
  return target;
}

const heading = () => container.querySelector('h2')?.textContent;

function expectProgress(current: number, total: number) {
  const bar = container.querySelector('[role="progressbar"]');
  expect(bar?.getAttribute('aria-valuenow')).toBe(String(current));
  expect(bar?.getAttribute('aria-valuemax')).toBe(String(total));
}

it('names a modal dialog, loops Tab in both directions, blocks background focus and restores focus', async () => {
  await act(async () => root.render(<Onboarding />));
  const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.getAttribute('aria-modal')).toBe('true');
  expect(dialog?.getAttribute('aria-label')).toBe('Welcome to CodeKiln');
  const start = button('Start setup');
  const later = button('Set up later');
  expect(document.activeElement).toBe(start);
  later.focus();
  await act(async () =>
    later.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    )
  );
  expect(document.activeElement).toBe(start);
  await act(async () =>
    start.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    )
  );
  expect(document.activeElement).toBe(later);
  trigger.focus();
  expect(dialog?.contains(document.activeElement)).toBe(true);
  // AgentTypeList also opens its own existing portalled Dialog, outside Onboarding state.
  const nested = document.createElement('div');
  nested.setAttribute('role', 'dialog');
  nested.setAttribute('aria-modal', 'true');
  const nestedButton = document.createElement('button');
  nested.append(nestedButton);
  document.body.append(nested);
  try {
    nestedButton.focus();
    expect(document.activeElement).toBe(nestedButton);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    nestedButton.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
  } finally {
    nested.remove();
  }
  await act(async () => root.render(null));
  expect(document.activeElement).toBe(trigger);
});

it('从欢迎页进入五项选择，默认按原顺序配置，不包含会话预设', async () => {
  await act(async () => root.render(<Onboarding />));
  expect(heading()).toBe('Welcome to CodeKiln');
  expect(container.textContent).not.toContain('Back');
  expect(container.textContent).not.toContain('Ask CodeKiln');
  await click('Start setup');
  expect(heading()).toBe('Choose what to set up');
  expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(5);
  expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  const steps = ['Model Providers', 'Skills', 'MCP Servers', 'Instruction Files', 'Agent types'];
  for (const [index, title] of steps.entries()) {
    await click('Next');
    expect(heading()).toBe(title);
    expectProgress(index + 3, 8);
  }
  await click('Skip');
  expect(heading()).toBe('All set');
  expectProgress(8, 8);
  expect(setOnboarded).not.toHaveBeenCalled();
  await click('Open workbench');
  expect(setOnboarded).toHaveBeenCalledWith(true);
});

it('逆序勾选仍按原顺序前进，返回时保存选择，改选后同步更新进度和跳过路径', async () => {
  await act(async () => root.render(<Onboarding />));
  await click('Start setup');
  await click('Deselect all');
  await act(async () => checkbox('Instruction Files').click());
  await act(async () => checkbox('Skills').click());
  await click('Next');
  expect(heading()).toBe('Skills');
  expectProgress(3, 5);
  await click('Skip');
  expect(heading()).toBe('Instruction Files');
  await click('Back');
  expect(heading()).toBe('Skills');
  await click('Back');
  await click('Back');
  expect(heading()).toBe('Welcome to CodeKiln');
  await click('Start setup');
  expect(checkbox('Skills').getAttribute('aria-checked')).toBe('true');
  expect(checkbox('Model Providers').getAttribute('aria-checked')).toBe('false');
  await act(async () => checkbox('Skills').click());
  await click('Next');
  expect(heading()).toBe('Instruction Files');
  expectProgress(3, 4);
  await click('Next');
  expect(heading()).toBe('All set');
  await click('Back');
  expect(heading()).toBe('Instruction Files');
  await click('Scan and import');
  expect(container.textContent).toContain('Import instruction');
  expect(setOnboarded).not.toHaveBeenCalled();
});

it.each(['Set up later', 'Close', 'Open workbench'])(
  '%s 直接结束，不打开导入弹窗',
  async (label) => {
    await act(async () => root.render(<Onboarding />));
    if (label !== 'Set up later') await click('Start setup');
    if (label === 'Open workbench') {
      await click('Deselect all');
      await click('Select all');
      expect(container.querySelectorAll('[aria-checked="true"]')).toHaveLength(5);
      await click('Deselect all');
      expectProgress(2, 2);
    }
    await click(label);
    expect(setOnboarded).toHaveBeenCalledExactlyOnceWith(true);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  }
);

it.each([
  ['Add model or provider', 'Provider setup'],
  ['Import from local apps', 'Local apps'],
])('模型中心保留独立的 %s 入口，只有主动点击才打开', async (label, dialog) => {
  await act(async () => root.render(<Onboarding />));
  await click('Start setup');
  await click('Next');
  expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await click(label);
  expect(container.textContent).toContain(dialog);
  expect(setOnboarded).not.toHaveBeenCalled();
});
