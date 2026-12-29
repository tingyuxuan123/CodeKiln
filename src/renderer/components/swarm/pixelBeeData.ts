// Adapted from Open-Vetta (Apache-2.0): pixel-bee-data.ts
import sprites from './pixel-bee-sprites.json';

/** One run of pixels: `[x, y, width, height]` on the 18×18 grid. */
export type PixelSpan = readonly [x: number, y: number, width: number, height: number];

export type BeeKind = 'queen' | 'worker';

export type BeeState = 'working' | 'waiting' | 'idle' | 'queued' | 'blocked' | 'retired' | 'paused';

export type BeeLayer =
  | 'base'
  | 'wingLight'
  | 'wingMid'
  | 'light'
  | 'highlight'
  | 'shade'
  | 'deep'
  | 'ink'
  | 'white';

export type BeeSprite = Readonly<Record<BeeLayer, readonly PixelSpan[]>>;

export type BeeGlyph = 'waitA' | 'waitB' | 'blocked' | 'idle' | 'paused';

interface PixelBeeData {
  readonly grid: number;
  readonly colors: {
    readonly coordinator: string;
    readonly retired: string;
    readonly ink: string;
    readonly palette: readonly string[];
  };
  readonly paint: readonly {
    readonly layer: BeeLayer;
    readonly fill: string;
    readonly opacity: number;
  }[];
  readonly wingRegion: Readonly<Record<BeeKind, { readonly minX: number; readonly maxY: number }>>;
  readonly sprites: Readonly<Record<BeeKind, BeeSprite>>;
  readonly wingDown: Readonly<Record<BeeKind, Partial<BeeSprite>>>;
  readonly glyphs: Readonly<Record<BeeGlyph, readonly string[]>>;
}

export const PIXEL_BEE_DATA = sprites as unknown as PixelBeeData;

export const SWARM_COORDINATOR_COLOR = PIXEL_BEE_DATA.colors.coordinator;
export const SWARM_RETIRED_COLOR = PIXEL_BEE_DATA.colors.retired;
export const SWARM_INK = PIXEL_BEE_DATA.colors.ink;
export const SWARM_PALETTE = PIXEL_BEE_DATA.colors.palette;

/** 工蜂按派出序分配调色板颜色并在整次蜂群中保持不变。 */
export function swarmWorkerColor(colorIndex: number): string {
  const palette = SWARM_PALETTE;
  return palette[((colorIndex % palette.length) + palette.length) % palette.length] ?? palette[0]!;
}

/** 将蜜蜂色向文本前景色微混，确保浅黄/亮青在浅色主题下也有清晰可读性。 */
export const beeTextColor = (color: string): string =>
  `color-mix(in oklab, ${color} 72%, var(--foreground))`;

export interface BeePaintGroup {
  readonly layer: BeeLayer;
  readonly fill: string | null;
  readonly opacity: number;
  readonly spans: readonly PixelSpan[];
}

export interface BeeGeometry {
  readonly wingUp: readonly BeePaintGroup[];
  readonly wingDown: readonly BeePaintGroup[];
  readonly body: readonly BeePaintGroup[];
  readonly rimUp: readonly PixelSpan[];
  readonly rimDown: readonly PixelSpan[];
}

function paintGroups(
  sprite: Partial<BeeSprite>,
  pick: (span: PixelSpan) => boolean
): BeePaintGroup[] {
  const groups: BeePaintGroup[] = [];
  for (const { layer, fill, opacity } of PIXEL_BEE_DATA.paint) {
    const spans = (sprite[layer] ?? []).filter(pick);
    if (spans.length > 0) {
      groups.push({ layer, fill: fill === 'body' ? null : fill, opacity, spans });
    }
  }
  return groups;
}

function rim(spans: readonly PixelSpan[]): PixelSpan[] {
  const on = new Set<string>();
  for (const [x, y, w, h] of spans) {
    for (let i = 0; i < w; i += 1) {
      for (let j = 0; j < h; j += 1) on.add(`${x + i},${y + j}`);
    }
  }
  const out: PixelSpan[] = [];
  const grid = PIXEL_BEE_DATA.grid;
  for (let y = -1; y <= grid; y += 1) {
    for (let x = -1; x <= grid; x += 1) {
      if (on.has(`${x},${y}`)) continue;
      let touches = false;
      for (let dx = -1; dx <= 1 && !touches; dx += 1) {
        for (let dy = -1; dy <= 1 && !touches; dy += 1) touches = on.has(`${x + dx},${y + dy}`);
      }
      if (touches) out.push([x, y, 1, 1]);
    }
  }
  return out;
}

const allSpans = (sprite: Partial<BeeSprite>): PixelSpan[] =>
  Object.values(sprite).flat() as PixelSpan[];

function buildGeometry(kind: BeeKind): BeeGeometry {
  const sprite = PIXEL_BEE_DATA.sprites[kind];
  const { minX, maxY } = PIXEL_BEE_DATA.wingRegion[kind];
  const isWing = ([x, y]: PixelSpan): boolean => x >= minX && y <= maxY;
  const body = allSpans(sprite).filter((span) => !isWing(span));
  return {
    wingUp: paintGroups(sprite, isWing),
    wingDown: paintGroups(PIXEL_BEE_DATA.wingDown[kind], () => true),
    body: paintGroups(sprite, (span) => !isWing(span)),
    rimUp: rim([...body, ...allSpans(sprite).filter(isWing)]),
    rimDown: rim([...body, ...allSpans(PIXEL_BEE_DATA.wingDown[kind])]),
  };
}

export const BEE_GEOMETRY: Readonly<Record<BeeKind, BeeGeometry>> = {
  queen: buildGeometry('queen'),
  worker: buildGeometry('worker'),
};

export function glyphSpans(glyph: BeeGlyph): PixelSpan[] {
  const spans: PixelSpan[] = [];
  PIXEL_BEE_DATA.glyphs[glyph].forEach((row, y) => {
    [...row].forEach((cell, x) => {
      if (cell === '#') spans.push([x, y, 1, 1]);
    });
  });
  return spans;
}
