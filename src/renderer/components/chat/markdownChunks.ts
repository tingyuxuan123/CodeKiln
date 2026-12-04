/**
 * 流式长回复的增量分块（对齐 Kettu chunks.ts 的语义）：
 * settled 前缀块不再变化，只有尾块随 token 重解析，长回复的每次流式更新只花尾块的成本。
 * 切块只落在顶层块边界（remark-parse 的 position），列表/表格不会被从中间切开；
 * 末尾两个块始终视为 live——段落可能长成 setext 标题、列表可能再来一项。
 * 脚注与链接定义跨全文解析，出现时退回单块。
 */
import remarkParse from 'remark-parse';
import { unified } from 'unified';

export const CHUNK_SIZE = 3000;

const LIVE_BLOCKS = 2;
const FOOTNOTE = /\[\^[\w-]{1,200}\]/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/m;

const parser = unified().use(remarkParse);

export interface MarkdownChunks {
  /** 拼接即原文；除最后一块外都已 settled */
  chunks: string[];
  /** 文本长到该值才重新审视尾块能否切出新的 settled 块 */
  retryAt: number;
}

export function splitMarkdownChunks(text: string, previous?: MarkdownChunks): MarkdownChunks {
  const chunks: string[] = [];
  let offset = 0;
  for (const chunk of previous?.chunks.slice(0, -1) ?? []) {
    if (!text.startsWith(chunk, offset)) break;
    chunks.push(chunk);
    offset += chunk.length;
  }
  const kept = previous !== undefined && chunks.length === previous.chunks.length - 1;
  // settled 块里不含脚注/链接定义，只需检查其后的文本
  const rest = text.slice(offset);
  if (FOOTNOTE.test(rest) || LINK_DEFINITION.test(rest)) return { chunks: [text], retryAt: 0 };
  if (kept && previous && text.length < previous.retryAt) {
    return { chunks: [...chunks, rest], retryAt: previous.retryAt };
  }
  for (;;) {
    const length = settledLength(text, offset);
    if (length === 0) break;
    chunks.push(text.slice(offset, offset + length));
    offset += length;
  }
  const tail = text.length - offset;
  return {
    chunks: [...chunks, text.slice(offset)],
    // 尾块超长说明是一个仍在到达的大块；再长半个 chunk 才重新审视
    retryAt: tail > CHUNK_SIZE ? text.length + CHUNK_SIZE / 2 : offset + CHUNK_SIZE + 1,
  };
}

/** 从 offset 起下一个 settled 块的长度；后面仍是 live 文本时返回 0 */
function settledLength(text: string, offset: number): number {
  const rest = text.length - offset;
  if (rest <= CHUNK_SIZE) return 0;
  // 只解析一个窗口而非全部剩余文本，长消息的分块保持线性
  for (let window = 2 * CHUNK_SIZE; ; window *= 2) {
    const tree = parser.parse(text.slice(offset, offset + window));
    let length = 0;
    for (const block of tree.children.slice(0, -LIVE_BLOCKS)) {
      const end = block.position?.end.offset;
      if (end === undefined) break;
      length = end;
      if (length >= CHUNK_SIZE) break;
    }
    if (length > 0 || window >= rest) return length;
  }
}
