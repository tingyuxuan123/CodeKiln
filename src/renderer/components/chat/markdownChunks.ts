/**
 * 流式长回复的增量分块（对齐 Kettu chunks.ts 的语义）：
 * settled 前缀块不再变化，只有尾块随 token 重解析，长回复的每次流式更新只花尾块的成本。
 * 切块只落在顶层块边界（remark-parse 的 position），列表/表格不会被从中间切开；
 * 末尾两个块始终视为 live——段落可能长成 setext 标题、列表可能再来一项。
 * 脚注与链接定义跨全文解析，出现时退回单块。
 */
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { type OpenFence, openFenceState, updateOpenFence } from './incrementalFence';

export const CHUNK_SIZE = 800;

const LIVE_BLOCKS = 2;
const FOOTNOTE = /\[\^[\w-]{1,200}\]/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/m;

const parser = unified().use(remarkParse).use(remarkGfm);
const FENCE_LINE = /(?:^|[\r\n]) {0,3}(?:`{3}|~{3})[^\r\n]*[\r\n]/;

export interface MarkdownChunks {
  /** 拼接即原文；除最后一块外都已 settled */
  chunks: string[];
  /** 文本长到该值才重新审视尾块能否切出新的 settled 块 */
  retryAt: number;
  /** 仅供 live 尾块渲染，chunks 仍逐字保留原文。 */
  openFence?: OpenFence;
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
  const rest = text.slice(offset);
  // 单行不可能有可冻结的前缀，也不可能有已完成的开围栏行。
  if (!/[\r\n]/.test(rest)) {
    return { chunks: [...chunks, rest], retryAt: offset + CHUNK_SIZE + 1 };
  }
  const oldTail = kept && previous ? previous.chunks.at(-1) : undefined;
  const appended = oldTail !== undefined && rest.startsWith(oldTail);
  if (appended && previous?.openFence) {
    const openFence = updateOpenFence(rest, previous.openFence);
    if (openFence) return { chunks: [...chunks, rest], retryAt: 0, openFence };
  }

  // 即使尚未到达分块阈值，也及时捕获新完成的开围栏行。
  const prior = appended ? oldTail.replace(/\r$/, '') : '';
  const lastLine = Math.max(prior.lastIndexOf('\n'), prior.lastIndexOf('\r')) + 1;
  const candidate = FENCE_LINE.test(rest.slice(lastLine));
  // 仍然回退为单块，但围栏里的字面定义不应让代码本身失去增量能力。
  if (FOOTNOTE.test(rest) || LINK_DEFINITION.test(rest)) {
    const openFence = candidate ? openFenceState(text, parser.parse(text)) : undefined;
    return { chunks: [text], retryAt: 0, openFence };
  }
  if (appended && previous && text.length < previous.retryAt && !candidate) {
    return { chunks: [...chunks, rest], retryAt: previous.retryAt };
  }
  for (;;) {
    const tail = text.slice(offset);
    const result = splitTail(tail, candidate);
    if (typeof result !== 'number') {
      return { chunks: [...chunks, tail], retryAt: 0, openFence: result };
    }
    if (result === 0) break;
    chunks.push(tail.slice(0, result));
    offset += result;
  }
  const tail = text.length - offset;
  return {
    chunks: [...chunks, text.slice(offset)],
    // 尾块超长说明是一个仍在到达的大块；再长半个 chunk 才重新审视
    retryAt: tail > CHUNK_SIZE ? text.length + CHUNK_SIZE / 2 : offset + CHUNK_SIZE + 1,
  };
}

/** 优先冻结完整顶层块；不能切时尝试缓存末尾围栏的已完成行。 */
function splitTail(tail: string, candidate: boolean): number | OpenFence {
  if (tail.length <= CHUNK_SIZE && !candidate) return 0;
  for (let window = 2 * CHUNK_SIZE; ; window *= 2) {
    const tree = parser.parse(tail.slice(0, window));
    let length = 0;
    if (tail.length > CHUNK_SIZE) {
      for (const block of tree.children.slice(0, -LIVE_BLOCKS)) {
        const end = block.position?.end.offset;
        if (end === undefined) break;
        length = end;
        if (length >= CHUNK_SIZE) break;
      }
    }
    if (length > 0) return length;
    const fence = openFenceState(tail, tree);
    if (fence) return fence;
    if (window >= tail.length) return 0;
  }
}
