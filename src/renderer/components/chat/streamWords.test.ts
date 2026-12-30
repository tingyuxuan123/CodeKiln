import type { Element, Root, Text } from 'hast';
import { describe, expect, it } from 'vitest';
import { createWordReveal, initialWordRevealState, tokenizeWords } from './streamWords';

function paragraph(text: string): Root {
  return {
    type: 'root',
    children: [
      { type: 'element', tagName: 'p', properties: {}, children: [{ type: 'text', value: text }] },
    ],
  };
}

function spans(tree: Root): Element[] {
  const out: Element[] = [];
  const walk = (node: Element | Text | Root): void => {
    if (node.type === 'element') {
      if (node.tagName === 'span') out.push(node);
      for (const child of node.children) walk(child as Element | Text);
    } else if (node.type === 'root') {
      for (const child of node.children) walk(child as Element | Text);
    }
  };
  walk(tree);
  return out;
}

function delayOf(span: Element): number {
  const style = String(span.properties.style ?? '');
  const m = /animation-delay:(\d+)ms/.exec(style);
  return m ? Number(m[1]) : -1;
}

describe('tokenizeWords', () => {
  it('CJK 按字、拉丁按词、空白单独成段且拼接等于原文', () => {
    const tokens = tokenizeWords('你好 world');
    expect(tokens.map((t) => t.value)).toEqual(['你', '好', ' ', 'world']);
    expect(tokens.map((t) => t.word)).toEqual([true, true, false, true]);
    expect(tokens.map((t) => t.value).join('')).toBe('你好 world');
  });

  it('标点跟随拉丁词，不单独动画', () => {
    const tokens = tokenizeWords('hello, world!');
    expect(tokens.filter((t) => t.word).map((t) => t.value)).toEqual(['hello,', 'world!']);
  });
});

describe('createWordReveal', () => {
  it('新词按 6ms 错峰得到动画延迟', () => {
    const state = { shown: 0, count: 0 };
    const tree = paragraph('a b c');
    createWordReveal(state)(tree);
    const words = spans(tree);
    expect(words).toHaveLength(3);
    expect(words.map(delayOf)).toEqual([0, 6, 12]);
    expect(state.count).toBe('a b c'.length);
    expect(words[0]?.properties.className).toEqual(['t-word-in']);
  });

  it('已揭示的词合为连续文本，只有新词重新错峰', () => {
    const state = { shown: 0, count: 0 };
    const reveal = createWordReveal(state);
    reveal(paragraph('a b c'));
    state.shown = state.count;
    const tree = paragraph('a b c d e');
    reveal(tree);
    expect(spans(tree).map(delayOf)).toEqual([0, 6]);
    expect((tree.children[0] as Element).children[0]).toEqual({ type: 'text', value: 'a b c ' });
  });

  it('积压超过上限时延迟封顶 60ms', () => {
    const state = { shown: 0, count: 0 };
    const text = Array.from({ length: 30 }, (_, i) => `w${i}`).join(' ');
    const tree = paragraph(text);
    createWordReveal(state)(tree);
    expect(delayOf(spans(tree).at(-1)!)).toBe(60);
  });

  it('大批次在整棵树共用上限，尾部不切开 emoji', () => {
    const tree = paragraph('文'.repeat(2000));
    tree.children.push(...paragraph(`🚀${'字'.repeat(63)}`).children);
    createWordReveal({ shown: 0, count: 0 })(tree);
    const words = spans(tree);
    expect(words.length).toBeLessThanOrEqual(64);
    expect(words.length).toBeGreaterThan(0);
    for (const node of tree.children as Element[]) {
      for (const child of node.children) {
        if (child.type === 'text') expect(child.value).not.toMatch(/[\uD800-\uDBFF]$/);
      }
    }
  });

  it.each(['pre', 'code', 'table', 'svg', 'math'])('%s 子树不包词也不计数', (tagName) => {
    const state = { shown: 0, count: 0 };
    const tree: Root = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName,
          properties: {},
          children: [{ type: 'text', value: 'let a = 1' }],
        },
      ],
    };
    createWordReveal(state)(tree);
    expect(spans(tree)).toHaveLength(0);
    expect(state.count).toBe(0);
  });

  it('挂载时已在场的文本保持纯文本', () => {
    const state = initialWordRevealState();
    const tree = paragraph('已有的 文本');
    createWordReveal(state)(tree);
    expect(spans(tree)).toHaveLength(0);
    // 提交后 shown 同步，再来的新词恢复动画（新(0ms) 词(6ms)）
    state.shown = state.count;
    const grown = paragraph('已有的 文本 新词');
    createWordReveal(state)(grown);
    expect(delayOf(spans(grown).at(-1)!)).toBe(6);
  });
});
