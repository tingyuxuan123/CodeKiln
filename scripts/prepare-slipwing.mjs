import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exec = promisify(execFile);
const VERSION = '0.5.0';
const ARCHIVE = `https://registry.npmjs.org/slipwing/-/slipwing-${VERSION}.tgz`;
const ARCHIVE_HASH =
  'DQi9Kvlcepd5tVJDXaD7YOBh1lUlEC+/QoUAnaAYsnw1nex1CNfQ6oGnSCcEc3+UZTIJfML4/xoHAanmyNokrw==';
const FILES = {
  LICENSE: '3ddf9be5c28fe27dad143a5dc76eea25222ad1dd68934a047064e56ed2fa40c5',
  NOTICE: 'c14c57a6a2ef586f49bb3f8db8c6dd47e3422ce9b64266d42f0ebc76dd104d1c',
  'bundle.json': '242925d17c19f5f4b7063235edcf4bb2d25b11de486959acc6731aed15fdd9fd',
  'bin/agent-desktop-win32-x64.exe':
    '01b5825fcc85d918bfa4202171a14ef67c2f1ce259954a40fd9c853219be6e09',
  'lib/window-move.js': '20992178da5d39f01a2888f87a25bde513acf2e2fdd12cff3818f038a810c7ed',
  'lib/window-behind.ps1': 'd2707c583cb37cb03444758a9be5d662128a31e734c35ee5584e0c5dac31f781',
  'scripts/initialize-state.ps1':
    '705685cbd56768dbc4d8cc7f98e62c3c3e81b34ec91f5c27d8e5b1b4945ba324',
};

async function verified(root) {
  try {
    for (const [name, hash] of Object.entries(FILES)) {
      if (
        createHash('sha256')
          .update(await readFile(path.join(root, name)))
          .digest('hex') !== hash
      )
        return false;
    }
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export async function prepareSlipwing({
  root = rootDir,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (platform !== 'win32' || arch !== 'x64') return null;
  const out = path.join(root, 'out');
  const destination = path.join(out, 'slipwing');
  if (await verified(destination)) return destination;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  let archive;
  try {
    const response = await fetchImpl(ARCHIVE, { signal: controller.signal });
    if (!response.ok) throw new Error(`Slipwing download failed: HTTP ${response.status}`);
    archive = Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
  if (createHash('sha512').update(archive).digest('base64') !== ARCHIVE_HASH) {
    throw new Error(`Slipwing ${VERSION} archive integrity check failed`);
  }

  await mkdir(out, { recursive: true });
  const temp = await mkdtemp(path.join(out, '.slipwing-'));
  try {
    await writeFile(path.join(temp, 'slipwing.tgz'), archive);
    // The archive is pinned before extraction; copy only the desktop payload.
    // No npm install/postinstall, browser binary, skill registration, or MCP host.
    await exec(
      'tar',
      ['-xzf', 'slipwing.tgz', ...Object.keys(FILES).map((file) => `package/${file}`)],
      {
        cwd: temp,
        windowsHide: true,
        timeout: 30_000,
      }
    );
    const extracted = path.join(temp, 'package');
    if (!(await verified(extracted)))
      throw new Error(`Slipwing ${VERSION} desktop payload integrity check failed`);
    await rm(destination, { recursive: true, force: true });
    await rename(extracted, destination);
    return destination;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function copySlipwingDistribution(resources, platform, arch) {
  const stage = await prepareSlipwing({ platform, arch });
  if (!stage) return;
  const dest = path.join(resources, 'slipwing');
  for (const file of Object.keys(FILES)) {
    await mkdir(path.dirname(path.join(dest, file)), { recursive: true });
    await cp(path.join(stage, file), path.join(dest, file));
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const destination = await prepareSlipwing();
    if (destination) console.log(`Prepared Slipwing ${VERSION} desktop at ${destination}`);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
