import type { CSSProperties } from 'react';
import type { LayerBox } from '../vetta/src/canvas/layer-gestures';
import type { EditableLayer, LayerPatch, LayerStyle } from '../vetta/src/vetd/layer-source';
import { parseStroke, validStyle } from '../vetta/src/vetd/layer-style';

export type TextBoxMode = 'auto-width' | 'auto-height' | 'fixed';

export function resolveTextBoxMode(
  style: LayerStyle,
  widthMode?: string,
  heightMode?: string,
  text = '',
  flow = false,
  originalWidth?: number
): TextBoxMode {
  const width = widthMode ?? style.width;
  const { whiteSpace } = style;
  if (
    whiteSpace === 'pre' ||
    whiteSpace === 'nowrap' ||
    width === 'auto' ||
    width === 'fit-content'
  )
    return 'auto-width';
  if (
    heightMode === 'auto' ||
    style.height === 'auto' ||
    whiteSpace === 'pre-wrap' ||
    /[\r\n]/.test(text)
  )
    return 'auto-height';

  // Flow dimensions are measurements, not authored pixel sizes. Only infer from flat layers.
  if (flow || widthMode || heightMode || typeof width !== 'number') return 'fixed';
  return originalWidth === undefined || originalWidth <= width ? 'auto-width' : 'auto-height';
}

// A single anonymous flex item can be centred along either axis, independently of text-align.
function flexPosition(style: LayerStyle, axis: 'horizontal' | 'vertical') {
  if (style.display !== 'flex' && style.display !== 'inline-flex') return;
  const column = style.flexDirection === 'column' || style.flexDirection === 'column-reverse';
  const main = column === (axis === 'vertical');
  const reverse = main
    ? style.flexDirection === 'row-reverse' || style.flexDirection === 'column-reverse'
    : style.flexWrap === 'wrap-reverse';
  const key = main ? 'justifyContent' : 'alignItems';
  const value = style[key];
  if (!validStyle(key, value)) return main && reverse ? 'flex-end' : undefined;
  if (value === 'center' || value === 'space-evenly' || value === 'space-around') return 'center';
  if (value === 'flex-start' || value === 'flex-end' || value === 'space-between')
    return (value === 'flex-end') !== reverse ? 'flex-end' : 'flex-start';
}

export function buildInlineTextStyle(style: LayerStyle, studio: boolean) {
  const editorStyle: CSSProperties = {
    fontSize: validStyle('fontSize', style.fontSize) ? style.fontSize : 16,
    lineHeight: 1.2,
    backgroundColor: studio
      ? 'transparent'
      : validStyle('color', style.background)
        ? String(style.background)
        : undefined,
  };
  const keys = [
    'fontFamily',
    'fontWeight',
    'fontStyle',
    'color',
    'textAlign',
    'lineHeight',
    'letterSpacing',
    'textDecoration',
    'textTransform',
  ];
  if (studio) keys.push('whiteSpace', 'overflowWrap');
  for (const key of keys) {
    if (validStyle(key, style[key])) Object.assign(editorStyle, { [key]: style[key] });
  }
  if (studio) {
    editorStyle.caretColor = editorStyle.color ?? 'var(--vetd-selected)';
    const align = flexPosition(style, 'horizontal');
    if (align)
      editorStyle.textAlign =
        align === 'center' ? 'center' : align === 'flex-end' ? 'right' : 'left';
  }

  const padding = validStyle('padding', style.padding) ? Number(style.padding) : 0;
  // The frame overlays the original border-box without drawing its strokes a second time.
  const border = studio ? (parseStroke(style.border)?.width ?? 0) : 0;
  const inset = (side: 'Left' | 'Right' | 'Top' | 'Bottom') => {
    const key = `padding${side}`;
    const base = validStyle(key, style[key]) ? Number(style[key]) : padding;
    const edge = style[`border${side}`];
    if (!studio || edge === 'none') return base;
    return base + (parseStroke(edge)?.width ?? border);
  };
  const wrapperStyle = {
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: flexPosition(style, 'vertical') ?? 'flex-start',
    paddingLeft: inset('Left'),
    paddingRight: inset('Right'),
    paddingTop: inset('Top'),
    paddingBottom: inset('Bottom'),
  } satisfies CSSProperties;
  return { editorStyle, wrapperStyle };
}

export function anchoredTextRect(
  box: LayerBox,
  measuredWidth: number,
  measuredHeight: number,
  mode: TextBoxMode,
  textAlign?: string | number
): LayerBox {
  const width =
    mode === 'auto-width' ? Math.max(box.width, Math.ceil(measuredWidth) + 2) : box.width;
  const height = Math.max(box.height, Math.ceil(measuredHeight));
  const anchor = textAlign === 'center' ? 0.5 : textAlign === 'right' ? 1 : 0;
  return { left: box.left - (width - box.width) * anchor, top: box.top, width, height };
}

export function textCommitPatch(
  nextText: string,
  originalBox: LayerBox,
  measuredWidth: number,
  mode: TextBoxMode,
  layer: EditableLayer,
  flow = false
): LayerPatch {
  const patch = { text: nextText };
  if (
    flow ||
    mode !== 'auto-width' ||
    typeof layer.style.width !== 'number' ||
    /[\r\n]/.test(nextText) ||
    measuredWidth <= originalBox.width
  )
    return patch;

  const { textAlign } = buildInlineTextStyle(layer.style, true).editorStyle;
  const { width, left } = anchoredTextRect(
    originalBox,
    measuredWidth,
    originalBox.height,
    mode,
    textAlign
  );
  if (!validStyle('width', width) || !validStyle('left', left)) return patch;
  return { ...patch, style: left === originalBox.left ? { width } : { width, left } };
}
