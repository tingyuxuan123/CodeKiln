export type SwarmDeliveryIntent = 'question' | 'inform' | 'reply' | 'failed' | 'notice';

export interface ParsedSwarmBoardPost {
  /** 旧唤醒及工蜂投递没有轮次标识，不能按名字关联到当前轮。 */
  readonly swarmId?: string;
  readonly seq: number;
  /** 发件人标识：'coordinator' | 'system' | 'user' 或去掉前导 '@' 的工蜂名。 */
  readonly from: string;
  readonly intent: SwarmDeliveryIntent;
  readonly body: string;
  /** 协调者回传触发 4K 截断时记录被截断的字符数，否则为 null。 */
  readonly truncatedChars: number | null;
}

export interface ParsedSwarmDelivery {
  readonly kind: 'coordinator-wake' | 'worker-delivery';
  readonly posts: readonly ParsedSwarmBoardPost[];
  readonly userMessages: readonly string[];
  readonly hasRosterOrPlan: boolean;
}

const CUT_SUFFIX_RE =
  /\n\[Cut at (\d+) characters\. Read the full text with board_read for post #\d+\.\]$/;

const COORDINATOR_BLOCK_RE =
  /<swarm_roster\b[^>]*>[\s\S]*?<\/swarm_roster>|<swarm_plan>[\s\S]*?<\/swarm_plan>|<board_post\s+seq="(\d+)"\s+from="([^"]+)"\s+intent="(question|inform|reply|failed|notice)">(?:\n([\s\S]*?))?\n?<\/board_post>/g;

const WORKER_BLOCK_RE =
  /<board_post\s+seq="(\d+)"\s+from="([^"]+)"\s+intent="(question|inform|reply|failed|notice)">(?:\n([\s\S]*?))?\n?<\/board_post>|<user_message>(?:\n([\s\S]*?))?\n?<\/user_message>/g;

/** 块间允许出现的空白或 ParentNotifier 批处理插入的 `---` 分隔线。 */
const COORDINATOR_GAP_RE = /^(?:\s|---)*$/;
const WHITESPACE_ONLY_RE = /^\s*$/;

export function isDeliverySwarmId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{1,200}$/.test(value);
}

function rosterSwarmId(block: string): string | undefined {
  const tag = block.slice(0, block.indexOf('>'));
  const attrs = tag.match(/\sswarmId=\S+/g);
  if (attrs?.length !== 1) return;
  const id = /^\sswarmId="([^"]+)"$/.exec(attrs[0])?.[1];
  return id && isDeliverySwarmId(id) ? id : undefined;
}

function normalizeAuthor(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
}

function stripCutSuffix(rawBody: string): { body: string; truncatedChars: number | null } {
  const match = CUT_SUFFIX_RE.exec(rawBody);
  if (!match) return { body: rawBody, truncatedChars: null };
  const chars = Number(match[1]);
  return {
    body: rawBody.slice(0, match.index),
    truncatedChars: Number.isFinite(chars) ? chars : null,
  };
}

/**
 * 解析 `<agent-notification>` 内部由 `formatCoordinatorDelivery` 生成的 Swarm 唤醒内容。
 * 若混入非 Swarm 文本或不含任何 Swarm 结构块，返回 null 交回原渲染路径。
 */
export function parseCoordinatorSwarmDelivery(innerText: string): ParsedSwarmDelivery | null {
  if (!innerText.includes('<swarm_') && !innerText.includes('<board_post')) return null;

  COORDINATOR_BLOCK_RE.lastIndex = 0;
  let cursor = 0;
  let hasRosterOrPlan = false;
  let matchedAny = false;
  let swarmId: string | undefined;
  const seenPosts = new Set<string>();
  const posts: ParsedSwarmBoardPost[] = [];

  for (
    let match = COORDINATOR_BLOCK_RE.exec(innerText);
    match !== null;
    match = COORDINATOR_BLOCK_RE.exec(innerText)
  ) {
    const gap = innerText.slice(cursor, match.index);
    if (!COORDINATOR_GAP_RE.test(gap)) return null;
    // ParentNotifier 可能合并不同轮次的通知。无 roster 的旧通知不继承上一批的身份。
    if (gap.includes('---')) swarmId = undefined;
    cursor = match.index + match[0].length;
    matchedAny = true;

    const seqRaw = match[1];
    if (seqRaw === undefined) {
      hasRosterOrPlan = true;
      if (match[0].startsWith('<swarm_roster')) swarmId = rosterSwarmId(match[0]);
      continue;
    }
    const seq = Number(seqRaw);
    const key = `${swarmId ?? ''}:${seq}`;
    if (!Number.isInteger(seq) || seenPosts.has(key)) continue;
    seenPosts.add(key);
    const { body, truncatedChars } = stripCutSuffix(match[4] ?? '');
    posts.push({
      ...(swarmId ? { swarmId } : {}),
      seq,
      from: normalizeAuthor(match[2] ?? ''),
      intent: match[3] as SwarmDeliveryIntent,
      body,
      truncatedChars,
    });
  }

  if (!matchedAny) return null;
  if (!COORDINATOR_GAP_RE.test(innerText.slice(cursor))) return null;

  return {
    kind: 'coordinator-wake',
    posts,
    userMessages: [],
    hasRosterOrPlan,
  };
}

/**
 * 解析工蜂子会话收到的 `formatWorkerDelivery` 投递（纯 `<board_post>` / `<user_message>` 序列）。
 * 只要出现任意块外非空白文本立即返回 null，避免误判普通聊天内容。
 */
export function parseWorkerSwarmDelivery(text: string): ParsedSwarmDelivery | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('<board_post') && !trimmed.startsWith('<user_message>')) return null;

  WORKER_BLOCK_RE.lastIndex = 0;
  let cursor = 0;
  let matchedAny = false;
  const seenSeq = new Set<number>();
  const posts: ParsedSwarmBoardPost[] = [];
  const userMessages: string[] = [];

  for (let match = WORKER_BLOCK_RE.exec(text); match !== null; match = WORKER_BLOCK_RE.exec(text)) {
    const gap = text.slice(cursor, match.index);
    if (!WHITESPACE_ONLY_RE.test(gap)) return null;
    cursor = match.index + match[0].length;
    matchedAny = true;

    const seqRaw = match[1];
    if (seqRaw !== undefined) {
      const seq = Number(seqRaw);
      if (!Number.isInteger(seq) || seenSeq.has(seq)) continue;
      seenSeq.add(seq);
      const { body, truncatedChars } = stripCutSuffix(match[4] ?? '');
      posts.push({
        seq,
        from: normalizeAuthor(match[2] ?? ''),
        intent: match[3] as SwarmDeliveryIntent,
        body,
        truncatedChars,
      });
    } else if (match[5] !== undefined) {
      userMessages.push(match[5]);
    }
  }

  if (!matchedAny) return null;
  if (!WHITESPACE_ONLY_RE.test(text.slice(cursor))) return null;

  return {
    kind: 'worker-delivery',
    posts,
    userMessages,
    hasRosterOrPlan: false,
  };
}
