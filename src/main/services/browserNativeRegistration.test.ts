import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  CODEKILN_BROWSER_EXTENSION_ID,
  NATIVE_BROWSER_HOST_NAME,
  nativeBrowserEndpointPath,
  registerBrowserNativeHost,
} from './browserNativeRegistration';

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('registers only the fixed ID of the bundled extension and removes its old pairing page', () => {
  const manifest = JSON.parse(readFileSync('resources/browser-extension/manifest.json', 'utf8'));
  const hex = createHash('sha256')
    .update(Buffer.from(manifest.key, 'base64'))
    .digest('hex')
    .slice(0, 32);
  const id = Array.from(hex, (digit) => 'abcdefghijklmnop'[Number.parseInt(digit, 16)]).join('');
  expect(id).toBe(CODEKILN_BROWSER_EXTENSION_ID);
  expect(manifest.permissions).toContain('nativeMessaging');
  expect(manifest.options_ui).toBeUndefined();
  expect(manifest.permissions).not.toContain('storage');
  expect(readFileSync('resources/browser-extension/background.js', 'utf8')).toContain(
    `'${NATIVE_BROWSER_HOST_NAME}'`
  );
});

it('uses the same app-data discovery path as the desktop native host', () => {
  const home = resolve('/tmp/private home');
  expect(nativeBrowserEndpointPath('darwin', home, {})).toBe(
    join(home, 'Library', 'Application Support', 'CodeKiln', 'BrowserBridge', 'endpoint.json')
  );
  expect(nativeBrowserEndpointPath('linux', home, { XDG_CONFIG_HOME: '/tmp/cfg' })).toBe(
    join('/tmp/cfg', 'CodeKiln', 'BrowserBridge', 'endpoint.json')
  );
  expect(
    nativeBrowserEndpointPath('win32', 'C:\\Users\\Me', {
      APPDATA: 'C:\\Users\\Me\\AppData\\Roaming',
    })
  ).toBe(
    win32.join('C:\\Users\\Me\\AppData\\Roaming', 'CodeKiln', 'BrowserBridge', 'endpoint.json')
  );
});

it('writes user-level macOS manifests and repairs absolute paths after moving the app', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ck-register-'));
  roots.push(home);
  const chrome = join(home, 'Library', 'Application Support', 'Google', 'Chrome');
  const edge = join(home, 'Library', 'Application Support', 'Microsoft Edge');
  mkdirSync(edge, { recursive: true });
  const installedApp = async (name: string) => {
    const resources = join(home, `${name}.app`, 'Contents', 'Resources');
    const binary = join(resources, 'browser-native-host', 'codekiln-browser-host');
    mkdirSync(join(resources, 'browser-native-host'), { recursive: true });
    writeFileSync(binary, 'executable', { mode: 0o755 });
    await registerBrowserNativeHost({ platform: 'darwin', home, env: {}, resources });
    return binary;
  };
  const first = await installedApp('First');
  const file = (profile: string) =>
    join(profile, 'NativeMessagingHosts', `${NATIVE_BROWSER_HOST_NAME}.json`);
  expect(JSON.parse(readFileSync(file(chrome), 'utf8'))).toMatchObject({
    path: first,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${CODEKILN_BROWSER_EXTENSION_ID}/`],
  });
  expect(readFileSync(file(chrome), 'utf8')).toEqual(readFileSync(file(edge), 'utf8'));
  const second = await installedApp('Moved');
  expect(JSON.parse(readFileSync(file(chrome), 'utf8')).path).toBe(second);
});

it('does not register a missing helper', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ck-register-'));
  roots.push(home);
  const runRegistry = vi.fn();
  await expect(
    registerBrowserNativeHost({ platform: 'win32', home, env: {}, resources: home, runRegistry })
  ).rejects.toThrow();
  expect(runRegistry).not.toHaveBeenCalled();
});
