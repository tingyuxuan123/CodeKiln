import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  utimes,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { type CopyBackend, type CopyState, writeVersion } from './backend';
import { contentIdOf, prepareWrites } from './writePlan';

/**
 * 非 Git 目录工作副本后端：写时复制克隆（macOS APFS `cp -c` / Linux `--reflink=always`）。
 * 依赖目录（node_modules / .venv / __pycache__）克隆进工蜂副本但不进入基准比对。
 *
 * Adapted from Open-Vetta Swarm clone-backend (Apache-2.0).
 */

const DERIVED_DIRECTORIES: ReadonlySet<string> = new Set(['node_modules', '.venv', '__pycache__']);

const CLONE_PROCESSES = 4;
const CLONE_BATCH = 200;
const WALK_WORKERS = 6;
const WALK_BATCH = 16;

const run = promisify(execFile);

export type CloneEntries = (sources: readonly string[], into: string) => Promise<void>;

export async function canCloneCheaply(
  platform: NodeJS.Platform,
  dir: string,
  root: string
): Promise<boolean> {
  if (platform !== 'darwin' && platform !== 'linux') return false;
  if ((await stat(dir)).dev !== (await stat(root)).dev) return false;
  if (platform === 'darwin') return (await filesystemOf(dir)) === 'apfs';
  return true;
}

export function platformCloneEntries(platform: NodeJS.Platform): CloneEntries {
  const flags = platform === 'darwin' ? ['-c', '-R', '-p'] : ['--reflink=always', '-R', '-p'];
  return async (sources, into) => {
    await run('cp', [...flags, ...sources, `${into}/`], { windowsHide: true });
  };
}

export async function openClones(
  clone: CloneEntries,
  dir: string,
  base: string,
  copy: string
): Promise<void> {
  const derived = await cloneWithoutDerived(clone, dir, base);
  await cloneWithoutDerived(clone, base, copy);
  await runLimited(
    derived.map((relPath) => async () => {
      const into = join(copy, dirname(relPath));
      await mkdir(into, { recursive: true });
      await clone([join(dir, relPath)], into);
    })
  );
}

async function cloneWithoutDerived(
  clone: CloneEntries,
  from: string,
  to: string
): Promise<string[]> {
  const derived = new Set<string>();
  const children = new Map<string, readonly Dirent[]>();
  const split = new Set(['']);
  const scan = async (dir: string): Promise<void> => {
    const entries = await readdir(join(from, dir), { withFileTypes: true });
    children.set(dir, entries);
    await Promise.all(
      entries.map(async (entry) => {
        if (!entry.isDirectory()) return;
        const relPath = childPath(dir, entry.name);
        if (!DERIVED_DIRECTORIES.has(entry.name)) return scan(relPath);
        derived.add(relPath);
        for (let parent = dir; parent; parent = parentPath(parent)) split.add(parent);
      })
    );
  };
  await scan('');
  const work: Array<() => Promise<void>> = [];
  for (const dir of [...split].sort()) {
    const target = join(to, dir);
    await mkdir(target, { recursive: true });
    const whole = (children.get(dir) ?? [])
      .map((entry) => childPath(dir, entry.name))
      .filter((relPath) => !split.has(relPath) && !derived.has(relPath))
      .map((relPath) => join(from, relPath));
    const size = Math.min(CLONE_BATCH, Math.ceil(whole.length / CLONE_PROCESSES));
    for (let at = 0; at < whole.length; at += size) {
      const batch = whole.slice(at, at + size);
      work.push(() => clone(batch, target));
    }
  }
  await runLimited(work);
  return [...derived];
}

function childPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function parentPath(relPath: string): string {
  return relPath.slice(0, Math.max(0, relPath.lastIndexOf('/')));
}

async function runLimited(work: ReadonlyArray<() => Promise<void>>): Promise<void> {
  const errors: unknown[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < work.length && errors.length === 0) {
      await work[next++]?.().catch((error: unknown) => errors.push(error));
    }
  };
  await Promise.all(Array.from({ length: CLONE_PROCESSES }, worker));
  if (errors.length > 0) throw errors[0];
}

interface Changes {
  readonly files: ReadonlyMap<string, FileInfo | null>;
  readonly unsupported: ReadonlyMap<string, string>;
}

export function cloneBackend(state: CopyState, storage: string): CopyBackend {
  const discardedPath = join(storage, 'discarded');
  const frozenStates = new Map<string, Changes>();
  const changesOf = (frozen: string): Changes => {
    const changes = frozenStates.get(frozen);
    if (!changes) throw new Error(`Not a frozen state of working copy ${state.id}: ${frozen}`);
    return changes;
  };
  const freeze = async (dir: string): Promise<string> => {
    const frozen = join(storage, 'trees', randomUUID());
    await mkdir(frozen, { recursive: true });
    const [before, after] = await Promise.all([listFiles(state.base), listFiles(dir)]);
    const changes = new Map<string, FileInfo | null>();
    const unsupported = new Map<string, string>();
    for (const [path, target] of after.links) {
      if (before.links.get(path) !== target) unsupported.set(path, `link:${target}`);
    }
    for (const path of before.links.keys()) {
      if (!after.links.has(path)) unsupported.set(path, 'removed');
    }
    for (const path of before.files.keys()) {
      if (!after.files.has(path) && !after.links.has(path)) changes.set(path, null);
    }
    for (const [relPath, info] of after.files) {
      const base = before.files.get(relPath);
      const sameShape = base?.size === info.size && base.executable === info.executable;
      if (sameShape && base.mtimeMs === info.mtimeMs) continue;
      const content = await unlessGone(readFile(join(dir, relPath)));
      if (content === null) {
        if (base) changes.set(relPath, null);
        continue;
      }
      if (before.links.has(relPath)) {
        unsupported.set(relPath, `file:${contentIdOf(content)}`);
        continue;
      }
      if (sameShape && content.equals(await readFile(join(state.base, relPath)))) continue;
      await writeVersion(frozen, relPath, { content, executable: info.executable });
      changes.set(relPath, info);
    }
    frozenStates.set(frozen, { files: changes, unsupported });
    return frozen;
  };
  return {
    freezeCoordinator: () => freeze(state.coordinatorDir),
    freezeCopy: () => freeze(state.path),
    async changed(from, to) {
      if (from !== state.base) {
        throw new Error('A clone frozen state only compares against its base');
      }
      const { files, unsupported } = changesOf(to);
      return { files: [...files.keys()].sort(), unsupported };
    },
    async read(frozen, relPath) {
      const change = frozen === state.base ? undefined : changesOf(frozen).files.get(relPath);
      if (change === null) return null;
      const target = join(change ? frozen : state.base, relPath);
      try {
        const info = await lstat(target);
        if (!info.isFile()) return null;
        return { content: await readFile(target), executable: (info.mode & 0o111) !== 0 };
      } catch {
        return null;
      }
    },
    async adoptBase(frozen) {
      const changes = [...changesOf(frozen).files];
      for (const [relPath, info] of changes) {
        if (!info) await rm(join(state.base, relPath), { force: true });
      }
      for (const [relPath, info] of changes) {
        if (!info) continue;
        const target = join(state.base, relPath);
        await rm(target, { recursive: true, force: true });
        await mkdir(dirname(target), { recursive: true });
        await rename(join(frozen, relPath), target);
        await utimes(target, info.mtimeMs / 1000, info.mtimeMs / 1000);
      }
      await rm(frozen, { recursive: true, force: true });
      return state.base;
    },
    async release(frozen) {
      await rm(frozen, { recursive: true, force: true });
    },
    async patchBase(files) {
      const plan = await prepareWrites(state.base, files);
      const blocked = await plan.apply();
      if (blocked.length) throw new Error(`Cannot patch clone base: ${blocked.join(', ')}`);
      return state.base;
    },
    async discard() {
      await rm(discardedPath, { recursive: true, force: true });
      await rename(state.path, discardedPath);
      return { ...state, status: 'discarded' };
    },
    async restore() {
      await mkdir(dirname(state.path), { recursive: true });
      await rename(discardedPath, state.path);
      return { ...state, status: 'open' };
    },
    async remove() {
      await rm(state.path, { recursive: true, force: true });
    },
  };
}

interface FileInfo {
  readonly size: number;
  readonly mtimeMs: number;
  readonly executable: boolean;
}

async function listFiles(root: string) {
  const files = new Map<string, FileInfo>();
  const links = new Map<string, string>();
  const dirs = [''];
  let reading = 0;
  const worker = async (): Promise<void> => {
    while (dirs.length > 0 || reading > 0) {
      const dir = dirs.pop();
      if (dir === undefined) {
        await new Promise((resolve) => setImmediate(resolve));
        continue;
      }
      reading++;
      try {
        const found: string[] = [];
        for (const entry of (await unlessGone(readdir(join(root, dir), { withFileTypes: true }))) ??
          []) {
          const relPath = childPath(dir, entry.name);
          if (entry.isFile() || entry.isSymbolicLink()) found.push(relPath);
          else if (entry.isDirectory() && !DERIVED_DIRECTORIES.has(entry.name)) dirs.push(relPath);
        }
        for (let at = 0; at < found.length; at += WALK_BATCH) {
          await Promise.all(
            found.slice(at, at + WALK_BATCH).map(async (relPath) => {
              const info = await unlessGone(lstat(join(root, relPath)));
              if (!info) return;
              if (info.isSymbolicLink()) {
                // 只比较链接文本，绝不遍历目标；悬空链接也属于成果。
                const target = await unlessGone(
                  readlink(join(root, relPath), { encoding: 'buffer' })
                );
                if (target) links.set(relPath, target.toString('hex'));
                return;
              }
              if (!info.isFile()) return;
              files.set(relPath, {
                size: info.size,
                mtimeMs: info.mtimeMs,
                executable: (info.mode & 0o111) !== 0,
              });
            })
          );
        }
      } finally {
        reading--;
      }
    }
  };
  await Promise.all(Array.from({ length: WALK_WORKERS }, worker));
  return { files, links };
}

async function unlessGone<T>(operation: Promise<T>): Promise<T | null> {
  try {
    return await operation;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function filesystemOf(dir: string): Promise<string | undefined> {
  const device = (await stat(dir)).dev;
  let mountPoint = dir;
  while (dirname(mountPoint) !== mountPoint && (await stat(dirname(mountPoint))).dev === device) {
    mountPoint = dirname(mountPoint);
  }
  const { stdout } = await run('/sbin/mount', [], { windowsHide: true });
  for (const line of stdout.split('\n')) {
    const match = / on (.+) \(([^,)]+)/.exec(line);
    if (match?.[1] === mountPoint) return match[2];
  }
  return undefined;
}
