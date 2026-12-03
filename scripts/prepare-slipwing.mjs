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
  'lib/window-behind.js': '314a486acaca3b4d1a3f91d05d8af8cba08e7c6848b6b76cdd3d60040024292d',
  // Physical-input guard: low-level hooks that ignore AGENT_INPUT_MARK (0x41444B54) and emit only
  // {"e":"foreign","what":"mouse|key"} — no key codes, no positions.
  'lib/watch-helper.ps1': 'af9532d46654285433fbdd385decf502682b8a4f14650061846a6a4e64403759',
  'lib/script-desktop.js': 'c0cb346c91191fac0505f07a1b40df2538cb002d0ea0da2ac876337266a84e19',
  'lib/script-match.js': '58f31d5bc4ea0248fc77e21697b9864bcdf2a081f44cdf86b5d996ccab1e9905',
  'lib/script-picture.js': 'cf621a8007af03ecd60dd7e8e4518c20d755b3a8bfbe4be9c02e355895569f80',
  'lib/script-input.js': '3f843a7dc0d761304ef99e8a6a40e5bb58df7577b5c13032552a59fee19b060d',
  'lib/final-picture.js': '6656746a039eff56f26b44e49586b596051b26e4321a15679794c13c50f05b16',
  'lib/png-mark.js': '073b03188d5dda2cd890b9a8cc08a444b2efac4c615150027f5078170b5d9c9b',
  'lib/control-changes.js': '31ec8a55cb985a9fb7af23f91df3d6c11af44612ff43a8ec86e0b584a6ce72cc',
  'lib/text-match.js': '42d98e5a42d0b1b60c5aea62fdafa60fb870a225b91f9234588d4cee25fa6969',
  'lib/script-wait.js': '28b71660bcc7ff8148f58b57d364aa6da48a82dde8c7a3c97d6c826b194d75e7',
  // Final-step gate: Main calls finalWord(name, pinned words) instead of finalWords()/guardFinals,
  // which would read the user's global state folder.
  'lib/script-final.js': 'd560228d216759f26248d0a8a7d11c4417892fc0d85c433bd807bf1cf5522310',
  'lib/final-words.json': 'bac0b68829c5f290fce536738adc52b37f8ca67489423ecc0eae25cdbc4c2787',
  'lib/routine-store.js': 'edd5c78c8720022d65eb8f5d6f8cab16f2dd2f46bfb2f13d5817a8718b402fbf',
  'scripts/initialize-state.ps1':
    '705685cbd56768dbc4d8cc7f98e62c3c3e81b34ec91f5c27d8e5b1b4945ba324',
};

/** The pinned desktop payload: the createDesktop/createPicture engine and nothing else. */
export function slipwingDistributionFiles() {
  return Object.keys(FILES);
}

const RELATIVE_REQUIRE = /require\(\s*['"](\.\/[^'"\n]+)['"]\s*\)/gu;

/**
 * Reports relative requires inside staged sources that no staged file satisfies,
 * so a forgotten helper module fails the integrity check instead of Main's import.
 */
export function missingSlipwingRequires(sources) {
  const present = new Set(Object.keys(sources).map((file) => file.replace(/\\/gu, '/')));
  const missing = new Set();
  for (const [file, source] of Object.entries(sources)) {
    if (!file.endsWith('.js')) continue;
    const directory = path.posix.dirname(file.replace(/\\/gu, '/'));
    for (const [, specifier] of source.matchAll(RELATIVE_REQUIRE)) {
      const target = path.posix.normalize(path.posix.join(directory, specifier));
      const candidates = [target, `${target}.js`, `${target}.json`, `${target}/index.js`];
      if (!candidates.some((candidate) => present.has(candidate))) missing.add(target);
    }
  }
  return [...missing].sort();
}

/** Upstream helpers are CommonJS, even when staged under CodeKiln's type: module root. */
export async function ensureSlipwingModuleScope(root) {
  await writeFile(path.join(root, 'package.json'), '{"private":true,"type":"commonjs"}\n');
}

async function verified(root) {
  const sources = {};
  try {
    for (const [name, hash] of Object.entries(FILES)) {
      const contents = await readFile(path.join(root, name));
      if (createHash('sha256').update(contents).digest('hex') !== hash) return false;
      if (name.endsWith('.js')) sources[name] = contents.toString('utf8');
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
  return missingSlipwingRequires(sources).length === 0;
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
  if (await verified(destination)) {
    await ensureSlipwingModuleScope(destination);
    return destination;
  }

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
    await ensureSlipwingModuleScope(extracted);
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
  for (const file of [...Object.keys(FILES), 'package.json']) {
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
