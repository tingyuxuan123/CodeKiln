import type { Code, InlineCode, Paragraph, Root, Text } from 'mdast';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { normalizeMathDelimiters, remarkMath } from './markdownMath';

/** 解析并跑 remarkMath，返回 mdast（file.value 提供原文，供 raw 切片） */
function parseMath(src: string): Root {
  const proc = unified().use(remarkParse).use(remarkMath);
  const tree = proc.parse(src);
  return proc.runSync(tree, src) as Root;
}

function firstParagraph(tree: Root): Paragraph {
  const node = tree.children[0];
  if (node?.type !== 'paragraph') throw new Error(`expected paragraph, got ${node?.type}`);
  return node;
}

describe('normalizeMathDelimiters', () => {
  it('行内 \\(x\\) 归一为 $x$', () => {
    expect(normalizeMathDelimiters('设 \\(x^2\\) 为正')).toBe('设 $x^2$ 为正');
  });

  it('独占多行的 \\[...\\] 归一为 $$ 块', () => {
    const src = '前文\n\n\\[\nE = mc^2\n\\]\n\n后文';
    expect(normalizeMathDelimiters(src)).toBe('前文\n\n$$\nE = mc^2\n$$\n\n后文');
  });

  it('行内 \\[a+b\\] 归一为 $$a+b$$', () => {
    expect(normalizeMathDelimiters('行内 \\[a+b\\] 结束')).toBe('行内 $$a+b$$ 结束');
  });

  it('代码围栏内的定界符不动', () => {
    const src = '```\n\\(x\\)\n\\[\n\\]\n```';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('行内代码里的定界符不动', () => {
    const src = '命令 `\\(x\\)` 与 `\\[y\\]` 保持原样';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('转义反斜杠后的括号（\\\\(）不是公式', () => {
    const src = '字面 \\\\(x\\\\) 不转换';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('未闭合的 \\( 保持原样（流式安全）', () => {
    const src = '正在写 \\(x^2';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('未闭合的 \\[ 块保持原样', () => {
    const src = '前文\n\n\\[\nE = mc^2';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('不含定界符时原样返回', () => {
    const src = '普通文本 $x$ 与 $$y$$';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('缩进代码行里的定界符不动', () => {
    const src = '正文\n\n    \\(x\\)\n';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });
});

describe('remarkMath 块级公式', () => {
  it('独占段落的 $$...$$ 变成 lang=math 的代码块', () => {
    const tree = parseMath('前文\n\n$$\nE = mc^2\n$$\n\n后文');
    expect(tree.children.map((c) => c.type)).toEqual(['paragraph', 'code', 'paragraph']);
    const code = tree.children[1] as Code;
    expect(code.lang).toBe('math');
    expect(code.value).toBe('E = mc^2');
  });

  it('块级公式保留 LaTeX 反斜杠命令（\\\\ 换行不被 markdown 转义吃掉）', () => {
    const tree = parseMath('$$\na \\\\ b\n$$');
    const code = tree.children[0] as Code;
    expect(code.type).toBe('code');
    expect(code.value).toBe('a \\\\ b');
  });

  it('未闭合的 $$ 段落保持文本（流式安全）', () => {
    const tree = parseMath('$$\nE = mc^2');
    expect(tree.children[0]?.type).toBe('paragraph');
  });
});

describe('remarkMath 行内公式', () => {
  it('$x^2$ 变成 language-math 的行内代码', () => {
    const tree = parseMath('设 $x^2$ 为正');
    const p = firstParagraph(tree);
    expect(p.children.map((c) => c.type)).toEqual(['text', 'inlineCode', 'text']);
    const code = p.children[1] as InlineCode;
    expect(code.value).toBe('x^2');
    expect(code.data?.hProperties).toMatchObject({ className: ['language-math'] });
    expect((p.children[0] as Text).value).toBe('设 ');
    expect((p.children[2] as Text).value).toBe(' 为正');
  });

  it('同一行的多个公式各自拆开、文本 preserved', () => {
    const tree = parseMath('设 $x$ 与 $y$ 相等');
    const p = firstParagraph(tree);
    expect(p.children.map((c) => c.type)).toEqual([
      'text',
      'inlineCode',
      'text',
      'inlineCode',
      'text',
    ]);
    expect((p.children[1] as InlineCode).value).toBe('x');
    expect((p.children[3] as InlineCode).value).toBe('y');
  });

  it('价格 $5 到 $10 不是公式（Pandoc 规则：闭 $ 前不能是空格）', () => {
    const tree = parseMath('价格 $5 到 $10 之间');
    const p = firstParagraph(tree);
    expect(p.children).toHaveLength(1);
    expect(p.children[0]?.type).toBe('text');
  });

  it('闭 $ 后紧跟数字不是公式', () => {
    const tree = parseMath('$5x$3');
    const p = firstParagraph(tree);
    expect(p.children.every((c) => c.type === 'text')).toBe(true);
  });

  it('开 $ 后是空格不是公式', () => {
    const tree = parseMath('a $ b $ c');
    const p = firstParagraph(tree);
    expect(p.children.every((c) => c.type === 'text')).toBe(true);
  });

  it('转义的 \\$ 不触发公式', () => {
    const tree = parseMath('价格 \\$x\\$ 不变');
    const p = firstParagraph(tree);
    expect(p.children.every((c) => c.type === 'text')).toBe(true);
  });

  it('行内 $$x$$ 标记为 language-math-display', () => {
    const tree = parseMath('看 $$x$$ 呀');
    const p = firstParagraph(tree);
    const code = p.children[1] as InlineCode;
    expect(code.value).toBe('x');
    expect(code.data?.hProperties).toMatchObject({ className: ['language-math-display'] });
  });

  it('既有行内代码 `$x$` 不被改成公式', () => {
    const tree = parseMath('命令 `$x$` 原样');
    const p = firstParagraph(tree);
    const code = p.children.find((c) => c.type === 'inlineCode') as InlineCode;
    expect(code.value).toBe('$x$');
    expect(code.data?.hProperties).toBeUndefined();
  });

  it('公式里的反斜杠命令保留原文（\\frac 不被转义解码）', () => {
    const tree = parseMath('设 $\\frac{a}{b}$ 为比值');
    const p = firstParagraph(tree);
    const code = p.children[1] as InlineCode;
    expect(code.value).toBe('\\frac{a}{b}');
  });

  it('公式外的转义字符仍按解码后的文本输出', () => {
    const tree = parseMath('a \\& $x$ b');
    const p = firstParagraph(tree);
    expect((p.children[0] as Text).value).toBe('a & ');
    expect((p.children[1] as InlineCode).value).toBe('x');
  });

  it('含 HTML 实体的文本节点保守跳过，不破坏原文', () => {
    const tree = parseMath('a &amp; $x$ b');
    const p = firstParagraph(tree);
    expect(p.children.map((c) => c.type)).toEqual(['text']);
    expect((p.children[0] as Text).value).toBe('a & $x$ b');
  });
});
