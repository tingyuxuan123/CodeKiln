import { describe, expect, it } from 'vitest';
import type { EditableLayer, LayerStyle } from '../vetta/src/vetd/layer-source';
import {
  anchoredTextRect,
  buildInlineTextStyle,
  resolveTextBoxMode,
  textCommitPatch,
} from './inline-text';

const box = { left: 40, top: 10, width: 62, height: 29 };
const layer = (style: LayerStyle = {}): EditableLayer => ({
  index: 0,
  line: 1,
  kind: 'text',
  text: '重置',
  style: { ...box, ...style },
});

describe('resolveTextBoxMode', () => {
  it('honours explicit horizontal sizing before wrapping or automatic height', () => {
    for (const whiteSpace of ['pre', 'nowrap']) {
      expect(resolveTextBoxMode({ ...box, whiteSpace }, '100%', 'auto')).toBe('auto-width');
    }
    for (const width of ['fit-content', 'auto']) {
      expect(resolveTextBoxMode(box, width, 'auto', '重置', true)).toBe('auto-width');
      expect(resolveTextBoxMode({ width })).toBe('auto-width');
    }
  });

  it('infers a single line only for flat text fitting the original width including padding', () => {
    const mode = (width?: number, flow = false, text = '重置') =>
      resolveTextBoxMode(box, undefined, undefined, text, flow, width);
    expect(mode()).toBe('auto-width');
    expect(mode(62)).toBe('auto-width');
    expect(mode(63)).toBe('auto-height');
    expect(mode(45, true)).toBe('fixed');
    expect(mode(45, false, '重\n置')).toBe('auto-height');
    expect(resolveTextBoxMode({ ...box, whiteSpace: 'pre-wrap' })).toBe('auto-height');
    expect(resolveTextBoxMode(box, 'fixed')).toBe('fixed');
    expect(resolveTextBoxMode(box, '100%', 'auto')).toBe('auto-height');
    expect(resolveTextBoxMode({ ...box, height: 'auto' })).toBe('auto-height');
  });
});

describe('buildInlineTextStyle', () => {
  const type = {
    fontFamily: 'Inter',
    fontSize: 18,
    fontWeight: 600,
    fontStyle: 'italic',
    textAlign: 'right',
    lineHeight: '24px',
    letterSpacing: 1,
    textDecoration: 'underline',
    textTransform: 'uppercase',
    color: '#abcdef',
  };
  const style = {
    ...type,
    background: '#123456',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
    paddingLeft: 0,
    paddingRight: 12,
    paddingTop: -1,
  };

  it('keeps the editor transparent, placing numeric insets and vertical alignment on the frame', () => {
    const { editorStyle, wrapperStyle } = buildInlineTextStyle(style, true);
    expect(editorStyle).toEqual({
      ...type,
      textAlign: 'center',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      backgroundColor: 'transparent',
      caretColor: type.color,
    });
    expect(wrapperStyle).toEqual({
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center',
      boxSizing: 'border-box',
      paddingLeft: 0,
      paddingRight: 12,
      paddingTop: 8,
      paddingBottom: 8,
    });
  });

  it('preserves Dock typography and its solid background without Studio overrides', () => {
    expect(buildInlineTextStyle(style, false).editorStyle).toEqual({
      ...type,
      backgroundColor: style.background,
    });
  });

  it('includes both border edges when a new line of text would otherwise just fit', () => {
    const target = layer({ border: '4px solid #123456', whiteSpace: 'pre' });
    const { paddingLeft, paddingRight } = buildInlineTextStyle(target.style, true).wrapperStyle;
    const measured = 60 + paddingLeft + paddingRight;
    expect(textCommitPatch('重置筛选', box, measured, 'auto-width', target)).toEqual({
      text: '重置筛选',
      style: { width: 70 },
    });
  });

  it('combines padding and per-edge strokes without counting outlines or cleared edges', () => {
    const bordered = {
      ...style,
      boxSizing: 'border-box',
      border: '4px solid #123456',
      borderLeft: 'none',
      borderRight: 'invalid',
      borderTop: '1.5px dashed #abcdef',
      outline: '12px solid #abcdef',
    };
    expect(buildInlineTextStyle(bordered, true).wrapperStyle).toMatchObject({
      paddingLeft: 0,
      paddingRight: 16,
      paddingTop: 9.5,
      paddingBottom: 12,
    });
    expect(buildInlineTextStyle(bordered, false)).toEqual(buildInlineTextStyle(style, false));
  });

  it('drops invalid typography and arbitrary CSS, falling back to a visible caret', () => {
    const { editorStyle, wrapperStyle } = buildInlineTextStyle(
      {
        color: 'url(x)',
        fontSize: 0,
        lineHeight: 'calc(100%)',
        fontFamily: 'url(x)',
        whiteSpace: 'invalid',
        overflowWrap: 'inherit',
        position: 'fixed',
        padding: '4px 8px',
      },
      true
    );
    expect(editorStyle).toEqual({
      fontSize: 16,
      lineHeight: 1.2,
      backgroundColor: 'transparent',
      caretColor: 'var(--vetd-selected)',
    });
    expect(wrapperStyle).toMatchObject({
      paddingLeft: 0,
      paddingTop: 0,
      justifyContent: 'flex-start',
    });
  });

  it.each([
    ['row', 'nowrap', 'left', 'flex-end'],
    ['row-reverse', 'nowrap', 'right', 'flex-end'],
    ['column', 'nowrap', 'right', 'flex-start'],
    ['column-reverse', 'nowrap', 'right', 'flex-end'],
    ['column', 'wrap-reverse', 'left', 'flex-start'],
    ['row', 'wrap-reverse', 'left', 'flex-start'],
  ])('maps %s / %s to the physical text axes', (flexDirection, flexWrap, horizontal, vertical) => {
    const { editorStyle, wrapperStyle } = buildInlineTextStyle(
      { ...style, flexDirection, flexWrap, justifyContent: 'flex-start', alignItems: 'flex-end' },
      true
    );
    expect(editorStyle.textAlign).toBe(horizontal);
    expect(wrapperStyle.justifyContent).toBe(vertical);
  });
});

describe('anchoredTextRect', () => {
  it('rounds mirror dimensions up and adds caret space only to automatic width', () => {
    for (const [align, left] of [
      ['left', 40],
      ['center', 12.5],
      ['right', -15],
    ] as const) {
      expect(anchoredTextRect(box, 114.1, 29.5, 'auto-width', align)).toEqual({
        ...box,
        width: 117,
        height: 30,
        left,
      });
    }
    expect(anchoredTextRect(box, 20, 10, 'auto-width', 'right')).toEqual(box);
    for (const mode of ['auto-height', 'fixed'] as const) {
      expect(anchoredTextRect(box, 114, 40.1, mode, 'right')).toEqual({ ...box, height: 41 });
      expect(anchoredTextRect(box, 20, 10, mode)).toEqual(box);
    }
  });
});

describe('textCommitPatch', () => {
  const text = '重置筛选';
  it('commits text and the grown width with the same anchor as the editor, never preview colour', () => {
    const commit = (style: LayerStyle) =>
      textCommitPatch(text, box, 116, 'auto-width', layer(style));
    expect(commit({ color: 'transparent' })).toEqual({ text, style: { width: 118 } });
    expect(commit({ textAlign: 'center' })).toEqual({ text, style: { width: 118, left: 12 } });
    expect(commit({ textAlign: 'right' })).toEqual({ text, style: { width: 118, left: -16 } });
    expect(commit({ display: 'flex', justifyContent: 'center', textAlign: 'left' })).toEqual({
      text,
      style: { width: 118, left: 12 },
    });
  });

  it('does not pin measured flow sizes, resize multiline boxes, or add caret width on its own', () => {
    for (const width of [62, 'auto', 'fit-content', '100%']) {
      expect(textCommitPatch(text, box, 116, 'auto-width', layer({ width }), true)).toEqual({
        text,
      });
    }
    expect(textCommitPatch(text, box, 116, 'auto-width', layer({ width: 'auto' }))).toEqual({
      text,
    });
    for (const mode of ['fixed', 'auto-height'] as const) {
      expect(textCommitPatch(text, box, 116, mode, layer())).toEqual({ text });
    }
    expect(textCommitPatch('重置\n筛选', box, 116, 'auto-width', layer())).toEqual({
      text: '重置\n筛选',
    });
    for (const width of [30, 62, Number.NaN, Number.POSITIVE_INFINITY, 99_999]) {
      expect(textCommitPatch(text, box, width, 'auto-width', layer())).toEqual({ text });
    }
    const edge = { ...box, left: -99_999 };
    expect(
      textCommitPatch(text, edge, 116, 'auto-width', layer({ ...edge, textAlign: 'right' }))
    ).toEqual({ text });
  });
});
