import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryError } from '@shared/memory/types';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupLinks, linkDirSync } from '../../../../test/helpers/windowsLink';
import { projectKeyForRoot, scopeDirectory } from './paths';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const roots: string[] = [];

function makeRoot(prefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

afterEach(() => {
  cleanupLinks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('projectKeyForRoot', () => {
  it('hashes a plain directory with the directory prefix', () => {
    const root = makeRoot('memory-plain-');
    const key = projectKeyForRoot(root);
    expect(key).toBe(sha256(`directory:${root}`));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('walks up to the nearest .git directory or file without calling git', () => {
    const root = makeRoot('memory-git-');
    mkdirSync(join(root, '.git'));
    const nested = join(root, 'packages', 'app', 'src');
    mkdirSync(nested, { recursive: true });
    expect(projectKeyForRoot(nested)).toBe(sha256(root));
    expect(projectKeyForRoot(root)).toBe(sha256(root));

    const fileRoot = makeRoot('memory-gitfile-');
    writeFileSync(join(fileRoot, '.git'), 'gitdir: ../elsewhere\n');
    const child = join(fileRoot, 'child');
    mkdirSync(child);
    expect(projectKeyForRoot(child)).toBe(sha256(fileRoot));
  });

  it('changes the key when a plain directory becomes a git repository', () => {
    const root = makeRoot('memory-init-');
    const before = projectKeyForRoot(root);
    mkdirSync(join(root, '.git'));
    const after = projectKeyForRoot(root);
    expect(after).toBe(sha256(root));
    expect(after).not.toBe(before);
  });

  it('rejects relative and parent-traversing roots', () => {
    for (const bad of ['relative/root', '../root', 'C:\\Windows\\..\\escape']) {
      expect(() => projectKeyForRoot(bad)).toThrowError(MemoryError);
      try {
        projectKeyForRoot(bad);
      } catch (error) {
        expect((error as MemoryError).code).toBe('InvalidArguments');
      }
    }
  });
});

describe('scopeDirectory', () => {
  it('derives global and project scope directories under knowledge-memory', () => {
    const userData = makeRoot('memory-userdata-');
    const key = 'a'.repeat(64);
    expect(scopeDirectory(userData, 'global')).toBe(join(userData, 'knowledge-memory', 'global'));
    expect(scopeDirectory(userData, 'project', key)).toBe(
      join(userData, 'knowledge-memory', 'projects', key)
    );
  });

  it('enforces the 64-char lowercase hex project key and scope pairing', () => {
    const userData = makeRoot('memory-userdata-');
    const badKeys = ['..', 'x'.repeat(64), 'A'.repeat(64), 'a'.repeat(63), `${'a'.repeat(64)}/x`];
    for (const key of [...badKeys, undefined]) {
      expect(() => scopeDirectory(userData, 'project', key)).toThrowError(MemoryError);
      try {
        scopeDirectory(userData, 'project', key);
      } catch (error) {
        expect((error as MemoryError).code).toBe('InvalidArguments');
      }
    }
    expect(() => scopeDirectory(userData, 'global', 'a'.repeat(64))).toThrowError(MemoryError);
    expect(() => scopeDirectory(userData, 'other' as never)).toThrowError(MemoryError);
  });

  it('refuses symlinked storage components', () => {
    const userData = makeRoot('memory-symlink-');
    const outside = makeRoot('memory-outside-');
    linkDirSync(outside, join(userData, 'knowledge-memory'));
    try {
      scopeDirectory(userData, 'global');
      throw new Error('expected scopeDirectory to reject a symlinked root');
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryError);
      expect((error as MemoryError).code).toBe('ScopeDenied');
    }

    rmSync(join(userData, 'knowledge-memory'), { recursive: true, force: true });
    const key = 'b'.repeat(64);
    mkdirSync(join(userData, 'knowledge-memory', 'projects'), { recursive: true });
    linkDirSync(outside, join(userData, 'knowledge-memory', 'projects', key));
    try {
      scopeDirectory(userData, 'project', key);
      throw new Error('expected scopeDirectory to reject a symlinked scope');
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryError);
      expect((error as MemoryError).code).toBe('ScopeDenied');
    }
  });
});
