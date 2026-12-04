/**
 * 数学在 micromark 的 text 语法阶段识别，先于 Markdown emphasis / escape 解码。
 * 保持渲染契约：独占段落的 $$ → lang=math code，其余 → 带数学 class 的 inlineCode。
 * 未闭合公式保持源码；单 $ 遵循 Pandoc 的空白和价格边界。
 */
import type { InlineCode, Nodes, Root } from 'mdast';
import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown';
import type { Extension, State, Tokenizer } from 'micromark-util-types';
import remarkParse from 'remark-parse';
import { type Processor, unified } from 'unified';
import { visit } from 'unist-util-visit';

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    chatMath: 'chatMath';
    chatMathData: 'chatMathData';
  }
}

const ENTITY = /&(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/;
const markdownParser = unified().use(remarkParse);

/** 只允许正文范围，链接语法/地址/title、图片、HTML、代码及容器代码均由 parser 屏蔽。 */
function textMask(markdown: string): Uint8Array {
  const mask = new Uint8Array(markdown.length);
  function walk(node: Nodes): void {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      if (['paragraph', 'heading', 'emphasis', 'strong', 'text'].includes(node.type)) {
        mask.fill(1, start, end);
      } else if (
        ['link', 'linkReference', 'image', 'imageReference', 'inlineCode', 'code', 'html'].includes(
          node.type
        )
      ) {
        mask.fill(0, start, end);
      }
    }
    if ('children' in node) for (const child of node.children) walk(child);
  }
  walk(markdownParser.parse(markdown));
  return mask;
}

function escaped(source: string, offset: number): boolean {
  let count = 0;
  while (offset > 0 && source[--offset] === '\\') count += 1;
  return count % 2 === 1;
}

export function normalizeMathDelimiters(markdown: string): string {
  if (!markdown.includes('\\(') && !markdown.includes('\\[')) return markdown;
  const mask = textMask(markdown);
  let out = '';
  let last = 0;
  for (let i = 0; i < markdown.length - 1; i += 1) {
    const open = markdown[i + 1];
    if (markdown[i] !== '\\' || (open !== '(' && open !== '[') || escaped(markdown, i) || !mask[i])
      continue;
    const close = open === '(' ? ')' : ']';
    let j = i + 2;
    for (; j < markdown.length - 1 && mask[j]; j += 1) {
      if (markdown[j] === '\\' && markdown[j + 1] === close && mask[j + 1] && !escaped(markdown, j))
        break;
    }
    if (markdown[j] !== '\\' || markdown[j + 1] !== close || !mask[j + 1]) continue;
    const delimiter = open === '(' ? '$' : '$$';
    out += markdown.slice(last, i) + delimiter + markdown.slice(i + 2, j) + delimiter;
    last = j + 2;
    i = j + 1;
  }
  return out + markdown.slice(last);
}

/** 在原始输入上找一个闭合公式；返回的内容从不经过 Markdown 解码。 */
function mathEnd(source: string, start: number): { end: number; size: number } | null {
  const size = source[start + 1] === '$' ? 2 : 1;
  const content = start + size;
  if (size === 1 && (!source[content] || /[\s$`]/.test(source[content]!))) return null;
  for (let i = content; i < source.length; i += 1) {
    if (size === 1 && source[i] === '`') return null;
    if (source[i] !== '$' || escaped(source, i)) continue;
    if (size === 2 && source[i + 1] !== '$') continue;
    if (
      i === content ||
      (size === 1 && (/\s/.test(source[i - 1]!) || /\d/.test(source[i + 1] ?? '')))
    )
      return null;
    return { end: i + size, size };
  }
  return null;
}

export function remarkMath(this: Processor) {
  const data = this.data();
  let source = '';
  let enabled = true;
  let entityRanges: [number, number][] = [];
  let needsMask = false;
  let safeMask: Uint8Array | undefined;
  const parser = this.parser;
  if (!parser) throw new Error('remarkMath requires remark-parse');

  // 保留旧契约：含实体的原始 text 节点保守跳过。只在含实体的输入上预解析，
  // 预解析期间关闭数学语法，确保定位的是原来的 text 节点而非新 token。
  this.parser = (document, file) => {
    source = document;
    entityRanges = [];
    needsMask = /[[`<]/.test(document);
    safeMask = undefined;
    if (ENTITY.test(document)) {
      enabled = false;
      try {
        visit(parser(document, file) as Root, 'text', (node) => {
          const start = node.position?.start.offset;
          const end = node.position?.end.offset;
          if (start !== undefined && end !== undefined && ENTITY.test(document.slice(start, end))) {
            entityRanges.push([start, end]);
          }
        });
      } finally {
        enabled = true;
      }
    }
    return parser(document, file);
  };

  const tokenize: Tokenizer = function (effects, ok, nok) {
    const start = this.now().offset;
    const previousMath = this.events.at(-1)?.[1].type === 'chatMath';
    let match =
      enabled &&
      (source[start - 1] !== '$' || previousMath) &&
      !entityRanges.some(([from, to]) => start >= from && start < to)
        ? mathEnd(source, start)
        : null;
    // text token 可以跨 emphasis，但不能从 label 越过链接语法进入 URL/title，
    // 也不能跨既有 inline code/HTML。每个输入惰性解析一次，普通公式无额外解析。
    if (match && needsMask) {
      safeMask ??= textMask(source);
      if (!safeMask.subarray(start, match.end).every((allowed) => allowed === 1)) match = null;
    }
    let dataOpen = false;
    const consume: State = (code) => {
      if (!match || code === null) return nok(code);
      const lineEnding = code === -5 || code === -4 || code === -3;
      if (lineEnding && dataOpen) {
        effects.exit('chatMathData');
        dataOpen = false;
      }
      if (lineEnding) effects.enter('lineEnding');
      else if (!dataOpen) {
        effects.enter('chatMathData');
        dataOpen = true;
      }
      effects.consume(code);
      if (lineEnding) effects.exit('lineEnding');
      if (this.now().offset - start < match.end - start) return consume;
      if (dataOpen) effects.exit('chatMathData');
      effects.exit('chatMath');
      return ok;
    };
    return (code) => {
      if (!match) return nok(code);
      effects.enter('chatMath');
      return consume(code);
    };
  };
  const syntax: Extension = { text: { 36: { tokenize } } };
  const mdast: FromMarkdownExtension = {
    enter: {
      chatMath(token) {
        const raw = this.sliceSerialize(token);
        const size = raw.startsWith('$$') ? 2 : 1;
        this.enter(
          {
            type: 'inlineCode',
            value: raw.slice(size, -size),
            data: {
              hProperties: { className: [size === 2 ? 'language-math-display' : 'language-math'] },
            },
          },
          token
        );
      },
    },
    exit: {
      chatMath(token) {
        this.exit(token);
      },
    },
  };
  data.micromarkExtensions ??= [];
  data.fromMarkdownExtensions ??= [];
  data.micromarkExtensions.push(syntax);
  data.fromMarkdownExtensions.push(mdast);

  return (tree: Root): void => {
    visit(tree, 'paragraph', (node, index, parent) => {
      if (index === undefined || !parent || node.children.length !== 1) return;
      const only = node.children[0] as InlineCode;
      if (only.type !== 'inlineCode' || !only.value.trim()) return;
      if (only.data?.hProperties?.className?.toString() !== 'language-math-display') return;
      parent.children[index] = { type: 'code', lang: 'math', meta: null, value: only.value.trim() };
    });
  };
}
