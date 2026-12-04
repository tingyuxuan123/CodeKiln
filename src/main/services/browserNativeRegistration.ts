import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, win32 } from 'node:path';
import { promisify } from 'node:util';

export const NATIVE_BROWSER_HOST_NAME = 'com.j3n5en.codekiln.browser';
export const CODEKILN_BROWSER_EXTENSION_ID = 'llmehoinhaoiflphodhnnmhnmnponnei';
const execute = promisify(execFile);

type Platform = 'darwin' | 'linux' | 'win32';

function configHome(platform: Platform, home: string, env: NodeJS.ProcessEnv): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  if (platform === 'win32') {
    if (!env.APPDATA || !win32.isAbsolute(env.APPDATA)) throw new Error('APPDATA is missing');
    return env.APPDATA;
  }
  return env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
    ? env.XDG_CONFIG_HOME
    : join(home, '.config');
}

export function nativeBrowserEndpointPath(
  platform: Platform,
  home: string,
  env: NodeJS.ProcessEnv
): string {
  const pathJoin = platform === 'win32' ? win32.join : join;
  return pathJoin(configHome(platform, home, env), 'CodeKiln', 'BrowserBridge', 'endpoint.json');
}

interface Registration {
  platform: Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  resources: string;
  runRegistry?: (key: string, manifest: string) => Promise<unknown>;
}

const manifestName = `${NATIVE_BROWSER_HOST_NAME}.json`;

async function atomicFile(path: string, contents: string | Buffer, mode: number) {
  const partial = `${path}.${randomBytes(8).toString('hex')}.partial`;
  try {
    await writeFile(partial, contents, { flag: 'wx', mode });
    await rename(partial, path);
  } finally {
    await rm(partial, { force: true });
  }
}

async function stageHost(executable: string, folder: string, suffix: string) {
  // Chromium may keep the helper process alive across a CodeKiln upgrade.
  // Don't hold the Windows install tree open or rely on an AppImage mount.
  const bytes = await readFile(executable);
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
  const name = `codekiln-browser-host-${hash}${suffix}`;
  const binary = join(folder, name);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (!(await readFile(binary).catch(() => null))?.equals(bytes))
    await atomicFile(binary, bytes, 0o700);
  return { binary, name };
}

function manifest(binary: string): string {
  return `${JSON.stringify(
    {
      name: NATIVE_BROWSER_HOST_NAME,
      description: 'CodeKiln browser bridge',
      path: binary,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${CODEKILN_BROWSER_EXTENSION_ID}/`],
    },
    null,
    2
  )}\n`;
}

export async function registerBrowserNativeHost(options: Registration): Promise<void> {
  const { platform, home, env, resources } = options;
  const suffix = platform === 'win32' ? '.exe' : '';
  const executable = join(resources, 'browser-native-host', `codekiln-browser-host${suffix}`);
  await access(executable, platform === 'win32' ? constants.F_OK : constants.X_OK);
  const config = configHome(platform, home, env);
  const staging = join(
    platform === 'win32' ? env.LOCALAPPDATA || config : config,
    'CodeKiln',
    'BrowserHost'
  );
  const staged = platform === 'darwin' ? null : await stageHost(executable, staging, suffix);
  const contents = manifest(staged?.binary ?? executable);

  if (platform === 'win32') {
    const path = join(staging, manifestName);
    await atomicFile(path, contents, 0o600);
    const reg =
      options.runRegistry ??
      ((key, file) =>
        execute(
          win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'),
          ['add', key, '/ve', '/t', 'REG_SZ', '/d', file, '/f', '/reg:32'],
          { windowsHide: true }
        ));
    const products = [
      'Google\\Chrome',
      'Microsoft\\Edge',
      'Chromium',
      'BraveSoftware\\Brave-Browser',
    ];
    await Promise.all(
      products.map((product) =>
        reg(`HKCU\\Software\\${product}\\NativeMessagingHosts\\${NATIVE_BROWSER_HOST_NAME}`, path)
      )
    );
  } else {
    const profiles =
      platform === 'darwin'
        ? [
            'Google/Chrome',
            'Google/Chrome Canary',
            'Google/Chrome for Testing',
            'Microsoft Edge',
            'Chromium',
            'BraveSoftware/Brave-Browser',
            'Vivaldi',
          ]
        : [
            'google-chrome',
            'google-chrome-beta',
            'chromium',
            'microsoft-edge',
            'BraveSoftware/Brave-Browser',
            'vivaldi',
          ];
    await Promise.all(
      profiles.map(async (profile, index) => {
        const browser = join(config, profile);
        if (index > 0 && !(await stat(browser).catch(() => null))?.isDirectory()) return;
        const folder = join(browser, 'NativeMessagingHosts');
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const path = join(folder, manifestName);
        if ((await readFile(path, 'utf8').catch(() => null)) !== contents)
          await atomicFile(path, contents, 0o600);
      })
    );
  }

  if (staged) {
    const prior = (await readdir(staging)).filter(
      (name) => name !== staged.name && /^codekiln-browser-host-[a-f0-9]{24}(?:\.exe)?$/.test(name)
    );
    await Promise.all(
      prior.map((name) => rm(join(staging, name), { force: true }).catch(() => {}))
    );
  }
}
