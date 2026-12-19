import type { BudgetState } from './budgetCalibration';
import { type BlockRef, isBlockRef, isMessageRef, type MessageRef } from './refs';
import type { WorkingState, WorkingTodo } from './workingState';

export interface CompressionBlock {
  id: BlockRef;
  start_ref: MessageRef;
  end_ref: MessageRef;
  topic: string;
  summary: string;
  supersedes: BlockRef[];
}
export interface CompressionCommit {
  version: 1;
  callId: string;
  thinkingCutoff: MessageRef;
  blocks: CompressionBlock[];
}
export interface RefBinding {
  entryId: string;
  ref: MessageRef;
}
export type ContextEntry =
  | { type: 'enso.context-block'; data: CompressionCommit }
  | { type: 'enso.working-state'; data: WorkingState & { version: 1 } }
  | { type: 'enso.budget-calibration'; data: BudgetState & { version: 1 } }
  | {
      type: 'enso.context-refs';
      data: { version: 1; bindings: RefBinding[]; thinkingCutoff?: MessageRef };
    };

function shape<K extends string>(value: unknown, keys: K[]): value is Record<K, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}
function text(v: unknown): v is string {
  return typeof v === 'string' && !!v.trim();
}
function count(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}
function unique<T>(values: T[]) {
  return new Set(values).size === values.length;
}
function binding(v: unknown): v is RefBinding {
  return shape(v, ['entryId', 'ref']) && text(v.entryId) && isMessageRef(v.ref);
}
function sequence(ref: BlockRef | MessageRef) {
  return Number(ref.slice(1));
}
export function isCompressionBlock(v: unknown): v is CompressionBlock {
  return (
    shape(v, ['id', 'start_ref', 'end_ref', 'topic', 'summary', 'supersedes']) &&
    isBlockRef(v.id) &&
    isMessageRef(v.start_ref) &&
    isMessageRef(v.end_ref) &&
    sequence(v.start_ref) <= sequence(v.end_ref) &&
    text(v.topic) &&
    text(v.summary) &&
    Array.isArray(v.supersedes) &&
    v.supersedes.every(isBlockRef) &&
    unique(v.supersedes)
  );
}
export function isWorkingTodo(v: unknown): v is WorkingTodo {
  return (
    shape(v, ['id', 'body', 'status', 'before_delivery']) &&
    text(v.id) &&
    text(v.body) &&
    (v.status === 'open' || v.status === 'done' || v.status === 'dropped') &&
    typeof v.before_delivery === 'boolean'
  );
}
function sample(v: unknown): v is BudgetState['samples'][number] {
  return (
    shape(v, ['local', 'estimatedBeforeSend', 'actual']) &&
    Object.values(v).every((n) => count(n) && n > 0)
  );
}

/** One entry per transaction: never salvage a subset of a corrupt batch. */
export function parseContextEntry(type: unknown, data: unknown): ContextEntry | null {
  if (!data || typeof data !== 'object' || !('version' in data) || data.version !== 1) return null;
  switch (type) {
    case 'enso.ref-map':
    case 'enso.context-refs': {
      if (
        !shape(data, ['version', 'bindings']) &&
        !shape(data, ['version', 'bindings', 'thinkingCutoff'])
      )
        return null;
      const { bindings } = data;
      if (
        Array.isArray(bindings) &&
        bindings.length &&
        bindings.every(binding) &&
        unique(bindings.map((v) => v.ref)) &&
        unique(bindings.map((v) => v.entryId))
      ) {
        if ('thinkingCutoff' in data) {
          const { thinkingCutoff } = data;
          if (!isMessageRef(thinkingCutoff) || thinkingCutoff !== bindings.at(-1)?.ref) return null;
          return { type: 'enso.context-refs', data: { version: 1, bindings, thinkingCutoff } };
        }
        return { type: 'enso.context-refs', data: { version: 1, bindings } };
      }
      break;
    }
    case 'enso.context-block': {
      if (!shape(data, ['version', 'callId', 'thinkingCutoff', 'blocks'])) return null;
      const { callId, thinkingCutoff, blocks } = data;
      if (
        text(callId) &&
        isMessageRef(thinkingCutoff) &&
        Array.isArray(blocks) &&
        blocks.length &&
        blocks.every(isCompressionBlock) &&
        blocks.every(
          (b) =>
            sequence(b.end_ref) <= sequence(thinkingCutoff) &&
            b.supersedes.every((id) => sequence(id) < sequence(b.id))
        ) &&
        unique(blocks.map((v) => v.id))
      )
        return { type, data: { version: 1, callId, thinkingCutoff, blocks } };
      break;
    }
    case 'enso.working-state': {
      if (!shape(data, ['version', 'revision', 'goal', 'notes', 'todos'])) return null;
      const { revision, goal, notes, todos } = data;
      if (
        count(revision) &&
        typeof goal === 'string' &&
        typeof notes === 'string' &&
        Array.isArray(todos) &&
        todos.every(isWorkingTodo) &&
        unique(todos.map((v) => v.id))
      )
        return { type, data: { version: 1, revision, goal, notes, todos } };
      break;
    }
    case 'enso.budget-calibration': {
      if (!shape(data, ['version', 'modelConfigIdentity', 'samples'])) return null;
      const { modelConfigIdentity, samples } = data;
      if (
        text(modelConfigIdentity) &&
        Array.isArray(samples) &&
        samples.length <= 20 &&
        samples.every(sample)
      )
        return { type, data: { version: 1, modelConfigIdentity, samples } };
      break;
    }
  }
  return null;
}
