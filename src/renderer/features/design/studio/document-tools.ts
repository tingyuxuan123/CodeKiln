import { parse } from '@babel/parser';
import type { Viewport } from '../vetta/src/canvas/use-viewport';
import type { FrameTreeCache } from './frame-tree-cache';

type Frame = { id: string; title: string };
type Statement = ReturnType<typeof parse>['program']['body'][number];
type Expression = Extract<Statement, { type: 'ExpressionStatement' }>['expression'];
type JsxElement = Extract<Expression, { type: 'JSXElement' }>;
export type DesignMatch = { frameId: string; title: string; label: string; source?: string };
export type FindOrigin = { viewport: Viewport; ids: string[]; targets: string[] };
export function restoreView(origin: FindOrigin, frames: readonly Frame[]) {
  const present = new Set(frames.map((frame) => frame.id));
  const ids = origin.ids.filter((id) => present.has(id));
  return {
    viewport: origin.viewport,
    ids,
    targets: ids.length === 1 && origin.ids.length === 1 ? origin.targets : [],
  };
}

// Only static JSX labels; strings in imports, scripts, style props or event handlers are not content.
export function frameLabels(source: string, frameId: string) {
  const labels: { name: string; aliases: string[]; text: string; target: string; tag: string }[] =
    [];
  const file = parse(source, {
    sourceType: 'module',
    plugins: ['jsx', 'typescript'],
    attachComment: false,
  });
  const pending: unknown[] = [file.program];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) pending.push(node[i]);
      continue;
    }
    if (!('type' in node)) continue;
    if (node.type === 'JSXElement') {
      const element = node as JsxElement;
      const tag = element.openingElement.name;
      if (tag.type === 'JSXIdentifier' && ['script', 'style', 'meta', 'link'].includes(tag.name))
        continue;
      let name = '';
      const aliases: string[] = [];
      for (const attr of element.openingElement.attributes) {
        if (
          attr.type !== 'JSXAttribute' ||
          attr.name.type !== 'JSXIdentifier' ||
          !['data-layer-name', 'aria-label', 'alt', 'placeholder'].includes(attr.name.name)
        )
          continue;
        const value =
          attr.value?.type === 'JSXExpressionContainer' ? attr.value.expression : attr.value;
        if (value?.type !== 'StringLiteral') continue;
        if (attr.name.name === 'data-layer-name') name = value.value.trim();
        else if (value.value.trim()) aliases.push(value.value.trim());
      }
      const text = element.children
        .map((child) => {
          if (child.type === 'JSXText') return child.value;
          if (child.type === 'JSXExpressionContainer' && child.expression.type === 'StringLiteral')
            return child.expression.value;
          return '';
        })
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const start = element.openingElement.loc?.start;
      const tagName = tag.type === 'JSXIdentifier' ? tag.name : '';
      if (start && (name || text || aliases.length))
        labels.push({
          name: name || aliases[0] || '',
          aliases,
          text,
          tag: tagName,
          target: `frames/${frameId}.tsx:${start.line}:${start.column}`,
        });
      if (tagName !== 'svg') pending.push(element.children);
    } else if (node.type !== 'JSXAttribute') {
      for (const child of Object.values(node).reverse())
        if (child && typeof child === 'object') pending.push(child);
    }
  }
  return labels;
}

export function matchingLabel(needle: string, ...candidates: (string | undefined)[]) {
  return candidates.find((label) => label?.toLowerCase().includes(needle));
}

export async function findDesignMatches(
  frames: readonly Frame[],
  read: (id: string) => Promise<string>,
  query: string,
  signal: AbortSignal,
  cache?: FrameTreeCache
) {
  const needle = query.trim().toLowerCase();
  const matches: DesignMatch[] = [];
  if (!needle) return matches;
  for (const frame of frames) {
    if (signal.aborted) return [];
    const title = frame.title || frame.id;
    if (matchingLabel(needle, title, frame.id))
      matches.push({ frameId: frame.id, title, label: title });
    try {
      const labels = cache
        ? (await cache.read(frame.id))?.labels
        : frameLabels(await read(frame.id), frame.id);
      if (signal.aborted) return [];
      for (const { name, text, target, aliases } of labels ?? []) {
        const label = matchingLabel(needle, name, text, ...aliases);
        if (label)
          matches.push({
            frameId: frame.id,
            title,
            label: label.slice(0, 200),
            source: target,
          });
      }
    } catch {
      /* A temporarily incomplete frame must not prevent finding the others. */
    }
  }
  return signal.aborted ? [] : matches;
}

type Size = { width: number; height: number };
export type SelectionBox = Size & { x: number; y: number };
export function cropRegion(
  frame: Size,
  raster: Size,
  box: SelectionBox | undefined,
  ratio: number
) {
  const target = box ?? { ...frame, x: 0, y: 0 };
  if (
    ![1, 2, 3].includes(ratio) ||
    ![frame.width, frame.height, raster.width, raster.height, target.width, target.height].every(
      (n) => Number.isFinite(n) && n > 0
    ) ||
    !Number.isFinite(target.x) ||
    !Number.isFinite(target.y)
  )
    return null;
  const left = Math.max(0, target.x),
    top = Math.max(0, target.y);
  const right = Math.min(frame.width, target.x + target.width),
    bottom = Math.min(frame.height, target.y + target.height);
  if (right <= left || bottom <= top) return null;
  const width = Math.max(1, Math.round((right - left) * ratio)),
    height = Math.max(1, Math.round((bottom - top) * ratio));
  if (width > 16384 || height > 16384 || width * height > 32 * 1024 * 1024) return null;
  const sx = Math.floor((left * raster.width) / frame.width),
    sy = Math.floor((top * raster.height) / frame.height);
  return {
    sx,
    sy,
    sw: Math.ceil((right * raster.width) / frame.width) - sx,
    sh: Math.ceil((bottom * raster.height) / frame.height) - sy,
    width,
    height,
  };
}
