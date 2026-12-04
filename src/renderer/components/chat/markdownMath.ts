/**
 * 聊天 Markdown 的数学公式支持（渲染层契约与 Kettu 对齐）：
 * - normalizeMathDelimiters：把 \(...\) / \[...\] 定界符归一为 $ / $$（跳过围栏与行内代码）
 * - remarkMath：mdast 变换，独占段落的 $$...$$ → lang=math 代码块（MathBlock 渲染），
 *   行内 $...$ / $$...$$ → language-math / language-math-display 行内代码（MathInline 渲染）
 *
 * 公式内容一律取原文切片，保留 LaTeX 反斜杠（markdown 会把 \\、\{ 解码掉）。
 * 单 $ 按 Pandoc 规则：开 $ 后非空格，闭 $ 前非空格、后非数字，价格 "$5 到 $10" 保持文本。
 * 未闭合的定界符不转换，流式期间公式先显示源码、闭合后才渲染。
 */
import type { InlineCode, Node, Root, RootContent, Text } from 'mdast';
import { SKIP, visit } from 'unist-util-visit';

/** ASCII 标点：markdown 反斜杠转义只作用于这些字符 */
const PUNCT = /[!-/:-@[-`{-~]/;
/** HTML 实体（需要分号）：含实体的文本节点无法逐字符对齐原文，保守跳过 */
const ENTITY = /&(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/;

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const BLOCK_OPEN = /^([ \t]*)\\\[[ \t]*$/;
const BLOCK_CLOSE = /^[ \t]*\\\][ \t]*$/;
const INDENTED_CODE = /^(?: {4,}|\t)/;
const INLINE_CODE_SPAN = /(`+)([\s\S]*?)\1/g;

/** 非代码片段里的行内定界符归一；(?<!\\) 排除转义反斜杠后的括号 */
function normalizeSegment(segment: string): string {
  return segment
    .replace(/(?<!\\)\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner}$`)
    .replace(/(?<!\\)\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `$$${inner}$$`);
}

/** 跳过行内代码 span，只归一其余片段 */
function normalizeLine(line: string): string {
  let out = '';
  let last = 0;
  INLINE_CODE_SPAN.lastIndex = 0;
  let m = INLINE_CODE_SPAN.exec(line);
  while (m !== null) {
    out += normalizeSegment(line.slice(last, m.index));
    out += m[0];
    last = m.index + m[0].length;
    m = INLINE_CODE_SPAN.exec(line);
  }
  return out + normalizeSegment(line.slice(last));
}

export function normalizeMathDelimiters(markdown: string): string {
  if (!markdown.includes('\\(') && !markdown.includes('\\[')) return markdown;
  const lines = markdown.split(/(?<=\n)/);
  let out = '';
  let fence: string | null = null;
  let block: { indent: string; content: string[]; raw: string[] } | null = null;
  for (const line of lines) {
    const eol = line.endsWith('\r\n') ? '\r\n' : line.endsWith('\n') ? '\n' : '';
    const body = line.slice(0, line.length - eol.length);
    if (block) {
      block.raw.push(line);
      if (BLOCK_CLOSE.test(body)) {
        // 块能闭合说明开启行必有换行
        out += `${block.indent}$$\n`;
        out += block.content.join('');
        out += `${block.indent}$$${eol}`;
        block = null;
      } else {
        block.content.push(line);
      }
      continue;
    }
    if (fence !== null) {
      out += line;
      const close = FENCE_CLOSE.exec(body);
      if (close?.[1]?.[0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = FENCE_OPEN.exec(body);
    if (open?.[1]) {
      fence = open[1];
      out += line;
      continue;
    }
    if (INDENTED_CODE.test(body)) {
      out += line;
      continue;
    }
    const blockOpen = BLOCK_OPEN.exec(body);
    if (blockOpen?.[1] !== undefined) {
      block = { indent: blockOpen[1], content: [], raw: [line] };
      continue;
    }
    out += normalizeLine(line);
  }
  // 未闭合的 \[ 块：原样保留（流式期间显示源码）
  if (block) out += block.raw.join('');
  return out;
}

interface FileLike {
  value?: unknown;
}

function rawOf(source: string, node: Node): string | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined || source === '') return null;
  return source.slice(start, end);
}

/** 反斜杠转义的逐字符对齐表：decoded[i] 来自 raw[starts[i]]（转义对占 2 个原文字符） */
function escapeMap(raw: string): { value: string; starts: number[] } {
  let value = '';
  const starts: number[] = [];
  for (let i = 0; i < raw.length; ) {
    starts.push(i);
    if (raw[i] === '\\' && i + 1 < raw.length && PUNCT.test(raw[i + 1]!)) {
      value += raw[i + 1];
      i += 2;
    } else {
      value += raw[i];
      i += 1;
    }
  }
  return { value, starts };
}

type MathPart = Text | InlineCode;

/** 在解码文本上定位定界符，公式内容取原文切片；无公式返回 null */
function splitInlineMath(raw: string, map: { value: string; starts: number[] }): MathPart[] | null {
  const { value, starts } = map;
  const rawEnd = (decodedEnd: number): number =>
    decodedEnd < starts.length ? starts[decodedEnd]! : raw.length;
  const parts: MathPart[] = [];
  let lastEnd = 0;
  let found = false;
  const pushText = (from: number, to: number): void => {
    if (to > from) parts.push({ type: 'text', value: value.slice(from, to) });
  };
  const pushMath = (from: number, to: number, delim: number, display: boolean): void => {
    pushText(lastEnd, from);
    const tex = raw.slice(rawEnd(from) + delim, rawEnd(to) - delim);
    parts.push({
      type: 'inlineCode',
      value: tex,
      data: {
        hProperties: { className: [display ? 'language-math-display' : 'language-math'] },
      },
    });
    lastEnd = to;
    found = true;
  };
  let i = 0;
  while (i < value.length) {
    if (value[i] !== '$') {
      i += 1;
      continue;
    }
    if (value[i + 1] === '$') {
      const contentStart = i + 2;
      const close = value.indexOf('$$', contentStart);
      if (close > contentStart) {
        pushMath(i, close + 2, 2, true);
        i = close + 2;
      } else {
        i += 2;
      }
      continue;
    }
    // 单 $：Pandoc 规则
    const first = value[i + 1];
    if (first === undefined || /[\s$`]/.test(first)) {
      i += 1;
      continue;
    }
    let afterSpace = false;
    let closed = -1;
    for (let j = i + 1; j < value.length; j += 1) {
      const ch = value[j]!;
      if (ch === '`') break;
      if (ch === '$') {
        if (!afterSpace) closed = j;
        break;
      }
      afterSpace = /\s/.test(ch);
    }
    if (closed === -1 || /\d/.test(value[closed + 1] ?? '')) {
      i += 1;
      continue;
    }
    pushMath(i, closed + 1, 1, false);
    i = closed + 1;
  }
  if (!found) return null;
  pushText(lastEnd, value.length);
  return parts;
}

export function remarkMath() {
  return (tree: Root, file: FileLike): void => {
    const source = typeof file?.value === 'string' ? file.value : '';
    // 独占段落的 $$...$$ → 块级公式（取原文，保留 \\ 等 LaTeX 命令）
    visit(tree, 'paragraph', (node, index, parent) => {
      if (index === undefined || !parent) return;
      const raw = rawOf(source, node);
      if (raw === null) return;
      const m = /^[ \t]*\$\$([\s\S]+?)\$\$[ \t]*$/.exec(raw);
      if (!m?.[1]?.trim()) return;
      const code: RootContent = { type: 'code', lang: 'math', meta: null, value: m[1].trim() };
      parent.children[index] = code;
      return SKIP;
    });
    visit(tree, 'text', (node, index, parent) => {
      if (index === undefined || !parent) return;
      if (!node.value.includes('$')) return;
      const raw = rawOf(source, node);
      if (raw === null || raw.includes('\\$') || ENTITY.test(raw)) return;
      const map = escapeMap(raw);
      if (map.value !== node.value) return;
      const parts = splitInlineMath(raw, map);
      if (!parts) return;
      (parent.children as RootContent[]).splice(index, 1, ...parts);
      return index + parts.length;
    });
  };
}
