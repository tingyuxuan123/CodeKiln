import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE, splitMarkdownChunks } from './markdownChunks';

const parser = unified().use(remarkParse);

function longText(n: number): string {
  return Array.from({ length: n }, (_, i) => `段落 ${i}：${'内容'.repeat(40)}\n\n`).join('');
}

describe('splitMarkdownChunks', () => {
  it('短文本只有一块', () => {
    expect(splitMarkdownChunks('你好').chunks).toEqual(['你好']);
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
