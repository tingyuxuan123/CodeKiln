import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanupRetiredBrowserRegistration } from './retiredBrowserRegistration';

const hostName = 'com.j3n5en.codekiln.browser';
const manifestName = `${hostName}.json`;
const legacyOrigin = 'chrome-extension://llmehoinhaoiflphodhnnmhnmnponnei/';
const roots: string[] = [];

function temporaryHome() {
  const home = mkdtempSync(join(tmpdir(), 'ck-retire-browser-'));
  roots.push(home);
  return home;
}

function put(path: string, value: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

function manifest(path: string, origin = legacyOrigin) {
  return JSON.stringify({
    name: hostName,
    description: 'CodeKiln browser bridge',
    path,
    type: 'stdio',
    allowed_origins: [origin],
  });
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('macOS 重复清理只移除旧宿主注册和端点，不碰其他浏览器文件', async () => {
  const home = temporaryHome();
  const config = join(home, 'Library', 'Application Support');
  const chrome = join(config, 'Google', 'Chrome');
  const owned = join(chrome, 'NativeMessagingHosts', manifestName);
  const other = join(config, 'Microsoft Edge', 'NativeMessagingHosts', manifestName);
  const cookies = join(chrome, 'Default', 'Cookies');
  const endpoint = join(config, 'CodeKiln', 'BrowserBridge', 'endpoint.json');
  const binary = join(
    home,
    'Old.app',
    'Contents',
    'Resources',
    'browser-native-host',
    'codekiln-browser-host'
  );
  put(owned, manifest(binary));
  put(other, manifest(binary, 'chrome-extension://another/'));
  put(cookies, 'browser-owned');
  const socket = join(home, 'ck-b-abc123', 's');
  put(socket, 'not a cleanup target');
  put(endpoint, JSON.stringify({ socket }));

  for (let i = 0; i < 2; i++) {
    await cleanupRetiredBrowserRegistration({ platform: 'darwin', home, env: {} });
    expect(existsSync(owned)).toBe(false);
    expect(existsSync(endpoint)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(cookies)).toBe(true);
    expect(existsSync(socket)).toBe(true);
  }
});

it('Linux 清理旧宿主副本，不沿浏览器注册目录的链接删除文件', async () => {
  const home = temporaryHome();
  const config = join(home, 'xdg');
  const staging = join(config, 'CodeKiln', 'BrowserHost');
  const binary = join(staging, 'codekiln-browser-host-0123456789abcdef01234567');
  const other = join(staging, 'unrelated.txt');
  const owned = join(config, 'google-chrome', 'NativeMessagingHosts', manifestName);
  const outside = join(home, 'elsewhere', manifestName);
  const chromium = join(config, 'chromium');
  put(binary, 'old native host');
  put(other, 'do not delete');
  put(owned, manifest(binary));
  put(outside, manifest(binary));
  mkdirSync(chromium, { recursive: true });
  symlinkSync(dirname(outside), join(chromium, 'NativeMessagingHosts'), 'junction');

  await cleanupRetiredBrowserRegistration({
    platform: 'linux',
    home,
    env: { XDG_CONFIG_HOME: config },
  });

  expect(existsSync(owned)).toBe(false);
  expect(existsSync(binary)).toBe(false);
  expect(existsSync(other)).toBe(true);
  expect(existsSync(outside)).toBe(true);
});

it('Windows 只注销指向旧宿主清单的 HKCU 默认值，并清理应用暂存文件', async () => {
  const home = temporaryHome();
  const APPDATA = join(home, 'Roaming');
  const LOCALAPPDATA = join(home, 'Local');
  const staging = join(LOCALAPPDATA, 'CodeKiln', 'BrowserHost');
  const binary = join(staging, 'codekiln-browser-host-0123456789abcdef01234567.exe');
  const owned = join(staging, manifestName);
  const endpoint = join(APPDATA, 'CodeKiln', 'BrowserBridge', 'endpoint.json');
  put(owned, manifest(binary));
  put(binary, 'old native host');
  put(endpoint, JSON.stringify({ port: 54321, proof: '0'.repeat(64) }));
  const chrome = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`;
  const edge = `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${hostName}`;
  const runRegistry = vi.fn(async ([command, key]: string[]) => {
    if (command !== 'query') return '';
    if (key === chrome) return `\r\n${key}\r\n    (Default)    REG_SZ    ${owned}\r\n`;
    if (key === edge) return `\r\n${key}\r\n    (Default)    REG_SZ    ${owned}.other\r\n`;
    return '';
  });

  await cleanupRetiredBrowserRegistration({
    platform: 'win32',
    home,
    env: { APPDATA, LOCALAPPDATA },
    runRegistry,
  });

  expect(runRegistry.mock.calls.filter(([[command]]) => command === 'delete')).toEqual([
    [['delete', chrome, '/ve', '/f', '/reg:32']],
  ]);
  expect(existsSync(owned)).toBe(false);
  expect(existsSync(binary)).toBe(false);
  expect(existsSync(endpoint)).toBe(false);
});

it.each([
  { scenario: '没有 APPDATA', appData: false, stagingExists: true },
  { scenario: '暂存目录已经不存在', appData: true, stagingExists: false },
])('Windows $scenario 时仍清理精确匹配的旧默认值', async ({ appData, stagingExists }) => {
  const home = temporaryHome();
  const LOCALAPPDATA = join(home, 'Local');
  const staging = join(LOCALAPPDATA, 'CodeKiln', 'BrowserHost');
  const file = join(staging, manifestName);
  if (stagingExists) {
    const binary = join(staging, 'codekiln-browser-host-0123456789abcdef01234567.exe');
    put(file, manifest(binary));
    put(binary, 'old native host');
  }
  const chrome = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`;
  const runRegistry = vi.fn(async ([command, key]: string[]) =>
    command === 'query' && key === chrome ? `    (Default)    REG_SZ    ${file}\r\n` : ''
  );

  await cleanupRetiredBrowserRegistration({
    platform: 'win32',
    home,
    env: { LOCALAPPDATA, ...(appData ? { APPDATA: join(home, 'Roaming') } : {}) },
    runRegistry,
  });

  expect(runRegistry).toHaveBeenCalledWith(['delete', chrome, '/ve', '/f', '/reg:32']);
  expect(existsSync(staging)).toBe(false);
});
