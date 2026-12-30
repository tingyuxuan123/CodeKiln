import type { Conversation } from './index';

// 正文每帧都会换表。用独立的弱键表示目录版本，不让缓存持有旧表和已经驱逐的长对话。
// 直接换表（增删、快照、恢复）天然产生新版本，只有下方单行更新能复用。
const revisions = new WeakMap<object, object>();

export function directoryRevision(conversations: object): object {
  let revision = revisions.get(conversations);
  if (!revision) {
    revision = {};
    revisions.set(conversations, revision);
  }
  return revision;
}

// 只允许不参与目录、持久化和活动摘要的字段。新增字段默认使缓存失效。
const transient = new Set<keyof Conversation>([
  'messages',
  'lastSeq',
  'lastOutputAt',
  'toolOutputs',
  'toolStartedAt',
  'toolDeadlineAt',
]);

function sameMetadata(current: Conversation, next: Conversation): boolean {
  if (current.messages !== next.messages) {
    // 侧栏排序用尾条，持久化缺少 lastActiveAt 时回退至首条。
    if (
      current.messages.at(-1)?.timestamp !== next.messages.at(-1)?.timestamp ||
      current.messages[0]?.timestamp !== next.messages[0]?.timestamp
    )
      return false;
  }
  for (const key of Object.keys(next) as (keyof Conversation)[]) {
    if (current[key] !== next[key] && !transient.has(key)) return false;
  }
  return true;
}

export function patchConversation(
  conversations: Record<string, Conversation>,
  id: string,
  updates: Partial<Conversation>
): Record<string, Conversation> {
  const current = conversations[id];
  // 异步回调晚到时会话可能已删除，不重新创建缺字段的会话。
  if (!current) return conversations;
  const next = { ...current, ...updates };
  const table = { ...conversations, [id]: next };
  if (sameMetadata(current, next)) revisions.set(table, directoryRevision(conversations));
  return table;
}
