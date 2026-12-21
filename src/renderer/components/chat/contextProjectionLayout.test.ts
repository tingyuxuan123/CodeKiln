import type { ContextProjectionPiece } from '@shared/contextMemoryIpc';
import { describe, expect, it } from 'vitest';
import {
  formatTokenCount,
  K_MIN,
  layoutTracks,
  MIN,
  pieceLabel,
  rectForPiece,
  relatedPieces,
  rovingTabIndex,
  summarySplit,
} from './contextProjectionLayout';

function piece(index: number, patch: Partial<ContextProjectionPiece> = {}): ContextProjectionPiece {
  return {
    index,
    startIndex: index,
    endIndex: index,
    startRef: `m${String(index + 1).padStart(5, '0')}`,
    endRef: `m${String(index + 1).padStart(5, '0')}`,
    blockId: null,
    hasSummary: false,
    rawTokens: 1000,
    projectedTokens: 1000,
    rawClasses: [{ key: 'conversation', bytes: 3500 }],
    projectedClasses: [{ key: 'conversation', bytes: 3500 }],
    messageCount: 1,
    pendingCalls: 0,
    ...patch,
  };
}

describe('contextProjectionLayout', () => {
  it('computes shared k across upper and lower tracks and skips zero-width pieces', () => {
    const pieces = [
      piece(0, { blockId: 'b00001', hasSummary: true, rawTokens: 5000, projectedTokens: 300 }),
      piece(1, { blockId: 'b00001', rawTokens: 2000, projectedTokens: 0 }),
      piece(2, { rawTokens: 1200, projectedTokens: 1200 }),
    ];
    const layout = layoutTracks(pieces, 600);
    expect(layout.upper.rects).toHaveLength(2);
    expect(layout.lower.rects).toHaveLength(3);
    expect(layout.upper.k).toBe(layout.lower.k);
    expect(layout.upper.rects[0].width).toBeGreaterThanOrEqual(MIN);
    expect(rectForPiece(layout, 1)?.width).toBe(layout.lower.rects[1].width);
  });

  it('flags overflow when content exceeds container at K_MIN', () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      piece(i, { rawTokens: 5000, projectedTokens: 5000 })
    );
    const layout = layoutTracks(many, 400);
    expect(layout.upper.k).toBe(K_MIN);
    expect(layout.overflow).toBe(true);
  });

  it('splits summary and kept widths only when both are at least 6px', () => {
    expect(summarySplit(100, 60, 100)).toEqual({ summaryW: 60, keptW: 38 });
    expect(summarySplit(100, 96, 100)).toEqual({ summaryW: 100, keptW: 0 });
  });

  it('formats labels, tokens, roving tabindex, and related block pieces', () => {
    expect(pieceLabel(piece(0))).toBe('m00001');
    expect(pieceLabel(piece(0, { nativeSummary: 'branch' }))).toBe('Branch summary');
    expect(
      pieceLabel(piece(0, { nativeSummary: 'compaction' }), (key) => `translated ${key}`)
    ).toBe('translated Compaction summary');
    expect(pieceLabel(piece(0, { endRef: 'm00008' }))).toBe('m00001–m00008');
    expect(formatTokenCount(531096)).toBe('531,096');
    expect(rovingTabIndex(5, 1, 3)).toBe(1);
    const pieces = [
      piece(0, { blockId: 'b00001' }),
      piece(1, { blockId: 'b00001' }),
      piece(2, { blockId: null }),
    ];
    expect(Array.from(relatedPieces(pieces, 0))).toEqual([0, 1]);
  });
});
