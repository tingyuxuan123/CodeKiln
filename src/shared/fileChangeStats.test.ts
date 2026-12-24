import { describe, expect, it, vi } from 'vitest';
import { fileChangeStats } from './fileChangeStats';

describe('fileChangeStats', () => {
  it('keeps the exact changed range on a budgeted full rewrite with common margins', () => {
    // Model a slow edit graph without making regression tests actually run a quadratic diff.
    let time = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (time += 1000));
    try {
      const oldText = `head\n${'old\n'.repeat(500)}tail\n`;
      const newText = `head\n${'new\n'.repeat(501)}tail\n`;
      expect(fileChangeStats(oldText, newText)).toEqual({
        added: 501,
        removed: 500,
        firstChangedLine: 2,
        largeRewrite: true,
      });
    } finally {
      clock.mockRestore();
    }
  });
});
