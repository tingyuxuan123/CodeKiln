import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent';
import {
  type BudgetConfig,
  type BudgetSample,
  type BudgetState,
  blockRef,
  type CompressionBlock,
  type CompressionCommit,
  type ContextEntry,
  emptyWorkingState,
  type MessageRef,
  messageRef,
  parseContextEntry,
  type RangeMessage,
  type RefBinding,
  recordBudgetSample,
  validateAndPlanRanges,
  type WorkingState,
} from '@shared/contextEngine';
import {
  isRequestRecord,
  type RequestManifest,
  type RequestRecord,
} from '@shared/contextEngine/requestManifest';
import { isContinuationTurn } from '@shared/titleContinuation';
import { legacyMemoryReviewEntries } from '../legacyMemoryReviewHistory';

export interface LedgerMessage extends RangeMessage {
  message: AgentMessage;
  entryId: string;
  timestamp: number;
  origin: string;
  userTurnId?: string;
  archived: boolean;
}
export interface SessionContextSnapshot {
  lastSent?: RequestManifest;
  nextPreview?: RequestManifest;
  messages: LedgerMessage[];
  blocks: CompressionBlock[];
  allBlocks: CompressionBlock[];
  working: WorkingState;
  /** 本次请求需要自查的子集，由当前分支回放得出，不改动会话级清单。 */
  deliveryTodoIds?: string[];
  budget: BudgetState;
  committedCalls: Set<string>;
  thinkingCutoff?: MessageRef;
  revision: string;
  currentGroup?: string;
}
type Journal = Pick<
  SessionManager,
  'getBranch' | 'getEntries' | 'getLeafId' | 'getEntryCount' | 'appendCustomEntry'
>;
type Plans = ReturnType<typeof validateAndPlanRanges>['plans'];
const queryTools = new Set([
  'context_outline',
  'search_context',
  'read_context',
  'read_delivery',
  'context_status',
]);
function queryOnly(message: AgentMessage) {
  if (message.role === 'toolResult') return queryTools.has(message.toolName);
  if (message.role !== 'assistant') return false;
  const calls = message.content.filter((c) => c.type === 'toolCall');
  return calls.length > 0 && calls.every((call) => queryTools.has(call.name));
}

// 只决定是否沿用待办提示；消息内容永远不作为权限或执行依据。
function continuesDelivery(message: Extract<AgentMessage, { role: 'user' }>): boolean {
  const content = message.content;
  if (Array.isArray(content) && content.some((part) => part.type !== 'text')) return false;
  const text = (
    typeof content === 'string'
      ? content
      : content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
  ).trim();
  return (
    (text.startsWith('<agent-notification>') && text.endsWith('</agent-notification>')) ||
    (text.startsWith('<background-task-update>') && text.endsWith('</background-task-update>')) ||
    (text.startsWith('<goal-continuation>') &&
      text.endsWith('</goal-continuation>') &&
      text.includes('Continue working toward it.')) ||
    (text.length <= 128 && isContinuationTurn(text))
  );
}
function append(manager: Journal, entry: ContextEntry) {
  if (!parseContextEntry(entry.type, entry.data)) throw new Error('Invalid context transaction');
  manager.appendCustomEntry(entry.type, entry.data);
}
export function appendCompressionCommit(manager: Journal, data: CompressionCommit) {
  append(manager, { type: 'enso.context-block', data });
}
export function appendWorkingState(manager: Journal, state: WorkingState) {
  append(manager, { type: 'enso.working-state', data: { ...state, version: 1 } });
}
export function appendBudgetSample(
  manager: Journal,
  state: BudgetState,
  config: BudgetConfig,
  sample: BudgetSample
) {
  const next = recordBudgetSample(state, config, sample);
  if (next.samples.length)
    append(manager, { type: 'enso.budget-calibration', data: { ...next, version: 1 } });
}

function visible(entry: SessionEntry): entry is Extract<SessionEntry, { type: 'message' }> {
  return (
    entry.type === 'message' && ['user', 'assistant', 'toolResult'].includes(entry.message?.role)
  );
}
function readCustom(entry: SessionEntry) {
  return entry.type === 'custom' ? parseContextEntry(entry.customType, entry.data) : null;
}

/** Entry ids provide identity even if timestamps coincide. Only references, never sibling text,
 * are shared between branches of the same file. A fork copies bindings for its own path. */
function identities(entries: SessionEntry[]) {
  const seen = new Set<string>();
  const refs = new Map<string, MessageRef>();
  const reverse = new Map<MessageRef, string>();
  let high = 0,
    blockHigh = 0;
  for (const entry of entries) {
    if (visible(entry)) seen.add(entry.id);
    const custom = readCustom(entry);
    if (custom?.type === 'enso.context-block') {
      for (const b of custom.data.blocks) blockHigh = Math.max(blockHigh, Number(b.id.slice(1)));
    }
    if (custom?.type !== 'enso.context-refs') continue;
    const { bindings } = custom.data;
    if (
      !bindings.every(
        ({ entryId, ref }) =>
          seen.has(entryId) &&
          (!refs.has(entryId) || refs.get(entryId) === ref) &&
          (!reverse.has(ref) || reverse.get(ref) === entryId)
      )
    )
      continue;
    for (const { entryId, ref } of bindings) {
      refs.set(entryId, ref);
      reverse.set(ref, entryId);
      high = Math.max(high, Number(ref.slice(1)));
    }
  }
  return { refs, high, blockHigh };
}

function describeMessage(
  entry: Extract<SessionEntry, { type: 'message' }>,
  ref: MessageRef,
  turn: string | undefined,
  group: string
): LedgerMessage {
  const { message } = entry;
  const row: LedgerMessage = {
    ref,
    entryId: entry.id,
    message,
    role: message.role,
    group,
    userTurnId: turn,
    realUser: message.role === 'user',
    timestamp: message.timestamp,
    origin: message.role,
    archived: false,
  };
  if (message.role === 'assistant') {
    row.callIds = message.content.flatMap((c) => (c.type === 'toolCall' ? [c.id] : []));
  } else if (message.role === 'toolResult') {
    row.resultId = message.toolCallId;
    const details: unknown = message.details;
    if (
      message.toolName === 'subagent' &&
      details &&
      typeof details === 'object' &&
      'runId' in details &&
      typeof details.runId === 'string'
    )
      row.taskIds = [details.runId];
  }
  return row;
}

function foldCommit(s: SessionContextSnapshot, commit: CompressionCommit) {
  const { blocks, callId, thinkingCutoff } = commit;
  if (
    s.messages.at(-1)?.ref !== thinkingCutoff ||
    s.committedCalls.has(callId) ||
    blocks.some((b) => s.allBlocks.some((old) => old.id === b.id))
  )
    return;
  const { errors, plans } = validateAndPlanRanges(
    s,
    blocks.map((b) => ({ ...b, state: [b.summary] }))
  );
  if (errors.length || plans.some((p, i) => p.supersedes.join() !== blocks[i].supersedes.join()))
    return;
  const retired = new Set(blocks.flatMap((b) => b.supersedes));
  s.blocks = s.blocks.filter((b) => !retired.has(b.id)).concat(blocks);
  s.allBlocks.push(...blocks);
  s.committedCalls.add(callId);
  s.thinkingCutoff = thinkingCutoff;
  for (const { start, end } of plans)
    for (let i = start; i <= end; i++) s.messages[i].archived = true;
}

/** For Main's authorized history reader. No file handle, SDK runtime, or mutable branch. */
export function readContextSnapshot(entries: SessionEntry[]): SessionContextSnapshot {
  return new ContextLedger(
    {
      getEntries: () => entries,
      getBranch: () => entries,
      getEntryCount: () => entries.length,
      getLeafId: () => entries.at(-1)?.id ?? null,
      appendCustomEntry() {
        throw new Error('Read-only history');
      },
    },
    true
  ).snapshot();
}

export class ContextLedger {
  private cache?: SessionContextSnapshot;
  private cacheKey?: string;
  private blockHigh = 0;
  constructor(
    private readonly manager: Journal,
    private readonly readOnly = false
  ) {}
  private key() {
    return `${this.manager.getLeafId()}:${this.manager.getEntryCount()}`;
  }

  snapshot(): SessionContextSnapshot {
    if (this.cache && this.cacheKey === this.key()) return this.cache;
    const { refs, high, blockHigh } = identities(this.manager.getEntries());
    this.blockHigh = blockHigh;
    const missing: RefBinding[] = [];
    const s: SessionContextSnapshot = {
      messages: [],
      blocks: [],
      allBlocks: [],
      working: emptyWorkingState(),
      budget: { modelConfigIdentity: '', samples: [] },
      committedCalls: new Set(),
      revision: 'empty',
    };
    let turn: string | undefined;
    const delivery = new Set<string>();
    const calls = new Map<string, string>();
    const branch = this.manager.getBranch();
    // Do not replay every historical request measurement. Only the latest
    // record on this branch is relevant; edits after it invalidate its preview.
    const lastRecord = branch.findLast(
      (e) => e.type === 'custom' && e.customType === 'enso.context-request'
    );
    if (lastRecord?.type === 'custom' && isRequestRecord(lastRecord.data)) {
      s.lastSent = lastRecord.data.lastSent;
      if (lastRecord === branch.at(-1) && lastRecord.data.nextPreview)
        s.nextPreview = lastRecord.data.nextPreview;
    }
    const anchoredHere = new Set<string>();
    for (const entry of branch) {
      const binding = readCustom(entry);
      if (binding?.type === 'enso.context-refs')
        for (const { entryId, ref } of binding.data.bindings)
          if (refs.get(entryId) === ref) anchoredHere.add(entryId);
    }
    const hidden = legacyMemoryReviewEntries(branch);
    for (const entry of branch) {
      if (hidden.has(entry)) continue;
      if (visible(entry)) {
        const { message, id } = entry;
        if (message.role === 'user') {
          turn = id;
          if (delivery.size && !continuesDelivery(message)) delivery.clear();
        }
        let ref = refs.get(id);
        if (!ref) {
          ref = messageRef(high + missing.length + 1);
          missing.push({ entryId: id, ref });
        }
        const group =
          message.role === 'assistant'
            ? message.responseId || id
            : message.role === 'toolResult'
              ? (calls.get(message.toolCallId) ?? id)
              : id;
        const row = describeMessage(entry, ref, turn, group);
        for (const call of row.callIds ?? []) calls.set(call, group);
        s.messages.push(row);
        s.currentGroup = group;
        // A search necessarily appends its own call/result and usage before the next page.
        // These are excluded from search and must not expire the cursor on their own.
        if (!queryOnly(message)) s.revision = id;
      }
      const item = readCustom(entry);
      if (!item) continue;
      switch (item.type) {
        case 'enso.context-refs':
          if (item.data.thinkingCutoff === s.messages.at(-1)?.ref && item.data.thinkingCutoff)
            s.thinkingCutoff = item.data.thinkingCutoff;
          break;
        case 'enso.context-block':
          foldCommit(s, item.data);
          if (s.committedCalls.has(item.data.callId)) s.revision = entry.id;
          break;
        case 'enso.working-state': {
          const { revision, goal, notes, todos } = item.data;
          if (revision <= s.working.revision) break;
          // 更新笔记或新增别的待办不会把上一次请求的未完成项重新带入。
          const previous = new Map(s.working.todos.map((todo) => [todo.id, todo]));
          for (const todo of todos) {
            const old = previous.get(todo.id);
            if (todo.status !== 'open' || !todo.before_delivery) delivery.delete(todo.id);
            else if (!old?.before_delivery || old.status !== 'open' || old.body !== todo.body)
              delivery.add(todo.id);
          }
          s.working = { revision, goal, notes, todos };
          break;
        }
        case 'enso.budget-calibration': {
          const { modelConfigIdentity, samples } = item.data;
          s.budget = { modelConfigIdentity, samples };
          break;
        }
      }
    }
    s.deliveryTodoIds = s.working.todos
      .filter((todo) => delivery.has(todo.id))
      .map((todo) => todo.id);
    if (s.nextPreview && s.nextPreview.revision !== s.revision) delete s.nextPreview;
    if (!this.readOnly) {
      // A branch taken before an old mapping entry needs its own copy of inherited
      // anchors: branch-only readers must not rely on a sibling's private records.
      const bindings = s.messages
        .filter((m) => !anchoredHere.has(m.entryId))
        .map(({ entryId, ref }) => ({ entryId, ref }));
      if (bindings.length)
        append(this.manager, { type: 'enso.context-refs', data: { version: 1, bindings } });
    }
    this.cacheKey = this.key();
    this.cache = s;
    return s;
  }

  bindFork(fork: Journal) {
    const ids = new Set(
      fork
        .getBranch()
        .filter(visible)
        .map((e) => e.id)
    );
    const bindings = this.snapshot()
      .messages.filter((m) => ids.has(m.entryId))
      .map(({ entryId, ref }) => ({ entryId, ref }));
    if (bindings.length)
      append(fork, {
        type: 'enso.context-refs',
        data: { version: 1, bindings, thinkingCutoff: bindings.at(-1)?.ref },
      });
    fork.appendCustomEntry('enso.memory-prefix', { version: 1, prefix: { state: 'unfrozen' } });
  }

  commit(callId: string, plans: Plans) {
    const s = this.snapshot();
    const cutoff = s.messages.at(-1)?.ref;
    const checked = validateAndPlanRanges(
      s,
      plans.map((p) => p.spec)
    );
    if (
      !cutoff ||
      s.committedCalls.has(callId) ||
      checked.errors.length ||
      checked.plans.some(
        (p, i) =>
          p.start !== plans[i].start ||
          p.end !== plans[i].end ||
          p.supersedes.join() !== plans[i].supersedes.join()
      )
    )
      throw new Error('Invalid or stale compression transaction');
    const blocks = checked.plans.map(({ start, end, summary, spec, supersedes }, i) => ({
      id: blockRef(this.blockHigh + i + 1),
      start_ref: s.messages[start].ref,
      end_ref: s.messages[end].ref,
      topic: spec.topic,
      summary,
      supersedes,
    }));
    appendCompressionCommit(this.manager, { version: 1, blocks, callId, thinkingCutoff: cutoff });
    return blocks;
  }
  save(state: WorkingState) {
    if (state.revision !== this.snapshot().working.revision + 1)
      throw new Error('Stale working state');
    appendWorkingState(this.manager, state);
  }
  record(config: BudgetConfig, sample: BudgetSample) {
    appendBudgetSample(this.manager, this.snapshot().budget, config, sample);
  }
  recordRequest(record: RequestRecord) {
    if (!isRequestRecord(record)) throw new Error('Invalid request measurement');
    this.manager.appendCustomEntry('enso.context-request', record);
  }
}
