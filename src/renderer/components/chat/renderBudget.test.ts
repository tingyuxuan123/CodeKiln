import { describe, expect, it } from 'vitest';
import { diffBudgetPolicy, highlightPolicy } from './renderBudget';

describe('snippet budget', () => {
  it('includes both hard boundaries and protects pathological lines and live text', () => {
    expect(highlightPolicy('x\n'.repeat(1499))).toBe('worker');
    expect(highlightPolicy('x\n'.repeat(1500))).toBe('plain');
    const max = `${'x'.repeat(99)}\n`.repeat(600);
    expect(highlightPolicy(max)).toBe('worker');
    expect(highlightPolicy(`${max}x`)).toBe('plain');
    expect(highlightPolicy(`start\n${'x'.repeat(4097)}\nend`)).toBe('plain');
    expect(highlightPolicy('x\n'.repeat(200))).toBe('worker');
    expect(highlightPolicy(`${'x'.repeat(4000)}\n${'x'.repeat(4000)}`)).toBe('worker');
    expect(highlightPolicy('x', true)).toBe('plain');
  });
});

describe('inline diff budget', () => {
  const stats = { largeRewrite: true, firstChangedLine: 2, added: 1, removed: 1 } as const;
  const full = { oldText: 'same\r\na\r\ntail', newText: 'same\nb\ntail', stats };
  it('requires an exact range on complete text, including terminal newline', () => {
    expect(diffBudgetPolicy(full)).toEqual({ mode: 'replacement', rewrite: stats });
    expect(diffBudgetPolicy({ ...full, truncated: true }).mode).toBe('preview');
    expect(diffBudgetPolicy({ ...full, newText: 'same\nb\ntail\n' }).mode).toBe('regular');
    expect(diffBudgetPolicy({ ...full, stats: { ...stats, firstChangedLine: 200 } }).mode).toBe(
      'regular'
    );
  });
  it('bounds work even when the projection has no stats', () => {
    expect(
      diffBudgetPolicy({ oldText: 'a\n'.repeat(1000), newText: 'b\n'.repeat(1000) }).mode
    ).toBe('bounded');
    expect(diffBudgetPolicy({ oldText: '', newText: 'x'.repeat(1000000) }).mode).toBe('preview');
  });
});
