import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it, vi } from 'vitest';
import { CHUNK_SIZE, splitMarkdownChunks } from './markdownChunks';

const parser = unified().use(remarkParse);

function longText(n: number): string {
  return Array.from({ length: n }, (_, i) => `段落 ${i}：${'内容'.repeat(40)}\n\n`).join('');
}

describe('splitMarkdownChunks', () => {
  it('短文本只有一块', () => {
    expect(splitMarkdownChunks('你好').chunks).toEqual(['你好']);
  });

  it('无换行的长段落不能切出前缀，跨多个阈值也无需试解析分块', () => {
    const parse = vi.spyOn(Object.getPrototypeOf(unified()), 'parse');
    try {
      let text = '段'.repeat(12000);
      let split = splitMarkdownChunks(text);
      for (let i = 0; i < 3; i++) {
        text += '文'.repeat(500);
        split = splitMarkdownChunks(text, split);
        expect(split.chunks).toEqual([text]);
      }
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('长文本切出多块且拼接等于原文', () => {
    const text = longText(60);
    expect(text.length).toBeGreaterThan(CHUNK_SIZE);
    const { chunks } = splitMarkdownChunks(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(text);
  });

  it('settled 块都结束在顶层块边界', () => {
    const { chunks } = splitMarkdownChunks(longText(60));
    for (const chunk of chunks.slice(0, -1)) {
      const tree = parser.parse(chunk);
      const last = tree.children.at(-1);
      expect(last?.position?.end.offset).toBe(chunk.length);
    }
  });

  it('文本只增长时复用已 settled 的前缀块', () => {
    const text = longText(60);
    const first = splitMarkdownChunks(text);
    const grown = splitMarkdownChunks(text + longText(20), first);
    expect(grown.chunks.slice(0, first.chunks.length - 1)).toEqual(first.chunks.slice(0, -1));
    expect(grown.chunks.join('')).toBe(text + longText(20));
  });

  it('持续增长的同个列表不会被从中间切开', () => {
    const list = '- 项目\n'.repeat(700);
    expect(list.length).toBeGreaterThan(CHUNK_SIZE);
    expect(splitMarkdownChunks(list).chunks).toHaveLength(1);
  });

  it('含脚注的长文本退回单块（脚注跨全文解析）', () => {
    const text = `${longText(60)}[^1]: 注释`;
    expect(splitMarkdownChunks(text).chunks).toHaveLength(1);
  });

  it('含链接定义的长文本退回单块', () => {
    const text = `${longText(60)}[a]: https://example.com`;
    expect(splitMarkdownChunks(text).chunks).toHaveLength(1);
  });

  it('短文本的 retryAt 在 CHUNK_SIZE 之后', () => {
    expect(splitMarkdownChunks('你好').retryAt).toBeGreaterThan(CHUNK_SIZE);
  });

  it('中等长度回复即可切出 settled 前缀块，降低流式尾块重解析成本', () => {
    expect(CHUNK_SIZE).toBeLessThanOrEqual(1000);
    const medium = longText(16);
    expect(medium.length).toBeGreaterThan(CHUNK_SIZE);
    const { chunks } = splitMarkdownChunks(medium);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(medium);
  });
});

describe('未闭合顶层代码围栏', () => {
  it.each([
    ['````', '\n'],
    ['~~~', '\r\n'],
    ['   ~~~', '\r'],
    ['   ```', '\r\n'],
  ])('%j + %j 每次追加与完整 code 节点一致', (opener, newline) => {
    const marker = opener.trim();
    let text = `引言\n\n${opener}ts filename="a.ts"${newline}  abc`;
    let split = splitMarkdownChunks(text);
    for (const part of [
      newline,
      '\tfoo',
      newline,
      '   🚀',
      newline,
      marker.slice(1),
      newline,
      `    ${marker}`,
      newline,
      '\r',
      '\n',
      '\ud83d',
      '\ude80',
      '\r',
      '   ',
      '\n',
      'tail',
      newline,
    ]) {
      text += part;
      split = splitMarkdownChunks(text, split);
      expect(split.chunks.join('')).toBe(text);
      const expected = parser.parse(text).children.at(-1);
      expect(expected?.type).toBe('code');
      expect(split.openFence?.value).toBe(expected?.type === 'code' ? expected.value : null);
    }
    text += `  ${marker}${marker[0]} \t${newline}下一段`;
    split = splitMarkdownChunks(text, split);
    expect(split.openFence).toBeUndefined();
    expect(split.chunks.join('')).toBe(text);
    expect(parser.parse(split.chunks.at(-1)!).children.at(-1)?.type).toBe('paragraph');
  });

  it('开围栏行末 CRLF 跨快照，首行不会多出换行', () => {
    const first = splitMarkdownChunks('~~~ts\r');
    const next = splitMarkdownChunks('~~~ts\r\nabc\n', first);
    expect(next.openFence?.value).toBe('abc');
  });

  it('围栏里的脚注、链接定义是代码，仍可增量追加', () => {
    const body = '[a]: https://example.com\n[^1]: abc\n';
    const text = `~~~\n${body}`;
    const first = splitMarkdownChunks(text);
    const grown = splitMarkdownChunks(`${text}end`, first);
    expect(grown.openFence?.value).toBe(`${body}end`);
    expect(grown.chunks.join('')).toBe(`${text}end`);
  });

  it('缩短、替换、闭合及嵌套围栏不复用原来的增量内容', () => {
    const first = splitMarkdownChunks(`~~~\n${'abc\n'.repeat(400)}`);
    expect(first.openFence).toBeDefined();
    expect(splitMarkdownChunks('~~~\nnew', first).openFence?.value).toBe('new');
    for (const text of [
      '普通文本',
      '> ~~~\n> abc',
      '- ~~~\n  abc',
      '    ~~~\n    abc',
      '~~~\nabc\n~~~',
    ]) {
      expect(splitMarkdownChunks(text, first).openFence).toBeUndefined();
    }
  });
});
