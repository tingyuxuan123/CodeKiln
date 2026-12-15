import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { codeToHtml } from './snippetHighlighter';

describe('聊天代码语言', () => {
  it.each([
    ['diff', '+added\n-removed'],
    ['SQL', 'SELECT name FROM people'],
    ['toml', '[package]'],
    ['c', 'int x = 1;'],
    ['cpp', 'class Example {};'],
    ['java', 'public class Foo {}'],
    ['swift', 'let x = 42'],
    ['kotlin', 'val answer = 42'],
    ['docker', 'FROM node:22'],
    ['dockerfile', 'FROM node:22'],
    ['c#', 'public class Foo {}'],
    ['xml', '<foo key="value" />'],
    ['graphql', 'query Test { user { id } }'],
  ])('%s 有实际双主题 token', async (lang, code) => {
    const html = await codeToHtml(code, lang);
    expect(html).toMatch(/<span style="color:[^";]+;--shiki-dark:/);
  });

  it.each(['__proto__', 'constructor', '../sql', 'demo.plugin:unknown'])(
    '未知语言 %s 仅转义输出',
    async (lang) => {
      const html = await codeToHtml('<script>alert(1)</script>', lang);
      const { document } = parseHTML(html ?? '');
      expect(document.querySelector('code')?.textContent).toBe('<script>alert(1)</script>');
      expect(document.querySelector('script')).toBeNull();
    }
  );
});
