/**
 * KaTeX 渲染的纯函数封装（与组件分离，便于 node 环境单测）。
 * 非法/空公式返回 null，调用方回退显示源码——流式中闭合但不完整的公式也走这条路。
 */
import katex from 'katex';

export function renderMathHtml(tex: string, display: boolean): string | null {
  if (!tex.trim()) return null;
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      throwOnError: true,
      output: 'htmlAndMathml',
      strict: 'ignore',
    });
  } catch {
    return null;
  }
}
