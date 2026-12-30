import type { Root } from 'mdast';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

/** 所有偏移相对最后一个 chunk，不改变原文分块边界。 */
export interface OpenFence {
  marker: string;
  syntheticPrefix: string;
  header: string;
  pendingStart: number;
  valuePrefix: string;
  value: string;
}

// 围栏内部没有行内语法，用同一 CommonMark 解析器处理缩进、制表符和换行。
const parser = unified().use(remarkParse);

function lineStart(text: string): number {
  return Math.max(text.lastIndexOf('\r'), text.lastIndexOf('\n')) + 1;
}

/** 仅接受语法树确认的顶层 code。窗口可以截断正文，不能截断开围栏行。 */
export function openFenceState(source: string, parsed: Root): OpenFence | undefined {
  const code = parsed.children.at(-1);
  if (code?.type !== 'code') return;
  const start = code.position?.start.offset;
  const end = code.position?.end.offset;
  if (start === undefined || end === undefined) return;
  const line = lineStart(source.slice(0, start));
  const headerLine = /^[^\r\n]*(?:\r\n?|\n)/.exec(source.slice(line))?.[0];
  if (!headerLine) return;
  const opening = /^( {0,3})(`{3,}|~{3,})/.exec(headerLine);
  if (!opening || line + opening[1].length !== start) return;
  const pendingStart = line + headerLine.length;
  if (pendingStart > end || (pendingStart === source.length && source.endsWith('\r'))) return;
  const marker = opening[2];
  return updateOpenFence(source, {
    marker,
    syntheticPrefix: `${opening[1]}${marker}\n`,
    header: source.slice(0, pendingStart),
    pendingStart,
    valuePrefix: '',
    value: '',
  });
}

export function updateOpenFence(source: string, state: OpenFence): OpenFence | undefined {
  const pending = source.slice(state.pendingStart);
  // 闭合符可拆成多次追加。只要出现匹配的整行，就交回完整的 Markdown 解析。
  for (const match of pending.matchAll(/(?:^|[\r\n]) {0,3}(`{3,}|~{3,})[ \t]*(?=[\r\n]|$)/g)) {
    if (match[1].startsWith(state.marker)) return;
  }

  // 末尾加一个非空白哨兵，让 remark 保留最后的换行，便于原样冻结完整行。
  // 即使 CRLF 被分两次送达，缓存的 CR 也会与下一批开头的 LF 重新拼合。
  const tree = parser.parse(`${state.syntheticPrefix}${pending}.`);
  const code = tree.children[0];
  if (tree.children.length !== 1 || code.type !== 'code' || !code.value.endsWith('.')) return;
  const tail = code.value.slice(0, -1);
  const value = state.valuePrefix + tail;
  const completed = lineStart(pending);
  return {
    ...state,
    pendingStart: state.pendingStart + completed,
    valuePrefix: completed ? state.valuePrefix + tail.slice(0, lineStart(tail)) : state.valuePrefix,
    // 与 mdast-util-from-markdown 一样，在去掉缩进之后仅剥掉一个末尾换行。
    value: value.replace(/(?:\r\n?|\n)$/, ''),
  };
}
