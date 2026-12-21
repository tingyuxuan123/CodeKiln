// Layout adapted from ruagent's treemap.ts, based on yetone/magpie's
// internal/gui/assets/context.js (e5c2eb9415011e668b20baca25f364bc47402d6b).
// Copyright (c) 2026 yetone
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

export type ContextMapKind =
  | 'policy'
  | 'tools'
  | 'memory'
  | 'history'
  | 'conversation'
  | 'results'
  | 'runtime';

export interface ContextMapItem {
  label: string;
  count: number;
  tokens: number;
}

export interface ContextMapClass {
  key: ContextMapKind;
  label: string;
  tokens: number;
  items?: ContextMapItem[];
}

type ItemRow = ContextMapItem & { key: string; kind: ContextMapKind };

export interface ContextMapTile {
  key: string;
  kind: ContextMapKind | '';
  label: string;
  free?: boolean;
  items: ItemRow[];
  tokens: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

type Placed<T> = { a: T; x: number; y: number; w: number; h: number };

function squarify<T extends { v: number }>(
  input: T[],
  startX: number,
  startY: number,
  startW: number,
  startH: number
): Placed<T>[] {
  const out: Placed<T>[] = [];
  const vals = input.filter((a) => a.v > 0);
  const total = vals.reduce((s, a) => s + a.v, 0);
  if (!total || startW <= 0 || startH <= 0) return out;
  let x = startX;
  let y = startY;
  let w = startW;
  let h = startH;
  const k = (w * h) / total;

  const worst = (row: T[], side: number) => {
    let sum = 0;
    let hi = 0;
    let lo = Number.POSITIVE_INFINITY;
    for (const a of row) {
      const s = a.v * k;
      sum += s;
      hi = Math.max(hi, s);
      lo = Math.min(lo, s);
    }
    return Math.max((side * side * hi) / (sum * sum), (sum * sum) / (side * side * lo));
  };

  const lay = (row: T[]) => {
    const sum = row.reduce((s, a) => s + a.v * k, 0);
    if (w >= h) {
      const cw = sum / h;
      let cy = y;
      for (const a of row) {
        const ch = (a.v * k) / cw;
        out.push({ a, x, y: cy, w: cw, h: ch });
        cy += ch;
      }
      x += cw;
      w -= cw;
    } else {
      const rh = sum / w;
      let cx = x;
      for (const a of row) {
        const cw = (a.v * k) / rh;
        out.push({ a, x: cx, y, w: cw, h: rh });
        cx += cw;
      }
      y += rh;
      h -= rh;
    }
  };

  let row: T[] = [];
  for (const a of vals) {
    const side = Math.min(w, h);
    if (!row.length || worst([...row, a], side) <= worst(row, side)) {
      row.push(a);
      continue;
    }
    lay(row);
    row = [a];
  }
  if (row.length) lay(row);
  return out;
}

const TILE_FLOOR = 700;
const TILE_SIDE = 16;
const MIN_ITEM_AREA = 1500;
const MAX_ITEMS = 12;

function floorAreas<T extends { v: number }>(values: T[], area: number): T[] {
  const sum = values.reduce((s, value) => s + value.v, 0);
  const floor = (sum * TILE_FLOOR) / Math.max(1, area);
  return values.map((value) => ({ ...value, v: Math.max(value.v, floor) }));
}

function classTiles({ a: { c }, x, y, w, h }: Placed<{ c: ContextMapClass }>): ContextMapTile[] {
  // A translated label isn't an identity, even within the same class.
  const items = (c.items ?? [])
    .map((item, index) => ({ ...item, key: `${c.key}:${index}`, kind: c.key }))
    .filter((item) => item.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
  const whole = { key: c.key, kind: c.key, label: c.label, tokens: c.tokens, items, x, y, w, h };
  const area = w * h;
  if (!items.length || area < MIN_ITEM_AREA * 2) return [whole];

  const total = items.reduce((sum, item) => sum + item.tokens, 0);
  const large = items
    .slice(0, MAX_ITEMS)
    .filter((item) => (item.tokens / total) * area >= MIN_ITEM_AREA);
  if (!large.length) return [whole];
  const groups = large.map((item) => [item]);
  if (large.length < items.length) groups.push(items.slice(large.length));
  const values = groups.map((group) => {
    const tokens = group.reduce((sum, item) => sum + item.tokens, 0);
    return { v: tokens, tokens: (tokens / total) * c.tokens, items: group };
  });
  const parts = squarify(floorAreas(values, area), x, y, w, h);
  // Don't leave a sliver that can't be targeted. The list still exposes all rows.
  if (parts.some((part) => Math.min(part.w, part.h) < 14)) return [whole];
  return parts.map(({ a, ...rect }) => ({
    ...rect,
    key: a.items.length === 1 ? a.items[0].key : `${c.key}:other`,
    kind: c.key,
    label: c.label,
    tokens: a.tokens,
    items: a.items,
  }));
}

/**
 * Squarified treemap layout ported from ruagent's `treemap.ts`.
 * Eases used share by `share^0.35` so a lightly used window still reads cleanly.
 */
export function tilesOf(
  classes: ContextMapClass[],
  used: number,
  capacity: number,
  W: number,
  H: number
): ContextMapTile[] {
  const scale = Math.max(capacity, used);
  const across = W >= H;
  const long = across ? W : H;
  const usedLen =
    used === 0
      ? 0
      : used < scale
        ? Math.min(long, Math.max(long * (used / scale) ** 0.35, Math.min(long, 36)))
        : long;
  const parts = classes.filter((c) => c.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  const ur: [number, number, number, number] = across ? [0, 0, usedLen, H] : [0, 0, W, usedLen];

  const partVals = floorAreas(
    parts.map((c) => ({ v: c.tokens, c })),
    ur[2] * ur[3]
  );

  let partRects = squarify(partVals, ...ur);
  for (let n = 0; n < 8; n += 1) {
    const thin = partRects.filter((r) => Math.min(r.w, r.h) < TILE_SIDE);
    if (!thin.length) break;
    for (const r of thin) r.a.v *= (TILE_SIDE / Math.max(1, Math.min(r.w, r.h))) * 1.05;
    partRects = squarify(partVals, ...ur);
  }

  const tiles = partRects.flatMap(classTiles);

  if (used < scale) {
    const [fx, fy, fw, fh] = across ? [usedLen, 0, W - usedLen, H] : [0, usedLen, W, H - usedLen];
    tiles.push({
      key: 'free',
      kind: '',
      label: '',
      free: true,
      items: [],
      tokens: scale - used,
      x: fx,
      y: fy,
      w: fw,
      h: fh,
    });
  }

  return tiles;
}
