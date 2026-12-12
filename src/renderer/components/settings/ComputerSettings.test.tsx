// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ComputerSettings } from './ComputerSettings';

const state = vi.hoisted(() => ({
  disabledBuiltinTools: ['computer'],
  toggleBuiltinTool: vi.fn(),
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (s: typeof state) => unknown) => select(state),
}));
afterEach(() => vi.unstubAllGlobals());

it('keeps revocation available when off and distinguishes unavailable, unknown and granted permissions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const computer = {
    capabilities: vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'offline' })
      .mockResolvedValue({
        ok: true,
        capabilities: { platform: 'darwin', capturePermission: 'granted', axPermission: 'unknown' },
      }),
    allowedApps: vi.fn(async () => [
      {
        bundleId: 'demo.app',
        name: 'Example App',
        path: '/Applications/Example.app',
        grantedAt: 1,
      },
    ]),
    revokeApp: vi.fn(async () => ({ ok: false })),
    openPermissions: vi.fn(),
  };
  vi.stubGlobal('electronAPI', { env: { platform: 'darwin' }, computer });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const click = async (text: string) =>
    act(async () => {
      [...container.querySelectorAll('button')].find((b) => b.textContent === text)!.click();
    });
  try {
    await act(async () => root.render(<ComputerSettings />));
    expect(computer.capabilities).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Example App');
    await click('Revoke');
    expect(container.textContent).toContain('Could not revoke app access.');
    expect(container.textContent).toContain('Example App');
    state.disabledBuiltinTools = [];
    await act(async () => root.render(<ComputerSettings />));
    expect(container.textContent).toContain('Unable to check system permissions.');
    await click('Retry');
    expect(container.textContent).toContain('Permission granted');
    expect(container.textContent).toContain('Status unknown');
    expect(container.textContent).not.toContain('Not granted');
    expect(computer.openPermissions).not.toHaveBeenCalled();
    expect(state.toggleBuiltinTool).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
