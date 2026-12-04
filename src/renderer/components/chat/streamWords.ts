/**
 * 流式尾块的逐词揭示（rehype 变换）：新词包成带 blur-in 动画的 span，旧词保持出生时的
 * 动画参数不变——DOM 节点复用，动画不会因后续 token 到达而重放。
 * CJK 按字、拉丁按词；错峰 6ms、积压上限 60ms，跟得上真实流速。
 * shown 由组件在提交后同步为 count：渲染期只读 shown、幂等写入 delays/count，StrictMode 安全。
 */
import type { Element, Root, RootContent, Text } from 'hast';

export interface WordToken {
  value: string;
  word: boolean;
}

export interface WordRevealState {
  /** 已揭示的词数；之前的词不再动画 */
  shown: number;
  /** 最近一次变换的词总数（渲染期写入，提交后由组件同步到 shown） */
  count: number;
  /** 每个词的出生延迟；-1 表示永不动画（挂载时已在场的文本） */
  delays: number[];
}

export function initialWordRevealState(): WordRevealState {
  return { shown: Number.MAX_SAFE_INTEGER, count: 0, delays: [] };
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

export function createWordReveal(state: WordRevealState): (tree: Root) => void {
  return (tree: Root): void => {
    let index = 0;
    const wrapText = (node: Text, parent: Root | Element): void => {
      const replacement: (Element | Text)[] = [];
      for (const token of tokenizeWords(node.value)) {
        if (!token.word) {
          replacement.push({ type: 'text', value: token.value });
          continue;
        }
        const idx = index;
        index += 1;
        let delay = state.delays[idx];
        if (delay === undefined) {
          delay = idx >= state.shown ? Math.min((idx - state.shown) * STAGGER_MS, BACKLOG_MS) : -1;
          state.delays[idx] = delay;
        }
        replacement.push({
          type: 'element',
          tagName: 'span',
          properties:
            delay < 0 ? {} : { className: ['t-word-in'], style: `animation-delay:${delay}ms` },
          children: [{ type: 'text', value: token.value }],
        });
      }
      const at = parent.children.indexOf(node);
      if (at >= 0) (parent.children as (Element | Text)[]).splice(at, 1, ...replacement);
    };
    const visit = (node: RootContent, parent: Root | Element): void => {
      if (node.type === 'element') {
        if (SKIP_TAGS.has(node.tagName)) return;
        for (const child of [...node.children]) visit(child, node);
        return;
      }
      if (node.type === 'text') wrapText(node, parent);
    };
    for (const child of [...tree.children]) visit(child, tree);
    state.count = index;
  };
}
