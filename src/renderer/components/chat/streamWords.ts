import type { Element, Root, Text } from 'hast';
import { safeSliceEnd } from './streamPacer';

export interface WordToken {
  value: string;
  word: boolean;
}

export interface WordRevealState {
  /** 已提交和本轮的可揭示文本长度（UTF-16），无需重新对历史分词。 */
  shown: number;
  count: number;
  /** 选区覆盖本块时保持上次的包装边界，新文字暂以纯文本追加。 */
  batch?: { start: number; end: number; alternate: boolean };
}

export function initialWordRevealState(): WordRevealState {
  return { shown: Number.MAX_SAFE_INTEGER, count: 0 };
}

// CJK（含 kana/谚文/全角标点）逐字；其余非空白连续段为一个词；空白单独成段
const CJK =
  '\\u3040-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uAC00-\\uD7AF\\uFF01-\\uFF60';
const WORD_RE = new RegExp(`(\\s+)|([${CJK}])|([^\\s${CJK}]+)`, 'g');

export function tokenizeWords(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  for (const m of text.matchAll(WORD_RE)) {
    tokens.push({ value: m[0], word: m[1] === undefined });
  }
  return tokens;
}

const SKIP_TAGS = new Set(['code', 'pre', 'table', 'svg', 'math']);
const STAGGER_MS = 6;
const BACKLOG_MS = 60;

const REVEAL_LIMIT = 64;

export function createWordReveal(
  state: WordRevealState,
  enabled = true,
  preserve = false
): (tree: Root) => void {
  return (tree) => {
    if (!enabled) {
      state.batch = undefined;
      state.count = Number.MAX_SAFE_INTEGER;
      return;
    }

    // 先定位可能有新增内容的文本节点，仅对末尾至多 64 字分词。跨标签共享预算。
    const candidates: { parent: Element | Root; node: Text; offset: number }[] = [];
    const from = preserve ? (state.batch?.start ?? Infinity) : state.shown;
    let count = 0;
    function visit(parent: Root | Element) {
      for (const node of parent.children) {
        if (node.type === 'element' && !SKIP_TAGS.has(node.tagName)) visit(node);
        if (node.type !== 'text') continue;
        const offset = count;
        count += node.value.length;
        if (count > from) candidates.push({ parent, node, offset });
      }
    }
    visit(tree);
    state.count = count;
    if (!preserve) {
      state.batch =
        count > state.shown
          ? {
              start: Math.max(state.shown, count - REVEAL_LIMIT),
              end: count,
              alternate: !state.batch?.alternate,
            }
          : undefined;
    }
    const batch = state.batch;
    if (!batch) return;

    let index = 0;
    for (const { parent, node, offset } of candidates) {
      const text = node.value;
      const start = safeSliceEnd(text, batch.start - offset);
      const end = safeSliceEnd(text, batch.end - offset);
      if (start >= end) continue;
      const replacement: (Element | Text)[] = [];
      let plain = 0;
      let pos = start;
      for (const token of tokenizeWords(text.slice(start, end))) {
        if (token.word) {
          if (pos > plain) replacement.push({ type: 'text', value: text.slice(plain, pos) });
          const delay = Math.min(index++ * STAGGER_MS, BACKLOG_MS);
          // React 会复用同位置的 span，交替动画名让新批次从头淡入。
          const name = batch.alternate ? ';animation-name:t-stream-word-next' : '';
          replacement.push({
            type: 'element',
            tagName: 'span',
            properties: {
              className: ['t-word-in'],
              style: `animation-delay:${delay}ms${name}`,
            },
            children: [{ type: 'text', value: token.value }],
          });
          plain = pos + token.value.length;
        }
        pos += token.value.length;
      }
      if (plain < text.length) replacement.push({ type: 'text', value: text.slice(plain) });
      parent.children.splice(parent.children.indexOf(node), 1, ...replacement);
    }
  };
}
