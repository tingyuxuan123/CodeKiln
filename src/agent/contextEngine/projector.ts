import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  type BudgetConfig,
  type BudgetReport,
  type CompressionBlock,
  evaluateBudget,
  renderBudgetLine,
} from '@shared/contextEngine';
import type { PartitionName, RequestManifest } from '@shared/contextEngine/requestManifest';
import type { LedgerMessage, SessionContextSnapshot } from './ledger';
import type { MemoryProjection } from './memoryPrefix';
import { budgetMessageBytes } from './messageBudget';
import { DELIVERY_CHECK } from './prompt';
import { RESTRICTED_REQUEST_NOTICE } from './restrictedGate';

export interface ProjectContextOptions {
  memory?: MemoryProjection;
  cwd: string;
  config: BudgetConfig;
  now?: number;
  /** System and tool tokens already known to the caller. */
  overhead?: number;
  toolTokens?: number;
  restricted?: boolean;
  memoryErrors?: string[];
  thinkingEnabled?: boolean;
}

export interface ProjectedTopBlock {
  ref: string;
  tokens: number;
}

export interface ProjectContextResult {
  messages: AgentMessage[];
  report: BudgetReport;
  top: ProjectedTopBlock[];
  partitions: RequestManifest['partitions'];
}

interface ProjectedEntry {
  message: AgentMessage;
  ref?: string;
  branchIndex?: number;
  summary?: boolean;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function roleOf(message: unknown): string | undefined {
  const role = asRecord(message)?.role;
  return typeof role === 'string' ? role : undefined;
}

function messageTimestamp(message: unknown): number | undefined {
  const timestamp = asRecord(message)?.timestamp;
  return typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : undefined;
}

function refSequence(ref: string): number | undefined {
  const match = /^m(\d+)$/.exec(ref);
  if (!match) return undefined;
  const sequence = Number(match[1]);
  return Number.isSafeInteger(sequence) ? sequence : undefined;
}

function toolCallIds(message: unknown): string[] {
  const content = asRecord(message)?.content;
  if (!Array.isArray(content)) return [];
  return content
    .map(asRecord)
    .filter(
      (block): block is Record<string, unknown> =>
        block?.type === 'toolCall' && typeof block.id === 'string' && block.id.length > 0
    )
    .map((block) => block.id as string)
    .sort();
}

function toolResultId(message: unknown): string | undefined {
  const id = asRecord(message)?.toolCallId;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

function contentFingerprint(message: unknown): string {
  const content = asRecord(message)?.content;
  let text: string;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        const block = asRecord(part);
        const kind = typeof block?.type === 'string' ? block.type : '';
        const value = typeof block?.text === 'string' ? block.text : '';
        return `${kind}\u0000${value}`;
      })
      .join('\u0001');
  } else text = '';
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

interface LedgerKeys {
  loose: string;
  exact: string;
  call?: string;
}

function keysOf(
  role: string,
  timestamp: number | undefined,
  callIds: readonly string[],
  resultId: string | undefined,
  message: unknown
): LedgerKeys {
  const identity =
    role === 'assistant' ? callIds.join(',') : role === 'toolResult' ? (resultId ?? '') : '';
  const base = `${role}\u0000${timestamp ?? ''}\u0000${identity}`;
  const hasContentKey = role === 'user' || role === 'assistant';
  const fingerprint = hasContentKey ? contentFingerprint(message) : '';
  const loose = base;
  const exact = `${base}\u0000${fingerprint}`;
  const call =
    role === 'assistant' && callIds.length > 0
      ? `assistant\u0000${callIds.join(',')}`
      : role === 'toolResult' && resultId
        ? `toolResult\u0000${resultId}`
        : undefined;
  return { loose, exact, call };
}

function pushIndex(map: Map<string, number[]>, key: string | undefined, index: number): void {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(index);
  else map.set(key, [index]);
}

function firstAtOrAfter(list: readonly number[] | undefined, cursor: number): number | undefined {
  if (!list) return undefined;
  for (const index of list) {
    if (index >= cursor) return index;
  }
  return undefined;
}

/**
 * Ordered alignment from the cleaned Pi branch to the authoritative ledger. The
 * branch may have lost an old-compacted prefix or have microcompacted results;
 * a same-millisecond neighbor must not steal the match (content and call ids break ties).
 */
function matchBranch(
  branch: readonly AgentMessage[],
  messages: readonly LedgerMessage[]
): Array<LedgerMessage | undefined> {
  const exact = new Map<string, number[]>();
  const loose = new Map<string, number[]>();
  const call = new Map<string, number[]>();
  messages.forEach((entry, index) => {
    const role = entry.role ?? roleOf(entry.message) ?? '';
    const callIds =
      role === 'assistant'
        ? entry.callIds && entry.callIds.length > 0
          ? [...entry.callIds].sort()
          : toolCallIds(entry.message)
        : [];
    const resultId =
      role === 'toolResult' ? (entry.resultId ?? toolResultId(entry.message)) : undefined;
    const keys = keysOf(role, entry.timestamp, callIds, resultId, entry.message);
    pushIndex(exact, keys.exact, index);
    pushIndex(loose, keys.loose, index);
    pushIndex(call, keys.call, index);
  });

  let cursor = 0;
  return branch.map((message) => {
    const role = roleOf(message) ?? '';
    const callIds = role === 'assistant' ? toolCallIds(message) : [];
    const resultId = role === 'toolResult' ? toolResultId(message) : undefined;
    const keys = keysOf(role, messageTimestamp(message), callIds, resultId, message);
    const index =
      firstAtOrAfter(exact.get(keys.exact), cursor) ??
      firstAtOrAfter(loose.get(keys.loose), cursor) ??
      firstAtOrAfter(call.get(keys.call ?? ''), cursor);
    if (index === undefined) return undefined;
    cursor = index + 1;
    return messages[index];
  });
}

function activeBlockFor(
  blocks: readonly CompressionBlock[],
  ref: string | undefined
): CompressionBlock | undefined {
  if (!ref) return undefined;
  const sequence = refSequence(ref);
  if (sequence === undefined) return undefined;
  return blocks.find((block) => {
    const start = refSequence(block.start_ref);
    const end = refSequence(block.end_ref);
    return start !== undefined && end !== undefined && sequence >= start && sequence <= end;
  });
}

function summaryMessage(block: CompressionBlock, timestamp: number): AgentMessage {
  const text = `<history block_id=${block.id} start_ref=${block.start_ref} end_ref=${block.end_ref}>\n${block.topic}\n${block.summary}\n</history>`;
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    timestamp,
  } as AgentMessage;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function offsetLabel(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const absolute = Math.abs(offset);
  return `${sign}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`;
}

function dateParts(timestamp: number): { date: string; day: string; time: string } | undefined {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return undefined;
  return {
    date: `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    day: WEEKDAYS[date.getDay()],
    time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}`,
  };
}

function currentTimeLine(timestamp: number): string {
  const date = new Date(timestamp);
  const parts = dateParts(timestamp);
  if (!parts) return `Current time: ${new Date(timestamp).toISOString()} ${offsetLabel(date)}`;
  return `Current time: ${parts.date} ${parts.day} ${parts.time} ${offsetLabel(date)}`;
}

function userMarker(timestamp: number | undefined): string | undefined {
  if (timestamp === undefined) return undefined;
  const parts = dateParts(timestamp);
  return parts ? `〔${parts.date} ${parts.day} ${parts.time}〕` : undefined;
}

function isRealUser(entry: LedgerMessage, message: AgentMessage): boolean {
  if (roleOf(message) !== 'user') return false;
  if (entry.realUser === false) return false;
  if (entry.realUser === true) return true;
  const origin = entry.origin.toLowerCase();
  return !(
    origin.includes('summary') ||
    origin.includes('runtime') ||
    origin.includes('compact') ||
    origin.includes('system')
  );
}

function prependUserPrefix(message: AgentMessage, prefix: string): AgentMessage {
  const record = asRecord(message);
  if (!record) return message;
  const content = record.content;
  if (typeof content === 'string') {
    return { ...record, content: prefix + content } as unknown as AgentMessage;
  }
  if (!Array.isArray(content)) return message;
  const first = asRecord(content[0]);
  if (first?.type === 'text' && typeof first.text === 'string') {
    const next = [...content];
    next[0] = { ...first, text: prefix + first.text };
    return { ...record, content: next } as unknown as AgentMessage;
  }
  return {
    ...record,
    content: [{ type: 'text', text: prefix }, ...content],
  } as unknown as AgentMessage;
}

function projectCompressCalls(message: AgentMessage, committedCalls: Set<string>): AgentMessage {
  const record = asRecord(message);
  if (record?.role !== 'assistant' || !Array.isArray(record.content)) return message;
  let changed = false;
  const content = record.content.map((part) => {
    const block = asRecord(part);
    if (
      block?.type === 'toolCall' &&
      block.name === 'compress_context' &&
      typeof block.id === 'string' &&
      committedCalls.has(block.id)
    ) {
      changed = true;
      return { ...block, arguments: { input_omitted: true } };
    }
    return part;
  });
  return changed ? ({ ...record, content } as unknown as AgentMessage) : message;
}

function isAnthropicProjection(config: BudgetConfig): boolean {
  return (
    config.api === 'anthropic-messages' ||
    (config.api === undefined && config.provider === 'anthropic')
  );
}

function foreignThinkingIndex(branch: readonly AgentMessage[]): number | null {
  let latest: number | null = null;
  branch.forEach((message, index) => {
    const record = asRecord(message);
    if (record?.role !== 'assistant') return;
    if (typeof record.provider !== 'string' || record.provider.length === 0) return;
    if (record.provider.toLowerCase() !== 'anthropic') latest = index;
  });
  return latest;
}

function compressionCutoffIndex(
  matched: readonly (LedgerMessage | undefined)[],
  cutoff: string | undefined
): number | null {
  if (!cutoff) return null;
  const cutoffSequence = refSequence(cutoff);
  if (cutoffSequence === undefined) return null;
  let boundary: number | null = null;
  for (let index = 0; index < matched.length; index += 1) {
    const entry = matched[index];
    if (!entry) continue;
    const sequence = refSequence(entry.ref);
    if (sequence === undefined) continue;
    if (sequence <= cutoffSequence) boundary = index;
    else {
      if (boundary !== null) boundary = index - 1;
      break;
    }
  }
  return boundary;
}

function stripThinking(message: AgentMessage): AgentMessage {
  const record = asRecord(message);
  if (record?.role !== 'assistant' || !Array.isArray(record.content)) return message;
  let changed = false;
  const content = record.content.filter((part) => {
    const type = asRecord(part)?.type;
    if (type === 'thinking' || type === 'redacted_thinking') {
      changed = true;
      return false;
    }
    return true;
  });
  return changed ? ({ ...record, content } as unknown as AgentMessage) : message;
}

function shouldStripThinking(
  branchIndex: number | undefined,
  foreignIndex: number | null,
  cutoffIndex: number | null,
  adaptiveToolUseIndex: number | null,
  thinkingEnabled: boolean
): boolean {
  if (branchIndex === undefined) return false;
  if (foreignIndex !== null && branchIndex <= foreignIndex) return true;
  if (thinkingEnabled) return false;
  if (adaptiveToolUseIndex !== null && branchIndex === adaptiveToolUseIndex) return false;
  return cutoffIndex !== null && branchIndex <= cutoffIndex;
}

function latestAdaptiveToolUseIndex(
  branch: readonly AgentMessage[],
  adaptive: boolean
): number | null {
  if (!adaptive) return null;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const record = asRecord(branch[index]);
    if (record?.role !== 'assistant') continue;
    if (!Array.isArray(record.content)) return null;
    const hasToolUse = record.content.some((part) => {
      const type = asRecord(part)?.type;
      return type === 'toolCall' || type === 'tool_use';
    });
    if (!hasToolUse) continue;
    if (
      typeof record.provider === 'string' &&
      record.provider.length > 0 &&
      record.provider.toLowerCase() !== 'anthropic'
    )
      return null;
    return index;
  }
  return null;
}

function lastCompactionSummaryIndex(branch: readonly AgentMessage[]): number {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    if (roleOf(branch[index]) === 'compactionSummary') return index;
  }
  return -1;
}

function retainedRefSequenceAfter(
  matched: readonly (LedgerMessage | undefined)[],
  fromIndex: number
): number | undefined {
  if (fromIndex < 0) return undefined;
  for (let index = fromIndex + 1; index < matched.length; index += 1) {
    const entry = matched[index];
    if (!entry) continue;
    const sequence = refSequence(entry.ref);
    if (sequence !== undefined) return sequence;
  }
  return undefined;
}

function runtimeBody(
  snapshot: SessionContextSnapshot,
  options: ProjectContextOptions,
  now: number
): string {
  const lines = [currentTimeLine(now), `Workspace: ${options.cwd}`];
  const working = snapshot.working;
  if (working) {
    const state: Record<string, string> = {};
    if (typeof working.goal === 'string' && working.goal.length > 0) state.goal = working.goal;
    if (typeof working.notes === 'string' && working.notes.length > 0) state.notes = working.notes;
    if (Object.keys(state).length > 0) {
      lines.push(`[Working State]\n${JSON.stringify(state)}`);
    }
    const scope = snapshot.deliveryTodoIds && new Set(snapshot.deliveryTodoIds);
    const todos = (working.todos ?? [])
      .filter((todo) => todo.status === 'open')
      .map((todo) => {
        const entry: Record<string, string | boolean> = { id: todo.id, body: todo.body };
        if (todo.before_delivery && (!scope || scope.has(todo.id))) entry.before_delivery = true;
        return entry;
      });
    if (todos.length > 0) lines.push(`[Session Todos]\n${JSON.stringify(todos)}`);
    // 随正常请求自查，不追加历史或续跑；维护请求只能压缩，不能要求模型执行待办。
    if (!options.restricted && todos.some((todo) => todo.before_delivery)) {
      lines.push(DELIVERY_CHECK);
    }
  }
  const errors = (options.memoryErrors ?? [])
    .filter((error): error is string => typeof error === 'string' && error.trim().length > 0)
    .map((error) => {
      const collapsed = error.replace(/[\r\n]+/g, ' ').trim();
      const separator = collapsed.indexOf(': ');
      if (separator < 0) return collapsed;
      const head = collapsed.slice(0, separator);
      const slash = Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\'));
      return slash < 0 ? collapsed : `${head.slice(slash + 1)}${collapsed.slice(separator)}`;
    });
  if (errors.length > 0) lines.push(`[Memory File Errors] ${errors.join('; ')}`);
  return lines.join('\n');
}

function runtimeBlock(
  body: string,
  slot: 'placeholder' | BudgetReport,
  restricted: boolean
): string {
  let text = `<runtime>\n${body}`;
  const budgetLine = renderBudgetLine(slot === 'placeholder' ? 'placeholder' : slot);
  if (budgetLine !== null) text += `\n${budgetLine}`;
  if (restricted) text += `\n${RESTRICTED_REQUEST_NOTICE}`;
  return `${text}\n</runtime>`;
}

function runtimeMessage(text: string, timestamp: number): AgentMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    timestamp,
  } as AgentMessage;
}

export function projectContextMessages(
  branch: readonly AgentMessage[],
  snapshot: SessionContextSnapshot,
  options: ProjectContextOptions
): ProjectContextResult {
  const now = options.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error('InvalidArguments: now must be a finite timestamp');
  const overhead = options.overhead ?? 0;
  if (!Number.isFinite(overhead) || overhead < 0) {
    throw new Error('InvalidArguments: overhead must be a non-negative finite number');
  }

  const matched = matchBranch(branch, snapshot.messages);
  const activeBlocks = snapshot.blocks ?? [];
  const emittedBlocks = new Set<string>();
  const entries: ProjectedEntry[] = [];
  const compactionSummaryIndex = lastCompactionSummaryIndex(branch);
  const retainedSequence = retainedRefSequenceAfter(matched, compactionSummaryIndex);
  const truncatedBlocks =
    retainedSequence === undefined
      ? []
      : [...activeBlocks]
          .filter((block) => {
            const end = refSequence(block.end_ref);
            return end !== undefined && end < retainedSequence;
          })
          .sort((left, right) => {
            const byStart =
              (refSequence(left.start_ref) ?? 0) - (refSequence(right.start_ref) ?? 0);
            return byStart || (refSequence(left.end_ref) ?? 0) - (refSequence(right.end_ref) ?? 0);
          });

  branch.forEach((message, branchIndex) => {
    const entry = matched[branchIndex];
    const covering = entry ? activeBlockFor(activeBlocks, entry.ref) : undefined;
    if (covering) {
      if (!emittedBlocks.has(covering.id)) {
        emittedBlocks.add(covering.id);
        const startEntry = snapshot.messages.find((item) => item.ref === covering.start_ref);
        entries.push({
          message: summaryMessage(covering, startEntry?.timestamp ?? now),
          ref: covering.id,
          summary: true,
        });
      }
      return;
    }
    entries.push({
      message,
      ref: entry?.ref,
      branchIndex,
    });
    if (branchIndex === compactionSummaryIndex) {
      for (const block of truncatedBlocks) {
        if (emittedBlocks.has(block.id)) continue;
        emittedBlocks.add(block.id);
        const startEntry = snapshot.messages.find((item) => item.ref === block.start_ref);
        entries.push({
          message: summaryMessage(block, startEntry?.timestamp ?? now),
          ref: block.id,
          summary: true,
        });
      }
    }
  });

  const anthropic = isAnthropicProjection(options.config);
  const foreignIndex = anthropic ? foreignThinkingIndex(branch) : null;
  const cutoffIndex = anthropic ? compressionCutoffIndex(matched, snapshot.thinkingCutoff) : null;
  const restricted = options.restricted === true;
  const thinkingMode = asRecord(options.config.thinking)?.mode;
  const thinkingEnabled = options.thinkingEnabled ?? thinkingMode === 'enabled';
  const adaptiveToolUseIndex = anthropic
    ? latestAdaptiveToolUseIndex(branch, thinkingMode === 'adaptive')
    : null;

  const projected: ProjectedEntry[] = entries.map((entry) => {
    if (entry.summary) return entry;
    let message = entry.message;
    const matchedEntry = entry.branchIndex !== undefined ? matched[entry.branchIndex] : undefined;
    if (roleOf(message) === 'assistant') {
      message = projectCompressCalls(message, snapshot.committedCalls);
    }
    if (matchedEntry && isRealUser(matchedEntry, message)) {
      const marker = userMarker(messageTimestamp(message) ?? matchedEntry.timestamp);
      const prefix = `${marker ? `${marker}\n` : ''}[${matchedEntry.ref}]\n`;
      message = prependUserPrefix(message, prefix);
    }
    if (
      anthropic &&
      roleOf(message) === 'assistant' &&
      shouldStripThinking(
        entry.branchIndex,
        foreignIndex,
        cutoffIndex,
        adaptiveToolUseIndex,
        thinkingEnabled
      )
    ) {
      message = stripThinking(message);
    }
    return { ...entry, message };
  });

  const messages = projected.flatMap((entry) => {
    const notices = entry.ref ? options.memory?.notices.get(entry.ref) : undefined;
    return notices
      ? [
          entry.message,
          ...notices.map((text) => runtimeMessage(text, messageTimestamp(entry.message) ?? now)),
        ]
      : [entry.message];
  });
  if (options.memory?.text) messages.unshift(runtimeMessage(options.memory.text, 0));
  if (options.memory?.pending && !restricted)
    messages.push(runtimeMessage(options.memory.pending, now));
  const weights = new Map<PartitionName, number>();
  const add = (name: PartitionName, size: number) =>
    weights.set(name, (weights.get(name) ?? 0) + size);
  const definitionTokens = Math.min(overhead, options.toolTokens ?? 0);
  add('tools', definitionTokens);
  add('policy', overhead - definitionTokens);
  const top: ProjectedTopBlock[] = [];
  // Attribute the rounded *prefix difference*, not the sum of rounded
  // records. Thousands of short records can otherwise eat the runtime slot.
  let attributedBytes = 0;
  const attribute = (key: PartitionName, message: AgentMessage) => {
    const bytes = budgetMessageBytes(message, options.config);
    if (!bytes) return 0;
    const before = Math.ceil(attributedBytes / 3);
    attributedBytes += bytes + 1; // one JSON separator per record before the runtime tail
    add(key, Math.ceil(attributedBytes / 3) - before);
    return Math.ceil(bytes / 3);
  };
  for (const entry of projected) {
    const role = entry.message.role;
    const key =
      entry.summary || role === 'branchSummary' || role === 'compactionSummary'
        ? 'history'
        : role === 'toolResult'
          ? 'results'
          : role === 'custom'
            ? 'runtime'
            : 'conversation';
    const size = attribute(key, entry.message);
    if (entry.ref && size) top.push({ ref: entry.ref, tokens: size });
  }
  top.sort((a, b) => b.tokens - a.tokens || a.ref.localeCompare(b.ref));
  top.splice(5);

  // Only program-inserted memory (not user text imitating tags) is attributed here.
  const inserted =
    messages.length > projected.length ? new Set(projected.map((e) => e.message)) : undefined;
  if (inserted) {
    for (const message of messages) if (!inserted.has(message)) attribute('memory', message);
  }
  // The prefix already includes one separator per record. Only the last
  // message changes between passes; do not serialize the whole raw branch again.
  const body = runtimeBody(snapshot, options, now);
  const placeholder = runtimeMessage(runtimeBlock(body, 'placeholder', restricted), now);
  const slotBytes = budgetMessageBytes(placeholder, options.config);
  const localBound = Math.ceil((attributedBytes + slotBytes + 2) / 3) + overhead;
  const report = evaluateBudget(snapshot.budget, options.config, localBound, restricted);
  const tail = runtimeMessage(runtimeBlock(body, report, restricted), now);
  if (budgetMessageBytes(tail, options.config) > slotBytes) {
    throw new Error('fixed budget slot overflow');
  }
  const finalMessages = [...messages, tail];
  add('runtime', localBound - overhead - Math.ceil(attributedBytes / 3));
  const partitions = [...weights]
    .filter(([, value]) => value > 0)
    .map(([name, tokens]) => ({ name, tokens }));
  return { messages: finalMessages, report, top, partitions };
}
