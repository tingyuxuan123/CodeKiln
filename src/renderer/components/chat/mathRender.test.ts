import { describe, expect, it } from 'vitest';
import { renderMathHtml } from './mathRender';

describe('renderMathHtml', () => {
  it('合法公式输出 KaTeX HTML', () => {
    const html = renderMathHtml('x^2', false);
    expect(html).toContain('katex');
  });

  it('display 模式输出 katex-display', () => {
    const html = renderMathHtml('E = mc^2', true);
    expect(html).toContain('katex-display');
  });

  it('非法公式返回 null（调用方回退显示源码）', () => {
    expect(renderMathHtml('\\frac{1}{', false)).toBeNull();
  });

  it('空公式返回 null', () => {
    expect(renderMathHtml('   ', true)).toBeNull();
  });
});
