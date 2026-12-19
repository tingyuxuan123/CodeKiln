import { createRequire } from 'node:module';
import { resolve } from 'node:path';

// Test files mock node:fs. Setup and identity checks must use the real module.
type Fs = typeof import('node:fs');
const fs: Fs = createRequire(import.meta.url)('node:fs');
const leaves = new Map<string, { target: string; dev: bigint; ino: bigint }>();

export function linkDirSync(target: string, file: string) {
  fs.symlinkSync(target, file, process.platform === 'win32' ? 'junction' : 'dir');
}
export async function linkDir(target: string, file: string) {
  linkDirSync(target, file);
}

/** Keep real IO through a second name for the file. Only emulate the leaf's link metadata. */
export function linkFileSync(target: string, file: string) {
  try {
    fs.symlinkSync(target, file, 'file');
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'EPERM'
    )
      throw error;
    fs.linkSync(target, file);
    const { dev, ino } = fs.lstatSync(file, { bigint: true });
    leaves.set(resolve(file), { target: fs.realpathSync(target), dev, ino });
  }
}
export async function linkFile(target: string, file: string) {
  linkFileSync(target, file);
}

export function cleanupLinks() {
  leaves.clear();
}

function targetOf(file: unknown) {
  if (typeof file !== 'string' || !leaves.size) return;
  const entry = leaves.get(resolve(file));
  if (!entry) return;
  const now = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (now?.dev === entry.dev && now.ino === entry.ino) return entry.target;
  leaves.delete(resolve(file));
}

function leafStat<T>(file: unknown, stat: T) {
  if (stat && targetOf(file))
    Object.assign(stat, { isFile: () => false, isSymbolicLink: () => true });
  return stat;
}

export function wrapFsSync(actual: Fs) {
  return {
    ...actual,
    lstatSync: (...args: Parameters<Fs['lstatSync']>) =>
      leafStat(args[0], actual.lstatSync(...args)),
    realpathSync: Object.assign((file: string) => actual.realpathSync(targetOf(file) ?? file), {
      native: (file: string) => actual.realpathSync.native(targetOf(file) ?? file),
    }),
  };
}

export function wrapFsPromises(actual: typeof import('node:fs/promises')) {
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) =>
      leafStat(args[0], await actual.lstat(...args)),
    realpath: (file: string) => actual.realpath(targetOf(file) ?? file),
  };
}
