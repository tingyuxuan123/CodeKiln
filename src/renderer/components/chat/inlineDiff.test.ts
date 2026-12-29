import { expect, it } from 'vitest';
import { parseInlineDiff } from './inlineDiff';

it('parses exact replacements once, preserving real CRLF line ranges and content keys', () => {
  const full = {
    path: 'x.ts',
    oldText: 'head\r\na\r\nsame\r\nb\r\n',
    newText: 'head\nc\nsame\nd',
    stats: { firstChangedLine: 2, removed: 3, added: 3, largeRewrite: true } as const,
  };
  const first = parseInlineDiff(full);
  expect(first?.fileDiff?.hunks[0]).toMatchObject({
    additionStart: 2,
    deletionStart: 2,
    additionLines: 3,
    deletionLines: 3,
  });
  expect(first?.fileDiff?.cacheKey).toContain(':rewrite');
  expect(first?.fileDiff?.cacheKey).not.toBe(
    parseInlineDiff({ ...full, newText: 'z' })?.fileDiff?.cacheKey
  );
  expect(parseInlineDiff({ ...full, truncated: true })?.fileDiff).toBeUndefined();
});

it('preserves new, removed and newline-only changes', () => {
  const parse = (oldText: string, newText: string) =>
    parseInlineDiff({ path: 'x.ts', oldText, newText })?.fileDiff;
  expect(parse('', 'a\n')?.additionLines).toEqual(['a\n']);
  expect(parse('a', '')?.deletionLines).toEqual(['a']);
  expect(parse('a', 'a\n')?.hunks).toHaveLength(1);
  expect(parse('a\r\n', 'a\n')?.hunks).toHaveLength(0);
});
it('keeps small changes in long files and bounds the DOM for large rewrites', () => {
  const path = 'x.ts';
  const oldText = 'a\n'.repeat(1000);
  expect(
    parseInlineDiff({ path, oldText, newText: `${oldText}b` })?.fileDiff?.hunks[0].additionStart
  ).toBeGreaterThan(990);
  expect(
    parseInlineDiff({ path, oldText, newText: 'b\n'.repeat(1000) })?.replacement
  ).toMatchObject({ removed: 1000, added: 1000 });
});

it('keeps the trailing newline of large additions and deletions in the simplified preview', () => {
  const path = 'new.txt',
    text = 'line\n'.repeat(300);
  expect(parseInlineDiff({ path, oldText: '', newText: text })?.preview?.newText).toBe(text);
  expect(parseInlineDiff({ path, oldText: text, newText: '' })?.preview?.oldText).toBe(text);
});
