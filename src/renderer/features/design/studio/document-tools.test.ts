import { describe, expect, it, vi } from 'vitest';
import { cropRegion, findDesignMatches, restoreView } from './document-tools';

const frames = [
  { id: 'a', title: 'New plan' },
  { id: 'bad', title: 'Other' },
  { id: 'b', title: 'DAY TWO' },
];
const source = `export default function F(){return <div><p data-layer-name="New label">New text</p><span>{'day two'}</span>{rows.map(x=><div>{x}</div>)}</div>}`;
describe('document find', () => {
  it('indexes frame titles, literal layer names and text, survives a bad sibling and never indexes code', async () => {
    const read = vi.fn(async (id: string) => {
      if (id === 'bad') throw Error('gone');
      return id === 'a' ? source : 'export default () => <section>More new</section>';
    });
    const hits = await findDesignMatches(frames, read, ' new ', new AbortController().signal);
    expect(hits.map((h) => [h.frameId, h.label])).toEqual([
      ['a', 'New plan'],
      ['a', 'New label'],
      ['b', 'More new'],
    ]);
    expect(hits[1].source).toMatch(/^frames\/a\.tsx:1:\d+$/);
    expect(
      (await findDesignMatches(frames, read, 'DAY two', new AbortController().signal)).map(
        (h) => h.frameId
      )
    ).toEqual(['a', 'b']);
    expect(await findDesignMatches(frames, read, 'rows.map', new AbortController().signal)).toEqual(
      []
    );
  });
  it('cancels stale scans before the next read; returning restores exact view and still-existing selection', async () => {
    const controller = new AbortController();
    const read = vi.fn(async () => {
      controller.abort();
      return source;
    });
    expect(await findDesignMatches(frames, read, 'New', controller.signal)).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    const state = {
      viewport: { x: 100, y: -30, zoom: 0.32 },
      ids: ['b'],
      targets: ['1.1:abcd1234'],
    };
    expect(restoreView(state, frames)).toEqual(state);
    expect(restoreView(state, frames.slice(0, 1))).toEqual({ ...state, ids: [], targets: [] });
  });
});

describe('selection crop', () => {
  const frame = { width: 320, height: 500 };
  it('maps CSS bounds through the actual raster ratio, clips and rounds outwards', () => {
    expect(
      cropRegion(
        frame,
        { width: 640, height: 1000 },
        { x: -3.1, y: 9.2, width: 13.8, height: 211 },
        3
      )
    ).toEqual({ sx: 0, sy: 18, sw: 22, sh: 423, width: 32, height: 633 });
    expect(cropRegion(frame, { width: 320, height: 500 }, undefined, 2)).toEqual({
      sx: 0,
      sy: 0,
      sw: 320,
      sh: 500,
      width: 640,
      height: 1000,
    });
  });
  it('rejects empty, outside, non-finite and unbounded export requests', () => {
    for (const x of [NaN, Infinity, 400, -80])
      expect(cropRegion(frame, frame, { x, y: 0, width: 20, height: 10 }, 1)).toBeNull();
    expect(cropRegion(frame, frame, undefined, 0)).toBeNull();
    expect(cropRegion({ width: 10000, height: 10000 }, frame, undefined, 3)).toBeNull();
  });
});
