import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exec = promisify(execFile);

const GOOS = new Map([
  ['darwin', 'darwin'],
  ['win32', 'windows'],
  ['linux', 'linux'],
]);
const GOARCH = new Map([
  ['x64', 'amd64'],
  ['arm64', 'arm64'],
  ['ia32', '386'],
]);

/** Target the Go toolchain builds, and the executable Chrome will launch. */
export function nativeHostTarget(platform, arch) {
  const goos = GOOS.get(platform);
  const goarch = GOARCH.get(arch);
  if (!goos || !goarch) {
    throw new Error(`Unsupported browser native host target: ${platform}-${arch}`);
  }
  return {
    goos,
    goarch,
    executable: goos === 'windows' ? 'codekiln-browser-host.exe' : 'codekiln-browser-host',
  };
}

function goInvocation(goCommand) {
  if (!goCommand) return { command: process.env.GO || 'go', args: [] };
  if (typeof goCommand === 'string') return { command: goCommand, args: [] };
  if (typeof goCommand.command !== 'string' || goCommand.command.length === 0) {
    throw new Error('Browser native host Go command is empty');
  }
  return { command: goCommand.command, args: goCommand.args ?? [] };
}

/**
 * Builds the standalone native messaging host for one target into out/.
 * A missing or failed Go toolchain throws: packaged apps must never omit it.
 */
export async function buildBrowserNativeHost({
  root = rootDir,
  platform = process.platform,
  arch = process.arch,
  goCommand,
  env,
} = {}) {
  const target = nativeHostTarget(platform, arch);
  const packageDir = path.join(root, 'packages', 'browser-native-host');
  if (!(await stat(packageDir).catch(() => null))?.isDirectory()) {
    throw new Error(`Browser native host source is missing: ${packageDir}`);
  }
  const destination = path.join(
    root,
    'out',
    'browser-native-host',
    `${target.goos}-${target.goarch}`,
    target.executable
  );
  await mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.tmp-${process.pid}-${Date.now()}`;
  const go = goInvocation(goCommand);
  const args = [
    ...go.args,
    'build',
    '-trimpath',
    '-buildvcs=false',
    '-ldflags',
    '-s -w',
    '-o',
    temporary,
    '.',
  ];
  try {
    await exec(go.command, args, {
      cwd: packageDir,
      env: {
        ...process.env,
        ...env,
        GOOS: target.goos,
        GOARCH: target.goarch,
        CGO_ENABLED: '0',
        GOTOOLCHAIN: 'local',
      },
      windowsHide: true,
      timeout: 180_000,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    await rm(temporary, { force: true });
    if (error?.code === 'ENOENT') {
      throw new Error(
        `Browser native host needs Go 1.24+; could not run ${go.command}. Install Go or set GO.`,
        { cause: error }
      );
    }
    const stderr = String(error?.stderr ?? '').trim();
    throw new Error(
      `Go build failed for browser native host (${target.goos}-${target.goarch})${
        stderr ? `: ${stderr}` : ''
      }`,
      { cause: error }
    );
  }

  const built = await stat(temporary).catch(() => null);
  if (!built?.isFile() || built.size === 0) {
    await rm(temporary, { force: true });
    throw new Error(`Go build produced no browser native host at ${temporary}`);
  }
  if (platform !== 'win32') await chmod(temporary, 0o755);
  await rm(destination, { force: true });
  await rename(temporary, destination);
  return destination;
}

/**
 * Copies the built host to process.resourcesPath/browser-native-host. Used by
 * after-pack for macOS, Windows and Linux packages.
 */
export async function copyBrowserNativeHost(resources, platform, arch, options = {}) {
  const binary = await buildBrowserNativeHost({ ...options, platform, arch });
  const directory = path.join(resources, 'browser-native-host');
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const destination = path.join(directory, path.basename(binary));
  await copyFile(binary, destination);
  if (platform !== 'win32') await chmod(destination, 0o755);
  return destination;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(await buildBrowserNativeHost());
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
