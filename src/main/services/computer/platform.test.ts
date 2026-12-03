import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  shell: { openExternal: vi.fn(async () => {}) },
  desktopCapturer: { getSources: vi.fn(async () => []) },
  screen: {
    getAllDisplays: () => [],
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1, height: 1 } }),
  },
  clipboard: { readText: () => '', writeText: () => {} },
  systemPreferences: {
    getMediaAccessStatus: () => 'granted',
    isTrustedAccessibilityClient: () => true,
  },
}));

vi.mock('./axWorkerThread?modulePath', () => ({ default: '/tmp/ax-worker.js' }));

import { MacosDesktopBackend } from './macos';
import { createDesktopBackend, isComputerPlatformSupported } from './platform';
import { SlipwingDesktopBackend } from './slipwingDesktop';
import { UnsupportedDesktopBackend } from './unsupported';

describe('createDesktopBackend', () => {
  it('macOS 与 Windows 可用，其它平台不支持', () => {
    expect(createDesktopBackend('darwin')).toBeInstanceOf(MacosDesktopBackend);
    expect(createDesktopBackend('win32')).toBeInstanceOf(SlipwingDesktopBackend);
    expect(createDesktopBackend('linux')).toBeInstanceOf(UnsupportedDesktopBackend);
    expect(isComputerPlatformSupported('darwin')).toBe(true);
    expect(isComputerPlatformSupported('win32')).toBe(true);
    expect(isComputerPlatformSupported('linux')).toBe(false);
  });

  it('Windows 不在 Slipwing 缺失时退回旧的截图/输入后端', async () => {
    const backend = new SlipwingDesktopBackend(() => undefined);
    expect(await backend.capabilities()).toMatchObject({
      platform: 'win32',
      capture: false,
      input: false,
      ax: false,
    });
    await expect(backend.windows()).rejects.toThrow(/Slipwing/);
  });
});
