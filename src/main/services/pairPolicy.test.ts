import { describe, expect, it } from 'vitest';
import { parsePairFileCommand, sliceHistory } from './pairPolicy';

describe('local file adapter boundary', () => {
  it('accepts only bounded opaque session/file identities, never paths', () => {
    const base = {
      type: 'file-read',
      requestId: 'r',
      target: { sessionId: 's' },
      fileId: 'a'.repeat(64),
      offset: 0,
    };
    expect(parsePairFileCommand(base)).toEqual(base);
    for (const value of [
      { ...base, path: '/etc/passwd' },
      { ...base, target: { sessionId: 's', root: '/' } },
      { ...base, offset: NaN },
      { ...base, offset: 0.5 },
      { ...base, fileId: '../file' },
      { ...base, requestId: '' },
    ]) {
      expect(parsePairFileCommand(value)).toBeNull();
    }
  });
  it('returns bounded history with its absolute base index', () => {
    expect(sliceHistory(['a', 'b', 'c'], 2)).toEqual({ messages: ['a', 'b'], baseIndex: 0 });
    expect(sliceHistory(['a'], 0)).toEqual({ messages: [], baseIndex: 0 });
  });
});
