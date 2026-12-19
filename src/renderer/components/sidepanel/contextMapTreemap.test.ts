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
});
