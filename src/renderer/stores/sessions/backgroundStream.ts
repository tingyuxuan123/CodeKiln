import type { ProjectedMessage, RendererAgentEvent } from '@shared/types/agent';
import type { Conversation } from './index';
import { applyAgentEvent, isVisibleGenerationOutput, type SessionProjection } from './reducer';

type Upsert = Extract<RendererAgentEvent, { type: 'message-upsert' }>;
type Update = { event: Upsert; at: number };
interface Batch {
  original: ProjectedMessage;
  updates: Update[];
  timer: ReturnType<typeof setTimeout>;
}

const WINDOW_MS = 120;
// Worker 正常每 32ms 最多一条。即使浏览器延迟定时器，也不无限积压累计消息。
const MAX_UPDATES = 4;

function streaming(message: ProjectedMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.stopReason === 'pending' &&
    message.timing?.completedMs === undefined
  );
}

// 期间可能在本地删除、换代、驱逐或替换正文。草稿、标题等无关更新则从最新状态继承。
function matches(current: Conversation, batch: Batch): boolean {
  const first = batch.updates[0].event;
  return (
    current.generation === first.identity.generation &&
    current.lastSeq === first.seq - 1 &&
    current.messages[first.index - (current.historyBaseIndex ?? 0)] === batch.original
  );
}

/** 后台只合并已有 assistant 末条的连续更新。按到达顺序归并，保留真实 seq 和输出时间。 */
export class BackgroundStream {
  private readonly pending = new Map<string, Batch>();

  constructor(
    private readonly read: (id: string) => Conversation | undefined,
    private readonly publish: (id: string, next: SessionProjection) => void
  ) {}

  enqueue(event: Upsert, at: number): boolean {
    const id = event.identity.sessionId;
    const current = this.read(id);
    const last = current?.messages.at(-1);
    const batch = this.pending.get(id);
    if (
      !current?.started ||
      current.status !== 'running' ||
      current.spawning ||
      current.reloading ||
      current.rewinding ||
      current.historyLoading ||
      !current.title ||
      current.generation !== event.identity.generation ||
      !last ||
      last.optimistic ||
      !streaming(last) ||
      !streaming(event.message) ||
      event.deliveryId !== undefined ||
      event.index !== (current.historyBaseIndex ?? 0) + current.messages.length - 1 ||
      event.seq !== (batch?.updates.at(-1)?.event.seq ?? current.lastSeq) + 1
    )
      return false;

    // 无输出巡检每秒取一次心跳。沉默后恢复的首个可见增量不能等合并窗口结束。
    const lastOutputAt = current.lastOutputAt ?? current.runStartedAt;
    if (
      lastOutputAt !== undefined &&
      at - lastOutputAt >= 1000 &&
      isVisibleGenerationOutput(event.message, last)
    )
      return false;

    if (batch) {
      if (!matches(current, batch) || batch.updates[0].event.index !== event.index) return false;
      batch.updates.push({ event, at });
      if (batch.updates.length >= MAX_UPDATES) this.flush(id);
    } else {
      this.pending.set(id, {
        original: last,
        updates: [{ event, at }],
        timer: setTimeout(() => this.flush(id), WINDOW_MS),
      });
    }
    return true;
  }

  flush(id: string): void {
    const batch = this.pending.get(id);
    if (!batch) return;
    this.pending.delete(id);
    clearTimeout(batch.timer);
    const current = this.read(id);
    if (!current?.started || !matches(current, batch)) return;
    let next: SessionProjection = current;
    for (const { event, at } of batch.updates) next = applyAgentEvent(next, id, event, at);
    this.publish(id, next);
  }

  flushAll(): void {
    for (const id of this.pending.keys()) this.flush(id);
  }
}
