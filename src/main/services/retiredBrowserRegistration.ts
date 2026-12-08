import { execFile } from 'node:child_process';
import { lstat, readdir, readFile, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, win32 } from 'node:path';
import { promisify } from 'node:util';

const hostName = 'com.j3n5en.codekiln.browser';
const manifestName = `${hostName}.json`;
const extensionOrigin = 'chrome-extension://llmehoinhaoiflphodhnnmhnmnponnei/';
const stagedBinary = /^codekiln-browser-host-[a-f0-9]{24}$/;
const stagedWindowsBinary = /^codekiln-browser-host-[a-f0-9]{24}\.exe$/;
const execute = promisify(execFile);

type Platform = 'darwin' | 'linux' | 'win32';
type RunRegistry = (args: string[]) => Promise<string>;

interface CleanupOptions {
  platform: Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  runRegistry?: RunRegistry;
}

const browsers = {
  darwin: [
    'Google/Chrome',
    'Google/Chrome Canary',
    'Google/Chrome for Testing',
    'Microsoft Edge',
    'Chromium',
    'BraveSoftware/Brave-Browser',
    'Vivaldi',
  ],
  linux: [
    'google-chrome',
    'google-chrome-beta',
    'chromium',
    'microsoft-edge',
    'BraveSoftware/Brave-Browser',
    'vivaldi',
  ],
  win32: ['Google\\Chrome', 'Microsoft\\Edge', 'Chromium', 'BraveSoftware\\Brave-Browser'],
};

function configHome(platform: Platform, home: string, env: NodeJS.ProcessEnv): string | undefined {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  if (platform === 'win32')
    return env.APPDATA && win32.isAbsolute(env.APPDATA) ? env.APPDATA : undefined;
  return env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
    ? env.XDG_CONFIG_HOME
    : join(home, '.config');
}

function hasErrorCode(error: unknown, code: string | number): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function probeDirectory(root: string, ...segments: string[]) {
  const path = join(root, ...segments);
  let folder = root;
  for (const segment of ['', ...segments]) {
    folder = join(folder, segment);
    try {
      if (!(await lstat(folder)).isDirectory()) return undefined;
    } catch (error) {
      return hasErrorCode(error, 'ENOENT') ? { path, exists: false } : undefined;
    }
  }
  return { path, exists: true };
}

async function readLegacyObject(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const entry = await lstat(path);
    if (!entry.isFile() || entry.size > 4096) return undefined;
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // Missing, unreadable or modified files are not proof of ownership.
  }
  return undefined;
}

async function isLegacyManifest(path: string, platform: Platform): Promise<boolean> {
  const value = await readLegacyObject(path);
  if (!value) return false;
  const { name, description, type, allowed_origins: origins, path: executable } = value;
  if (
    name !== hostName ||
    description !== 'CodeKiln browser bridge' ||
    type !== 'stdio' ||
    !Array.isArray(origins) ||
    origins.length !== 1 ||
    origins[0] !== extensionOrigin ||
    typeof executable !== 'string'
  )
    return false;
  if (platform === 'win32')
    return win32.isAbsolute(executable) && stagedWindowsBinary.test(win32.basename(executable));
  if (!isAbsolute(executable)) return false;
  if (platform === 'linux') return stagedBinary.test(basename(executable));
  return (
    basename(executable) === 'codekiln-browser-host' &&
    basename(dirname(executable)) === 'browser-native-host'
  );
}

async function cleanupEndpoint(config: string, platform: Platform): Promise<void> {
  const folder = await probeDirectory(config, 'CodeKiln', 'BrowserBridge');
  if (!folder?.exists) return;
  const path = join(folder.path, 'endpoint.json');
  const value = await readLegacyObject(path);
  if (!value) return;
  const owned =
    platform === 'win32'
      ? Object.keys(value).length === 2 &&
        typeof value.port === 'number' &&
        Number.isInteger(value.port) &&
        value.port > 0 &&
        value.port <= 65535 &&
        typeof value.proof === 'string' &&
        /^[0-9a-f]{64}$/.test(value.proof)
      : Object.keys(value).length === 1 &&
        typeof value.socket === 'string' &&
        isAbsolute(value.socket) &&
        /\/ck-b-[A-Za-z0-9]{6}\/s$/.test(value.socket.replaceAll('\\', '/'));
  // Never follow the value in the descriptor or stop a process in the user's browser.
  if (owned) await unlink(path).catch(() => {});
}

const windowsPathKey = (path: string) => win32.normalize(path).toLowerCase();

/** Compare only the retired host's default REG_SZ, in the 32-bit user view. */
async function cleanupWindowsDefaults(manifests: string[], options: CleanupOptions): Promise<void> {
  if (!manifests.length) return;
  const {
    env,
    runRegistry = async (args) =>
      (
        await execute(win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), args, {
          windowsHide: true,
          timeout: 3000,
        })
      ).stdout,
  } = options;
  const expected = new Set(manifests.map(windowsPathKey));
  await Promise.all(
    browsers.win32.map(async (browser) => {
      const key = `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${hostName}`;
      const output = await runRegistry(['query', key, '/ve', '/reg:32']).catch((error: unknown) => {
        if (hasErrorCode(error, 1)) return ''; // Missing key or default value.
        throw error;
      });
      const path = output
        .split(/\r?\n/)
        .map((line) => line.trim().match(/^.+?[ \t]{2,}REG_SZ[ \t]{2,}(.+)$/)?.[1])
        .find(Boolean);
      if (path && win32.isAbsolute(path) && expected.has(windowsPathKey(path)))
        await runRegistry(['delete', key, '/ve', '/f', '/reg:32']);
    })
  );
}

async function cleanupStagedBinaries(folder: string, binary: RegExp): Promise<void> {
  const entries = await readdir(folder, { withFileTypes: true });
  await Promise.all(
    entries
      .filter((entry) => entry.isFile() && binary.test(entry.name))
      .map(
        ({ name }) => unlink(join(folder, name)).catch(() => {}) // An old Windows host can still be open.
      )
  );
  await rmdir(folder).catch(() => {}); // Only remove the dedicated directory if empty.
}

async function cleanupWindowsStaging(config: string | undefined, options: CleanupOptions) {
  const roots = new Map<string, string>();
  for (const root of [config, options.env.LOCALAPPDATA]) {
    if (root && win32.isAbsolute(root)) roots.set(windowsPathKey(root), root);
  }
  const staging = (
    await Promise.all(
      Array.from(roots.values(), async (root) => {
        const folder = await probeDirectory(root, 'CodeKiln', 'BrowserHost');
        if (!folder) return undefined; // A linked or inaccessible path cannot prove ownership.
        const manifest = join(folder.path, manifestName);
        const entry = folder.exists
          ? await lstat(manifest).catch((error: unknown) => {
              if (hasErrorCode(error, 'ENOENT')) return null;
              throw error;
            })
          : null;
        if (entry && !(await isLegacyManifest(manifest, 'win32'))) return undefined;
        return { folder, manifest, hasManifest: entry !== null };
      })
    )
  ).filter((entry) => entry !== undefined);

  // Files may be gone while the registry still points to their exact former location.
  await cleanupWindowsDefaults(
    staging.map(({ manifest }) => manifest),
    options
  );
  await Promise.all(
    staging.map(async ({ folder, manifest, hasManifest }) => {
      if (!folder.exists) return;
      if (hasManifest) await unlink(manifest);
      await cleanupStagedBinaries(folder.path, stagedWindowsBinary);
    })
  );
}

/** Packaged upgrade only: retire application-owned files, not the installed browser extension. */
export async function cleanupRetiredBrowserRegistration(options: CleanupOptions): Promise<void> {
  const { platform, home, env } = options;
  const config = configHome(platform, home, env);
  if (platform === 'win32') {
    await Promise.all([
      config && cleanupEndpoint(config, platform),
      cleanupWindowsStaging(config, options),
    ]);
    return;
  }

  if (!config || !isAbsolute(config)) return;
  await Promise.all([
    cleanupEndpoint(config, platform),
    ...browsers[platform].map(async (browser) => {
      const folder = await probeDirectory(config, ...browser.split('/'), 'NativeMessagingHosts');
      if (!folder?.exists) return;
      const path = join(folder.path, manifestName);
      if (await isLegacyManifest(path, platform)) await unlink(path).catch(() => {});
    }),
    (async () => {
      if (platform !== 'linux') return;
      const folder = await probeDirectory(config, 'CodeKiln', 'BrowserHost');
      if (folder?.exists) await cleanupStagedBinaries(folder.path, stagedBinary);
    })(),
  ]);
}
