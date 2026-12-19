import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { MemoryError } from '@shared/memory/types';

const LOCK_FILE = 'memory.lock';
const STALE_MS = 60_000;
const heldInProcess = new Set<string>();

function conflict(): MemoryError {
  return new MemoryError(
    'Conflict',
    'another memory write holds memory.lock (lock_held); nothing was written; retry the same request unchanged'
  );
}

function codeOf(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function ownerPid(raw: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !('pid' in parsed)) return undefined;
    const pid = (parsed as { pid?: unknown }).pid;
    return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function ownerAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) !== 'ESRCH';
  }
}

async function releaseLock(lockPath: string, token: string): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(lockPath, 'utf8');
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return;
    throw new MemoryError(
      'Unavailable',
      `cannot release memory.lock (${codeOf(error) ?? 'error'})`
    );
  }
  let matches = false;
  try {
    const parsed: unknown = JSON.parse(raw);
    matches =
      !!parsed &&
      typeof parsed === 'object' &&
      'token' in parsed &&
      (parsed as { token?: unknown }).token === token;
  } catch {
    matches = false;
  }
  if (!matches) return;
  try {
    await unlink(lockPath);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return;
    throw new MemoryError(
      'Unavailable',
      `cannot release memory.lock (${codeOf(error) ?? 'error'})`
    );
  }
}

async function directoryReady(directory: string): Promise<void> {
  let info: Awaited<ReturnType<typeof lstat>> | undefined;
  try {
    info = await lstat(directory);
  } catch (error) {
    const code = codeOf(error);
    if (code !== 'ENOENT')
      throw new MemoryError('Unavailable', `cannot inspect memory directory (${code ?? 'error'})`);
  }
  if (info?.isSymbolicLink()) throw new MemoryError('ScopeDenied', 'symlinked memory directory');
  if (info && !info.isDirectory())
    throw new MemoryError('InvalidFile', 'memory directory is not a directory');
  if (!info) await mkdir(directory, { recursive: true });
}

/**
 * Serialize writes in this directory with an exclusive `memory.lock` file.
 * In-process contention and any lock with a live owner fail fast with
 * `Conflict (lock_held)`; only an old lock whose owner is dead is recovered.
 */
export async function withMemoryLock<T>(directory: string, work: () => Promise<T>): Promise<T> {
  if (typeof directory !== 'string' || directory.length === 0)
    throw new MemoryError('InvalidArguments', 'directory is required');
  const dir = path.resolve(directory);
  if (heldInProcess.has(dir)) throw conflict();
  heldInProcess.add(dir);
  const lockPath = path.join(dir, LOCK_FILE);
  const token = randomUUID();
  let held = false;
  try {
    await directoryReady(dir);
    for (let attempt = 0; attempt < 2; attempt++) {
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        handle = await open(lockPath, 'wx', 0o600);
      } catch (error) {
        const code = codeOf(error);
        if (code !== 'EEXIST')
          throw new MemoryError('Unavailable', `cannot acquire memory.lock (${code ?? 'error'})`);
        let info: Awaited<ReturnType<typeof lstat>>;
        try {
          info = await lstat(lockPath);
        } catch (inspectError) {
          if (codeOf(inspectError) === 'ENOENT') continue;
          throw new MemoryError(
            'Unavailable',
            `cannot inspect memory.lock (${codeOf(inspectError) ?? 'error'})`
          );
        }
        if (info.isSymbolicLink()) throw new MemoryError('ScopeDenied', 'symlinked memory.lock');
        if (!info.isFile()) throw conflict();
        if (attempt > 0 || Date.now() - info.mtimeMs < STALE_MS) throw conflict();
        let raw: string;
        try {
          raw = await readFile(lockPath, 'utf8');
        } catch (readError) {
          if (codeOf(readError) === 'ENOENT') continue;
          throw new MemoryError(
            'Unavailable',
            `cannot inspect memory.lock (${codeOf(readError) ?? 'error'})`
          );
        }
        const owner = ownerPid(raw);
        if (owner === undefined || ownerAlive(owner)) throw conflict();
        try {
          await unlink(lockPath);
        } catch (unlinkError) {
          if (codeOf(unlinkError) !== 'ENOENT')
            throw new MemoryError(
              'Unavailable',
              `cannot clear stale memory.lock (${codeOf(unlinkError) ?? 'error'})`
            );
        }
        continue;
      }
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, started_at: new Date().toISOString(), token }),
          'utf8'
        );
        await handle.sync();
        await handle.close();
      } catch (error) {
        await handle.close().catch(() => {});
        try {
          await unlink(lockPath);
        } catch (cleanupError) {
          if (codeOf(cleanupError) !== 'ENOENT')
            throw new MemoryError(
              'Unavailable',
              `cannot clean failed memory.lock (${codeOf(cleanupError) ?? 'error'})`
            );
        }
        throw new MemoryError(
          'Unavailable',
          `cannot initialize memory.lock (${codeOf(error) ?? 'error'})`
        );
      }
      held = true;
      break;
    }
    if (!held) throw conflict();
    let result: T | undefined;
    let workFailed = false;
    let workError: unknown;
    try {
      result = await work();
    } catch (error) {
      workFailed = true;
      workError = error;
    }
    let releaseFailed = false;
    let releaseError: unknown;
    try {
      await releaseLock(lockPath, token);
    } catch (error) {
      releaseFailed = true;
      releaseError = error;
    }
    if (workFailed) {
      if (releaseFailed && workError instanceof Error) {
        try {
          const target = workError as Error & { cause?: unknown };
          if (target.cause === undefined) target.cause = releaseError;
        } catch {
          // Preserve the original work error even if it is not extensible.
        }
      }
      throw workError;
    }
    if (releaseFailed) throw releaseError;
    return result as T;
  } finally {
    heldInProcess.delete(dir);
  }
}
