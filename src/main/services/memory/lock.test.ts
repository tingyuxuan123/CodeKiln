import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryError } from '@shared/memory/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupLinks, linkFileSync } from '../../../../test/helpers/windowsLink';
import { withMemoryLock } from './lock';

const control = vi.hoisted(() => ({ failLockWrite: false, failUnlock: false }));

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  const { wrapFsPromises } = await import('../../../../test/helpers/windowsLink');
  const wrapped = wrapFsPromises(actual);
  return {
    ...wrapped,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await wrapped.open(...args);
      if (control.failLockWrite && String(args[0]).endsWith('memory.lock') && args[1] === 'wx') {
        control.failLockWrite = false;
        return {
          writeFile: async () => {
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          },
          sync: async () => {},
          close: async () => {
            await handle.close();
          },
        } as unknown as Awaited<ReturnType<typeof actual.open>>;
      }
      return handle;
    },
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (control.failUnlock && String(args[0]).endsWith('memory.lock')) {
        control.failUnlock = false;
        throw Object.assign(new Error('unlink failed'), { code: 'EIO' });
      }
      return wrapped.unlink(...args);
    },
  };
});

const roots: string[] = [];
function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'memory-lock-'));
  roots.push(dir);
  return dir;
}

function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', '']);
  if (!child.pid) throw new Error('expected a completed child pid');
  return child.pid;
}

function writeOldLock(lock: string, pid: number, ageMs = 10 * 60 * 1000) {
  writeFileSync(
    lock,
    JSON.stringify({ pid, started_at: new Date().toISOString(), token: 'other' })
  );
  const old = new Date(Date.now() - ageMs);
  utimesSync(lock, old, old);
}

afterEach(() => {
  cleanupLinks();
  control.failLockWrite = false;
  control.failUnlock = false;
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('withMemoryLock', () => {
  it('holds memory.lock for the duration of work and releases it afterwards', async () => {
    const dir = makeDir();
    const lock = join(dir, 'memory.lock');
    const result = await withMemoryLock(dir, async () => {
      expect(existsSync(lock)).toBe(true);
      expect(readFileSync(lock, 'utf8')).toContain('"pid"');
      return 'done';
    });
    expect(result).toBe('done');
    expect(existsSync(lock)).toBe(false);
  });

  it('releases the lock when work throws', async () => {
    const dir = makeDir();
    await expect(
      withMemoryLock(dir, async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    await expect(withMemoryLock(dir, async () => 'retry')).resolves.toBe('retry');
  });

  it('reports a held lock as a structured Conflict without running work', async () => {
    const dir = makeDir();
    writeFileSync(join(dir, 'memory.lock'), '{"pid":1}');
    let ran = false;
    await expect(
      withMemoryLock(dir, async () => {
        ran = true;
      })
    ).rejects.toMatchObject({ code: 'Conflict' });
    expect(ran).toBe(false);
    try {
      await withMemoryLock(dir, async () => 'x');
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryError);
      expect((error as MemoryError).message).toContain('lock_held');
      expect((error as MemoryError).message).toContain('retry');
    }
  });

  it('rejects a concurrent in-process writer while the lock is held', async () => {
    const dir = makeDir();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const first = withMemoryLock(dir, async () => {
      entered();
      await gate;
      return 'first';
    });
    await started;
    await expect(withMemoryLock(dir, async () => 'second')).rejects.toMatchObject({
      code: 'Conflict',
    });
    release();
    await expect(first).resolves.toBe('first');
    await expect(withMemoryLock(dir, async () => 'third')).resolves.toBe('third');
  });

  it('recovers a stale lock left behind by a crashed process', async () => {
    const dir = makeDir();
    const lock = join(dir, 'memory.lock');
    writeOldLock(lock, deadPid());
    await expect(withMemoryLock(dir, async () => 'recovered')).resolves.toBe('recovered');
    expect(existsSync(lock)).toBe(false);
  });

  it('does not reclaim an old lock whose owner process is still alive', async () => {
    const dir = makeDir();
    const lock = join(dir, 'memory.lock');
    writeOldLock(lock, process.pid);
    await expect(withMemoryLock(dir, async () => 'never')).rejects.toMatchObject({
      code: 'Conflict',
    });
    expect(existsSync(lock)).toBe(true);
    expect(JSON.parse(readFileSync(lock, 'utf8')).token).toBe('other');
  });

  it('does not reclaim a fresh lock even when its owner is dead', async () => {
    const dir = makeDir();
    const lock = join(dir, 'memory.lock');
    writeOldLock(lock, deadPid(), 1000);
    await expect(withMemoryLock(dir, async () => 'never')).rejects.toMatchObject({
      code: 'Conflict',
    });
    expect(existsSync(lock)).toBe(true);
  });

  it('cleans up a partially initialized lock when writing its metadata fails', async () => {
    const dir = makeDir();
    const lock = join(dir, 'memory.lock');
    control.failLockWrite = true;
    await expect(withMemoryLock(dir, async () => 'never')).rejects.toMatchObject({
      code: 'Unavailable',
    });
    expect(existsSync(lock)).toBe(false);
    await expect(withMemoryLock(dir, async () => 'ok')).resolves.toBe('ok');
  });

  it('does not swallow a lock release failure', async () => {
    const dir = makeDir();
    const lock = join(dir, 'memory.lock');
    control.failUnlock = true;
    await expect(withMemoryLock(dir, async () => 'done')).rejects.toMatchObject({
      code: 'Unavailable',
    });
    expect(existsSync(lock)).toBe(true);
  });

  it('does not let unrelated directories block each other', async () => {
    const a = makeDir();
    const b = makeDir();
    const results = await Promise.all([
      withMemoryLock(a, async () => 'a'),
      withMemoryLock(b, async () => 'b'),
    ]);
    expect(results).toEqual(['a', 'b']);
  });

  it('refuses a symlinked lock file without touching its target', async () => {
    const dir = makeDir();
    const outside = makeDir();
    const target = join(outside, 'target.txt');
    writeFileSync(target, 'outside');
    const lock = join(dir, 'memory.lock');
    mkdirSync(join(dir, 'x'), { recursive: true });
    linkFileSync(target, lock);
    await expect(withMemoryLock(dir, async () => 'never')).rejects.toMatchObject({
      code: 'ScopeDenied',
    });
    expect(readFileSync(target, 'utf8')).toBe('outside');
  });
});
