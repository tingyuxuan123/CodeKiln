export type ContextMapKind =
  | 'policy'
  | 'tools'
  | 'memory'
  | 'history'
  | 'conversation'
  | 'results'
  | 'runtime';

export interface ContextMapClass {
  key: ContextMapKind;
  label: string;
  tokens: number;
}

export interface ContextMapTile {
  key: string;
  kind: ContextMapKind | '';
  label: string;
  free?: boolean;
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
  const scale = Math.max(capacity, used, 1);
  const across = W >= H;
  const long = across ? W : H;
  const usedLen =
    used < scale
      ? Math.min(long, Math.max(long * (used / scale) ** 0.35, Math.min(long, 36)))
      : long;
  const tiles: ContextMapTile[] = [];
  const parts = classes.filter((c) => c.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  const ur: [number, number, number, number] = across ? [0, 0, usedLen, H] : [0, 0, W, usedLen];

  const area = ur[2] * ur[3];
  const sum = parts.reduce((s, c) => s + c.tokens, 0);
  const lo = sum > 0 ? (sum * TILE_FLOOR) / Math.max(1, area) : 0;
  const partVals = parts.map((c) => ({ v: Math.max(c.tokens, lo), c }));

  let partRects = squarify(partVals, ...ur);
  for (let n = 0; n < 8; n += 1) {
    const thin = partRects.filter((r) => Math.min(r.w, r.h) < TILE_SIDE);
    if (!thin.length) break;
    for (const r of thin) r.a.v *= (TILE_SIDE / Math.max(1, Math.min(r.w, r.h))) * 1.05;
    partRects = squarify(partVals, ...ur);
  }

  for (const r of partRects) {
    tiles.push({
      key: r.a.c.key,
      kind: r.a.c.key,
      label: r.a.c.label,
      tokens: r.a.c.tokens,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
    });
  }

  if (used < scale) {
    const [fx, fy, fw, fh] = across ? [usedLen, 0, W - usedLen, H] : [0, usedLen, W, H - usedLen];
    tiles.push({
      key: 'free',
      kind: '',
      label: '',
      free: true,
      tokens: scale - used,
      x: fx,
      y: fy,
      w: fw,
      h: fh,
    });
  }

  return tiles;
}
