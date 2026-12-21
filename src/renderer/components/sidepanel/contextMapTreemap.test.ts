import { describe, expect, it } from 'vitest';
import { type ContextMapClass, tilesOf } from './contextMapTreemap';

describe('contextMapTreemap', () => {
  it('lays out used classes plus free-space tile inside bounds', () => {
    const classes: ContextMapClass[] = [
      { key: 'policy', label: 'Policy', tokens: 12000 },
      { key: 'tools', label: 'Tools', tokens: 8000 },
      { key: 'conversation', label: 'Conversation', tokens: 1500 },
    ];
    const tiles = tilesOf(classes, 21500, 128000, 355, 170);
    expect(tiles.map((t) => t.key).sort()).toEqual(['conversation', 'free', 'policy', 'tools']);
    for (const tile of tiles) {
      expect(tile.w).toBeGreaterThan(0);
      expect(tile.h).toBeGreaterThan(0);
      expect(tile.x + tile.w).toBeLessThanOrEqual(355.01);
      expect(tile.y + tile.h).toBeLessThanOrEqual(170.01);
    }
    const free = tiles.find((t) => t.free);
    expect(free?.tokens).toBe(106500);
  });

  it('omits free tile when used meets or exceeds capacity', () => {
    const classes: ContextMapClass[] = [
      { key: 'conversation', label: 'Conversation', tokens: 100 },
    ];
    const tiles = tilesOf(classes, 100, 100, 300, 150);
    expect(tiles.some((t) => t.free)).toBe(false);
  });

  it('does not fabricate free space for an empty context without a known capacity', () => {
    expect(tilesOf([], 0, 0, 300, 150)).toEqual([]);
    expect(tilesOf([], 0, 1000, 300, 150)).toMatchObject([{ x: 0, w: 300, tokens: 1000 }]);
  });

  it('places large items separately and gathers the small ones within their class', () => {
    const items = [
      ...Array.from({ length: 10 }, (_, i) => ({ label: `small ${i}`, count: 1, tokens: 10 })),
      { label: 'Search', count: 3, tokens: 300 },
      { label: 'Search', count: 2, tokens: 600 },
    ];
    const classes: ContextMapClass[] = [
      { key: 'tools', label: 'Tools', tokens: 1000, items },
      { key: 'results', label: 'Results', tokens: 500, items: [items[10]] },
    ];
    const tiles = tilesOf(classes, 1500, 3000, 355, 180);
    const tools = tiles.filter((t) => t.kind === 'tools');
    expect(tools.map((t) => t.tokens)).toEqual([600, 300, 100]);
    expect(tools.map((t) => t.items.length)).toEqual([1, 1, 10]);
    expect(new Set(tiles.map((t) => t.key)).size).toBe(tiles.length);
    expect(tiles.find((t) => t.kind === 'results')?.tokens).toBe(500);
    expect(tiles.find((t) => t.free)?.tokens).toBe(1500);
    expect(items[0].label).toBe('small 0');
    expect(tiles.reduce((sum, tile) => sum + tile.w * tile.h, 0)).toBeCloseTo(355 * 180);
    for (const tile of tiles) {
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.x + tile.w).toBeLessThanOrEqual(355.01);
      expect(tile.y + tile.h).toBeLessThanOrEqual(180.01);
    }
  });

  it('caps subdivisions and keeps every positive row when a narrow class cannot split', () => {
    const items = Array.from({ length: 18 }, (_, i) => ({ label: `${i}`, count: 1, tokens: 10 }));
    items.push({ label: 'empty', count: 1, tokens: 0 });
    const classes: ContextMapClass[] = [{ key: 'tools', label: 'Tools', tokens: 180, items }];
    const wide = tilesOf(classes, 180, 180, 800, 180);
    expect(wide).toHaveLength(13);
    expect(wide.filter((t) => t.items.length === 1)).toHaveLength(12);
    expect(wide.find((t) => t.items.length > 1)?.items).toHaveLength(6);
    const narrow = tilesOf(classes, 180, 180, 55, 45);
    expect(narrow.map((t) => t.key)).toEqual(['tools']);
    expect(narrow[0].items).toHaveLength(18);
  });
});
