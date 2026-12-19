import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Scope } from '@shared/memory/types';
import { MemoryError } from '@shared/memory/types';

const STORAGE_DIR = 'knowledge-memory';
const PROJECT_KEY = /^[0-9a-f]{64}$/;

export function isProjectKey(value: unknown): value is string {
  return typeof value === 'string' && PROJECT_KEY.test(value);
}

function absolutePath(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0'))
    throw new MemoryError('InvalidArguments', `${label} must be a valid path`);
  if (!path.isAbsolute(value))
    throw new MemoryError('InvalidArguments', `${label} must be an absolute path`);
  if (value.split(/[\\/]+/).some((segment) => segment === '.' || segment === '..'))
    throw new MemoryError('InvalidArguments', `${label} must not contain traversal segments`);
  return path.normalize(value);
}

function lstatMaybe(file: string) {
  try {
    return lstatSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw new MemoryError('Unavailable', `cannot inspect memory path (${code ?? 'error'})`);
  }
}

/** Validate that `target` is inside this user's memory storage and no component is a link. */
export function assertSafePath(userData: string, target: string): void {
  const base = absolutePath(userData, 'userData');
  const resolved = absolutePath(target, 'target');
  const root = path.join(base, STORAGE_DIR);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative))
    throw new MemoryError('ScopeDenied', 'path is outside memory storage');

  const rootStat = lstatMaybe(root);
  if (rootStat?.isSymbolicLink()) throw new MemoryError('ScopeDenied', 'symlinked memory storage');
  if (rootStat && !rootStat.isDirectory())
    throw new MemoryError('InvalidFile', 'memory storage is not a directory');

  if (!relative) return;
  let current = root;
  for (const segment of relative.split(path.sep)) {
    if (!segment) continue;
    if (segment === '.' || segment === '..')
      throw new MemoryError('ScopeDenied', 'path traversal is forbidden');
    current = path.join(current, segment);
    const info = lstatMaybe(current);
    if (info?.isSymbolicLink()) throw new MemoryError('ScopeDenied', 'symlinked memory path');
  }
}

export async function ensureSafeDirectory(userData: string, target: string): Promise<void> {
  assertSafePath(userData, target);
  try {
    await mkdir(target, { recursive: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'ENOTDIR')
      throw new MemoryError('InvalidFile', 'memory directory is not writable');
    throw new MemoryError('Unavailable', `cannot create memory directory (${code ?? 'error'})`);
  }
  assertSafePath(userData, target);
  const info = lstatMaybe(target);
  if (info?.isSymbolicLink()) throw new MemoryError('ScopeDenied', 'symlinked memory path');
  if (!info?.isDirectory())
    throw new MemoryError('InvalidFile', 'memory directory is not a directory');
}

/**
 * Stable project identity: a Git repository (identified only by the `.git`
 * marker in an ancestor, never by invoking git) hashes its canonical root;
 * other directories hash with the `directory:` prefix so `git init` cannot
 * reuse the plain-directory key.
 */
export function projectKeyForRoot(canonicalRoot: string): string {
  const start = absolutePath(canonicalRoot, 'canonicalRoot');
  let current = start;
  for (;;) {
    const marker = path.join(current, '.git');
    if (lstatMaybe(marker)) return sha256(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return sha256(`directory:${start}`);
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function scopeDirectory(userData: string, scope: Scope, projectKey?: string): string {
  const base = absolutePath(userData, 'userData');
  const root = path.join(base, STORAGE_DIR);
  let directory: string;
  if (scope === 'global') {
    if (projectKey !== undefined)
      throw new MemoryError('InvalidArguments', 'global scope takes no projectKey');
    directory = path.join(root, 'global');
  } else if (scope === 'project') {
    if (!isProjectKey(projectKey))
      throw new MemoryError(
        'InvalidArguments',
        'project scope requires a 64-character lowercase hex projectKey'
      );
    directory = path.join(root, 'projects', projectKey);
  } else {
    throw new MemoryError('InvalidArguments', 'scope must be global or project');
  }
  assertSafePath(base, directory);
  return directory;
}
