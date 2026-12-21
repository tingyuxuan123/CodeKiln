import type { ContextProjectionPiece } from '@shared/contextMemoryIpc';

export const MIN = 14;
export const GAP = 4;
export const K_MIN = 0.08;

export interface PieceRect {
  piece: number;
  x: number;
  width: number;
  tokens: number;
}

export interface TrackLayout {
  rects: PieceRect[];
  positions: number[];
  width: number;
  k: number;
}

export interface TracksLayout {
  upper: TrackLayout;
  lower: TrackLayout;
  contentWidth: number;
  overflow: boolean;
}

export function formatTokenCount(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString('en-US');
}

export function pieceLabel(
  piece: Pick<ContextProjectionPiece, 'startRef' | 'endRef' | 'nativeSummary'>,
  t: (key: string) => string = (key) => key
): string {
  if (piece.nativeSummary)
    return t(piece.nativeSummary === 'branch' ? 'Branch summary' : 'Compaction summary');
  return piece.startRef === piece.endRef ? piece.startRef : `${piece.startRef}–${piece.endRef}`;
}

function layTrack(
  pieces: ContextProjectionPiece[],
  tokens: (piece: ContextProjectionPiece) => number,
  k: number
): TrackLayout {
  const rects: PieceRect[] = [];
  const positions: number[] = [];
  let x = 0;
  pieces.forEach((piece, index) => {
    positions.push(x);
    const t = tokens(piece);
    if (t <= 0) return;
    const width = MIN + k * t ** 0.55;
    rects.push({ piece: index, x, width, tokens: t });
    x += width + GAP;
  });
  const width = rects.length > 0 ? x - GAP : 0;
  return { rects, positions, width, k };
}

function solveK(
  pieces: ContextProjectionPiece[],
  tokens: (piece: ContextProjectionPiece) => number,
  width: number
): number {
  const positive = pieces.filter((piece) => tokens(piece) > 0);
  if (positive.length === 0) return K_MIN;
  const powered = positive.reduce((sum, piece) => sum + tokens(piece) ** 0.55, 0);
  const fixed = positive.length * MIN + (positive.length - 1) * GAP;
  if (width <= fixed) return K_MIN;
  return Math.max(K_MIN, (width - fixed) / powered);
}

/**
 * Dual-track proportional sub-linear token layout shared across upper (projected)
 * and lower (canonical raw) tracks.
 */
export function layoutTracks(pieces: ContextProjectionPiece[], width: number): TracksLayout {
  const upperTokens = (piece: ContextProjectionPiece) => piece.projectedTokens;
  const lowerTokens = (piece: ContextProjectionPiece) => piece.rawTokens;
  const k = Math.min(solveK(pieces, upperTokens, width), solveK(pieces, lowerTokens, width));
  const upper = layTrack(pieces, upperTokens, k);
  const lower = layTrack(pieces, lowerTokens, k);
  const contentWidth = Math.max(upper.width, lower.width);
  return {
    upper,
    lower,
    contentWidth,
    overflow: contentWidth > width + 0.5,
  };
}

export function summarySplit(
  uw: number,
  historyBytes: number,
  totalBytes: number
): { summaryW: number; keptW: number } {
  const ws = totalBytes > 0 ? (historyBytes / totalBytes) * uw : uw;
  const keptW = uw - ws - 2;
  if (totalBytes - historyBytes > 0 && ws >= 6 && keptW >= 6) return { summaryW: ws, keptW };
  return { summaryW: uw, keptW: 0 };
}

export function rovingTabIndex(
  roving: number | null,
  firstSelected: number,
  count: number
): number {
  if (count <= 0) return 0;
  if (roving !== null && roving >= 0 && roving < count) return roving;
  return Math.min(Math.max(0, firstSelected), count - 1);
}

export function rectForPiece(layout: TracksLayout, index: number): PieceRect | undefined {
  return (
    layout.upper.rects.find((rect) => rect.piece === index) ??
    layout.lower.rects.find((rect) => rect.piece === index)
  );
}

export function relatedPieces(pieces: ContextProjectionPiece[], index: number): Set<number> {
  const piece = pieces[index];
  const related = new Set<number>([index]);
  if (!piece?.blockId) return related;
  pieces.forEach((candidate, idx) => {
    if (candidate.blockId === piece.blockId) related.add(idx);
  });
  return related;
}
