import { describe, expect, it } from 'vitest';
import { normalizeClaimPath, WriteClaims } from './claims';

describe('normalizeClaimPath', () => {
  it('normalizes relative posix and windows separators', () => {
    expect(normalizeClaimPath('src/./a//b/')).toBe('src/a/b');
    expect(normalizeClaimPath('src\\ui\\App.tsx')).toBe('src/ui/App.tsx');
    expect(normalizeClaimPath('.')).toBe('.');
    expect(normalizeClaimPath('./')).toBe('.');
    expect(normalizeClaimPath('')).toBe('.');
  });

  it('rejects absolute paths, drive letters, and parent traversals', () => {
    expect(normalizeClaimPath('/etc/passwd')).toBeNull();
    expect(normalizeClaimPath('\\windows\\system32')).toBeNull();
    expect(normalizeClaimPath('C:\\repo\\file.ts')).toBeNull();
    expect(normalizeClaimPath('c:/repo/file.ts')).toBeNull();
    expect(normalizeClaimPath('..')).toBeNull();
    expect(normalizeClaimPath('../outside.ts')).toBeNull();
    expect(normalizeClaimPath('src/../../outside.ts')).toBeNull();
  });
});

describe('WriteClaims', () => {
  it('claims disjoint paths and checks allows accurately', () => {
    const claims = new WriteClaims();
    expect(claims.claim('frontend', ['src/ui/', 'src/styles/app.css'])).toEqual({
      status: 'claimed',
      paths: ['src/ui', 'src/styles/app.css'],
    });
    expect(claims.claim('backend', ['src/api'])).toEqual({
      status: 'claimed',
      paths: ['src/api'],
    });

    expect(claims.allows('frontend', 'src/ui/Button.tsx')).toBe(true);
    expect(claims.allows('frontend', 'src/ui')).toBe(true);
    expect(claims.allows('frontend', 'src/ui-kit/Button.tsx')).toBe(false);
    expect(claims.allows('frontend', 'src/api/index.ts')).toBe(false);
    expect(claims.allows('frontend', '../outside.ts')).toBe(false);
    expect(claims.allows('backend', 'src/api/routes.ts')).toBe(true);
  });

  it('detects parent/child and root overlaps and rolls back atomically', () => {
    const claims = new WriteClaims();
    claims.claim('a', ['src/ui']);

    // First path is free, second overlaps: neither should be claimed.
    const result = claims.claim('b', ['docs/readme.md', 'src/ui/Button.tsx']);
    expect(result).toEqual({
      status: 'taken',
      path: 'src/ui/Button.tsx',
      heldBy: { owner: 'a', path: 'src/ui' },
    });
    expect(claims.allows('b', 'docs/readme.md')).toBe(false);

    // Claiming parent or root when another worker holds a child fails.
    expect(claims.claim('b', ['src'])).toMatchObject({ status: 'taken' });
    expect(claims.claim('b', ['.'])).toMatchObject({ status: 'taken' });
  });

  it('rejects outside paths atomically without leaving partial claims', () => {
    const claims = new WriteClaims();
    expect(claims.claim('a', ['src/ok.ts', '../escape.ts'])).toEqual({
      status: 'outside',
      path: '../escape.ts',
    });
    expect(claims.list()).toEqual([]);
  });

  it('supports idempotent re-claims and partial or full release', () => {
    const claims = new WriteClaims();
    claims.claim('a', ['src/a.ts', 'src/b.ts']);
    claims.claim('a', ['src/a.ts']);
    expect(claims.list()).toHaveLength(2);

    claims.release('a', ['src/a.ts']);
    expect(claims.allows('a', 'src/a.ts')).toBe(false);
    expect(claims.allows('a', 'src/b.ts')).toBe(true);

    claims.release('a');
    expect(claims.list()).toEqual([]);
    expect(claims.claim('b', ['src/b.ts'])).toEqual({
      status: 'claimed',
      paths: ['src/b.ts'],
    });
  });
});
