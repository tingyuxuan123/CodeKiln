import type { AgentSessionCustomEntry, ProjectedMessage } from '@shared/types/agent';
import {
  buildTimeline,
  completedEditWriteFingerprint,
  patchStreamingTimeline,
  type TimelineItem,
} from '@/stores/sessions/timeline';
import { turnFileChanges } from './turnFileChanges';

interface Input extends Omit<NonNullable<Parameters<typeof buildTimeline>[4]>, 'runDividers'> {
  conversationId: string;
  messages: ProjectedMessage[];
  customEntries: readonly AgentSessionCustomEntry[];
  cwd?: string;
  running: boolean;
  historyBaseIndex: number;
}

interface Projection {
  input: Input;
  items: TimelineItem[];
  signature: string;
  turnFiles: { conversationId: string; summaries: ReturnType<typeof turnFileChanges> };
}

function sameOptions(a: Input, b: Input) {
  return (
    a.running === b.running &&
    a.cwd === b.cwd &&
    a.customEntries === b.customEntries &&
    a.historyBaseIndex === b.historyBaseIndex &&
    a.compaction === b.compaction &&
    a.compactionNoticeAt === b.compactionNoticeAt &&
    a.pendingApprovals === b.pendingApprovals &&
    a.toolOutputs === b.toolOutputs &&
    a.toolStartedAt === b.toolStartedAt
  );
}

/** 每个会话只留最近一次投影。弱键使 store 的正文驱逐也能释放行、工具输出和文件差异。 */
export function createChatTimelineCache() {
  const recent = new Map<string, WeakMap<ProjectedMessage[], Projection>>();
  let current: Projection | undefined;
  return (input: Input) => {
    const { conversationId, messages, running, customEntries, cwd, historyBaseIndex } = input;
    const slot = recent.get(conversationId);
    const hit = slot?.get(messages);
    recent.delete(conversationId);
    if (slot && hit && sameOptions(hit.input, input)) {
      recent.set(conversationId, slot);
      current = hit;
      return hit;
    }

    // 后台期间可能重读、回退或补页。跨会话只有完整命中才可复用，不能只按末条 key 打补丁。
    const previous = current?.input.conversationId === conversationId ? current : undefined;
    const samePrefix =
      previous &&
      running &&
      previous.input.messages.length === messages.length &&
      (previous.input.messages === messages ||
        messages.every(
          (message, i) => i === messages.length - 1 || previous.input.messages[i] === message
        ));
    const patched =
      samePrefix && sameOptions(previous.input, input)
        ? patchStreamingTimeline(previous.items, messages, running, historyBaseIndex)
        : null;
    const items = patched ?? buildTimeline(messages, running, customEntries, cwd, input);
    const signature =
      patched && previous
        ? previous.signature
        : `${completedEditWriteFingerprint(messages)}|${items.reduce(
            (acc, item) =>
              item.kind === 'text' && item.turnEnd && !item.streaming ? `${acc},${item.key}` : acc,
            ''
          )}`;
    const turnFiles =
      previous &&
      previous.signature === signature &&
      previous.input.cwd === cwd &&
      previous.input.historyBaseIndex === historyBaseIndex &&
      (previous.input.messages === messages ||
        (samePrefix && messages.at(-1)?.role === 'assistant'))
        ? previous.turnFiles
        : { conversationId, summaries: turnFileChanges(items, cwd, historyBaseIndex) };
    current = { input, items, signature, turnFiles };
    recent.set(conversationId, new WeakMap([[messages, current]]));
    if (recent.size > 6) recent.delete(recent.keys().next().value ?? '');
    return current;
  };
}
