import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { computeStaleSources, computeWikiContentVersion, validWikiSlug } from './wikiHash';

const sha256 = (input: string | Uint8Array) => createHash('sha256').update(input).digest('hex');

describe('validWikiSlug', () => {
  it('accepts canonical lower-case slugs and rejects everything else', () => {
    for (const slug of ['a', '0', 'a-b', 'page-1', 'a'.repeat(64)]) {
      expect(validWikiSlug(slug)).toBe(true);
    }
    for (const slug of ['', '-a', 'A', 'a_b', 'a b', 'a/b', '..', 'a'.repeat(65), '中文']) {
      expect(validWikiSlug(slug)).toBe(false);
    }
  });
});

describe('computeWikiContentVersion', () => {
  it('hashes slug-sorted raw bytes deterministically', async () => {
    const a = await computeWikiContentVersion({ b: 'B', a: 'A' });
    const b = await computeWikiContentVersion({ a: 'A', b: 'B' });
    expect(a).toBe(b);
    expect(a).toBe(sha256(Buffer.from('a\0A\0b\0B\0', 'utf8')));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('treats strings and UTF-8 bytes equivalently and handles binary/null bytes', async () => {
    const bytes = new Uint8Array([0, 255, 1, 2]);
    const fromBytes = await computeWikiContentVersion({ 'p-1': bytes });
    const fromString = await computeWikiContentVersion({ 'p-1': 'x' });
    const expectedBytes = new Uint8Array([...new TextEncoder().encode('p-1'), 0, 0, 255, 1, 2, 0]);
    expect(fromBytes).toBe(sha256(expectedBytes));
    expect(fromString).toBe(sha256(Buffer.from('p-1\0x\0', 'utf8')));
    expect(await computeWikiContentVersion({})).toBe(sha256(''));
  });
});

describe('computeStaleSources', () => {
  it('reports each changed source in expected order without collapsing classes', () => {
    const expected = {
      'project:k:n0001': 'h1',
      'project:k:n0002': 'h2',
      'project:k:n0003': 'h3',
      'project:k:n0004': 'h4',
      'project:k:n0005': 'h5',
      'project:k:n0006': 'h6',
    };
    const current: Record<string, string | 'invalidated' | 'unreadable' | 'error' | undefined> = {
      'project:k:n0001': 'h1',
      'project:k:n0002': 'changed',
      'project:k:n0003': 'invalidated',
      'project:k:n0004': 'unreadable',
      'project:k:n0005': 'error',
      'project:k:n0006': undefined,
      'project:k:n9999': 'ignored',
    };
    expect(computeStaleSources(expected, current)).toEqual([
      { ref: 'project:k:n0002', reason: 'modified' },
      { ref: 'project:k:n0003', reason: 'invalidated' },
      { ref: 'project:k:n0004', reason: 'unreadable' },
      { ref: 'project:k:n0005', reason: 'error' },
      { ref: 'project:k:n0006', reason: 'deleted' },
    ]);
    expect(computeStaleSources({}, {})).toEqual([]);
  });
});
