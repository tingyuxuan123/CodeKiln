import type { DesktopBackend } from './backend';
import { MacosDesktopBackend } from './macos';
import { SlipwingDesktopBackend } from './slipwingDesktop';
import { loadBundledSlipwing } from './slipwingRuntime';
import { isComputerPlatformSupported } from './support';
import { UnsupportedDesktopBackend } from './unsupported';

export { isComputerPlatformSupported } from './support';

export function createDesktopBackend(platform: string = process.platform): DesktopBackend {
  if (!isComputerPlatformSupported(platform)) return new UnsupportedDesktopBackend(platform);
  return platform === 'darwin'
    ? new MacosDesktopBackend()
    : new SlipwingDesktopBackend(loadBundledSlipwing());
}
