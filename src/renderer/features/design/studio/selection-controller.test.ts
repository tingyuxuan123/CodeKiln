import { describe, expect, it } from 'vitest';
import type { ElementTree } from '../vetta/src/canvas/LayerList';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import {
  findArtboardRoot,
  meaningfulAncestors,
  resolveStudioHit,
  studioParentOf,
} from './selection-controller';

const frame = { width: 455, height: 838 };
const root: EditableLayer = {
  index: 0,
  line: 1,
  kind: 'group',
  style: { left: 0, top: 0, ...frame },
};
const row = (index: number, path: number[], branch = false, simple = false) => ({
  key: String(index),
  path,
  branch,
  simple,
});
const page: ElementTree = [row(0, [], true), row(1, [0]), row(2, [0])];
const card: ElementTree = [
  row(0, [], true),
  row(1, [0], true, true),
  row(2, [0, 1], true),
  row(3, [0, 1, 2], true),
  row(4, [0, 1, 2, 3]),
  row(5, [0, 1, 2]),
  row(6, [0]),
];
const click = { enter: false, deep: false };

describe('Studio artboard selection', () => {
  it('hides only a single full-frame branch, allowing for measured rounding', () => {
    expect(findArtboardRoot([root], page, frame)).toBe(0);
    const inset = { ...root, style: { left: 1, top: 1, width: 453, height: 836 } };
    expect(findArtboardRoot([inset], page, frame)).toBe(0);
    expect(findArtboardRoot([root], undefined, frame)).toBeNull();
    expect(findArtboardRoot([], [], frame)).toBeNull();
    expect(findArtboardRoot([{ ...root, kind: 'image' }], [row(0, [])], frame)).toBeNull();
    expect(findArtboardRoot([root], [row(0, [])], frame)).toBeNull();
    expect(findArtboardRoot([root], [...page, row(3, [])], frame)).toBeNull();
    for (const [key, value] of Object.entries({ top: 2, left: 2, width: 452, height: 835 })) {
      const style = { ...root.style, [key]: value };
      expect(findArtboardRoot([{ ...root, style }], page, frame)).toBeNull();
    }
  });

  it('picks the button or text on frame-66, never its background, even through groups', () => {
    expect(resolveStudioHit([1, 0], page, 0, click)).toBe(1);
    expect(resolveStudioHit([2, 0], page, 0, { ...click, current: 1 })).toBe(2);
    expect(resolveStudioHit([0], page, 0, click)).toBeNull();
    expect(resolveStudioHit([0], page, 0, { ...click, deep: true })).toBeNull();
    expect(resolveStudioHit([], page, 0, click)).toBeNull();
    expect(resolveStudioHit([0], undefined, null, click)).toBe(0);
    expect(resolveStudioHit([0], [row(0, [])], null, click)).toBe(0);
  });

  it('uses semantic depth for ordinary hits, drill-down, sibling changes and Escape', () => {
    const stack = [4, 3, 2, 1, 0];
    expect(resolveStudioHit(stack, card, 0, click)).toBe(2);
    expect(resolveStudioHit(stack, card, 0, { ...click, current: 2 })).toBe(2);
    expect(resolveStudioHit(stack, card, 0, { ...click, current: 2, enter: true })).toBe(3);
    expect(resolveStudioHit(stack, card, 0, { ...click, current: 3, enter: true })).toBe(4);
    expect(resolveStudioHit(stack, card, 0, { ...click, current: 4 })).toBe(4);
    expect(resolveStudioHit([5, 2, 1, 0], card, 0, { ...click, current: 3 })).toBe(5);
    expect(resolveStudioHit(stack, card, 0, { ...click, current: 5 })).toBe(3);
    expect(resolveStudioHit(stack, card, 0, { ...click, current: 6 })).toBe(2);
    expect(resolveStudioHit(stack, card, 0, { ...click, deep: true })).toBe(4);
    expect(resolveStudioHit([1, 0], card, 0, click)).toBeNull();
    expect(meaningfulAncestors(4, card, 0)).toEqual([2, 3]);
    expect([4, 3, 2].map((i) => studioParentOf(i, card, 0))).toEqual([3, 2, null]);
  });

  it('preserves a multi-selection only within the frontmost hit branch', () => {
    const stack = [4, 3, 2, 1, 0];
    const selected = new Set([3, 6]);
    const multi = { ...click, current: 6, selected };
    expect(resolveStudioHit(stack, card, 0, multi)).toBe(3);
    expect(resolveStudioHit([3, 2, 1, 0], card, 0, multi)).toBe(3);
    expect(resolveStudioHit(stack, card, 0, { ...multi, deep: true })).toBe(4);
    expect(resolveStudioHit([6, 4, 3, 2, 0], card, 0, multi)).toBe(6);
    expect(resolveStudioHit([5, 3, 2, 0], card, 0, multi)).toBe(2);
  });
});
