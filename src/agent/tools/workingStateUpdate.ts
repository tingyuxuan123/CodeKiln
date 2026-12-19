import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  applyWorkingStateUpdate,
  type WorkingState,
  type WorkingStateUpdate,
  workingTodosToLegacyTodoItems,
} from '@shared/contextEngine';
import { Type } from 'typebox';
import type { SessionContextSnapshot } from '../contextEngine/ledger';

const TODO_PARAMETERS = Type.Object(
  {
    id: Type.Optional(
      Type.String({
        description:
          'Existing ID updates that todo; a new ID creates one; omit for an automatic ID',
      })
    ),
    body: Type.Optional(
      Type.String({ description: 'Task text; required and non-empty when creating' })
    ),
    status: Type.Optional(
      Type.String({
        enum: ['open', 'done', 'dropped'],
        description: 'New todos default to open',
      })
    ),
    before_delivery: Type.Optional(
      Type.Boolean({
        description: 'True relists the todo before the final answer while open; default false',
      })
    ),
  },
  { additionalProperties: false }
);

const WORKING_STATE_PARAMETERS = Type.Object(
  {
    goal: Type.Optional(
      Type.String({
        description:
          'Current goal in your own words. Omit (or leave empty) to keep the existing goal; set clear_goal=true to clear it explicitly.',
      })
    ),
    notes: Type.Optional(
      Type.String({
        description:
          'Free-form notes: judgements, claims to verify, open questions. Omit (or leave empty) to keep existing notes; set clear_notes=true to clear them explicitly.',
      })
    ),
    clear_goal: Type.Optional(
      Type.Boolean({ description: 'Explicitly clear goal when true; omit or false keeps it' })
    ),
    clear_notes: Type.Optional(
      Type.Boolean({ description: 'Explicitly clear notes when true; omit or false keeps them' })
    ),
    todos: Type.Optional(
      Type.Array(TODO_PARAMETERS, {
        description: 'Ordered todo upserts; todos not listed stay unchanged',
      })
    ),
  },
  { additionalProperties: false }
);

const TODO_FIELDS = ['id', 'body', 'status'] as const;
const ALLOWED_FIELDS = new Set<string>(['goal', 'notes', 'clear_goal', 'clear_notes', 'todos']);

function normalizeTodo(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const next: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const field of TODO_FIELDS) {
    if (!Object.hasOwn(next, field)) continue;
    const value = next[field];
    if (value === undefined || value === null || value === '') delete next[field];
  }
  if (Object.hasOwn(next, 'before_delivery')) {
    const value = next.before_delivery;
    if (value === undefined || value === null) delete next.before_delivery;
  }
  return next;
}

function normalizeWorkingStateArguments(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const next: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const field of ['goal', 'notes'] as const) {
    if (!Object.hasOwn(next, field)) continue;
    const value = next[field];
    if (value === undefined || value === null || value === '') delete next[field];
  }
  for (const field of ['clear_goal', 'clear_notes'] as const) {
    if (!Object.hasOwn(next, field)) continue;
    const value = next[field];
    if (value === undefined || value === null || value === '') delete next[field];
  }
  if (Object.hasOwn(next, 'todos')) {
    const todos = next.todos;
    if (todos === undefined || todos === null) delete next.todos;
    else if (Array.isArray(todos)) {
      if (todos.length === 0) delete next.todos;
      else next.todos = todos.map(normalizeTodo);
    }
  }
  return next;
}

function createMutex() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(task: () => T | Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
}

export function createWorkingStateUpdateTool(options: {
  snapshot: () => SessionContextSnapshot;
  save: (state: WorkingState) => void;
}): ToolDefinition {
  const serialize = createMutex();
  return {
    name: 'working_state_update',
    label: 'Working state update',
    description:
      'Update session working memory: goal, optional free-form notes and ordered todo upserts. Omitted, null or empty-string placeholder fields keep the current goal/notes; to clear goal or notes explicitly set clear_goal=true or clear_notes=true. Todos not listed stay unchanged; todo id/body/status placeholders keep existing values. Returns revision, whether anything changed, which fields were replaced, and each todo outcome plus the TodoBar-compatible list.',
    promptSnippet:
      'working_state_update: keep goal, notes and todo list current; use clear_goal/clear_notes to clear explicitly',
    parameters: WORKING_STATE_PARAMETERS,
    executionMode: 'sequential',
    prepareArguments:
      normalizeWorkingStateArguments as unknown as ToolDefinition['prepareArguments'],
    async execute(_toolCallId, rawParams) {
      return serialize(() => {
        const params = normalizeWorkingStateArguments(rawParams);
        if (!params || typeof params !== 'object' || Array.isArray(params)) {
          throw new Error('InvalidArguments: working state update must be an object');
        }
        const record = params as Record<string, unknown>;
        for (const key of Object.keys(record)) {
          if (!ALLOWED_FIELDS.has(key)) {
            throw new Error(`InvalidArguments: unknown working state field \`${key}\``);
          }
        }
        const clearGoal = record.clear_goal;
        const clearNotes = record.clear_notes;
        if (clearGoal !== undefined && typeof clearGoal !== 'boolean') {
          throw new Error('InvalidArguments: clear_goal must be a boolean');
        }
        if (clearNotes !== undefined && typeof clearNotes !== 'boolean') {
          throw new Error('InvalidArguments: clear_notes must be a boolean');
        }
        if (clearGoal === true && Object.hasOwn(record, 'goal')) {
          throw new Error('InvalidArguments: clear_goal cannot be combined with a goal value');
        }
        if (clearNotes === true && Object.hasOwn(record, 'notes')) {
          throw new Error('InvalidArguments: clear_notes cannot be combined with a notes value');
        }
        const patch: Record<string, unknown> = {};
        if (Object.hasOwn(record, 'goal')) patch.goal = record.goal;
        if (Object.hasOwn(record, 'notes')) patch.notes = record.notes;
        if (clearGoal === true) patch.goal = '';
        if (clearNotes === true) patch.notes = '';
        if (Object.hasOwn(record, 'todos')) patch.todos = record.todos;
        const current = options.snapshot();
        const { next, report } = applyWorkingStateUpdate(
          current.working,
          patch as WorkingStateUpdate
        );
        if (report.changed) options.save(next);
        const details = {
          revision: report.revision,
          changed: report.changed,
          replacedFields: report.replacedFields,
          todoOutcomes: report.todos,
          todos: workingTodosToLegacyTodoItems(next.todos),
        };
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                revision: report.revision,
                changed: report.changed,
                replacedFields: report.replacedFields,
                todos: report.todos,
              }),
            },
          ],
          details,
        };
      });
    },
  };
}
