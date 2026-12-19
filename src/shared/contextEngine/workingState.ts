import type { TodoItem } from '../types/agent';
import { isWorkingTodo } from './types';

/**
 * 会话工作状态：goal / notes / 带稳定 ID 与 before_delivery 的 todos。
 * 纯函数更新：无实质变更不递增 revision；goal+notes 仅在本次增长且超限时拦截。
 */

export const GOAL_NOTES_TOKEN_LIMIT = 2048;
export const GOAL_NOTES_BYTE_LIMIT = 16384;

export type TodoStatus = 'open' | 'done' | 'dropped';

export interface WorkingTodo {
  id: string;
  body: string;
  status: TodoStatus;
  before_delivery: boolean;
}

export interface WorkingState {
  revision: number;
  goal: string;
  notes: string;
  todos: WorkingTodo[];
}

export interface TodoUpdate {
  id?: string | null;
  body?: string | null;
  status?: TodoStatus | null;
  before_delivery?: boolean | null;
}

export interface WorkingStateUpdate {
  goal?: string | null;
  notes?: string | null;
  todos?: TodoUpdate[] | null;
}

export interface TodoOutcome {
  id: string;
  created: boolean;
  status: TodoStatus;
}

export interface UpdateReport {
  revision: number;
  changed: boolean;
  replacedFields: string[];
  todos: TodoOutcome[];
}

export interface WorkingStateUpdateOptions {
  generateId?: () => string;
}

export function emptyWorkingState(): WorkingState {
  return { revision: 0, goal: '', notes: '', todos: [] };
}

function defaultGenerateId(): string {
  return globalThis.crypto.randomUUID();
}

const TODO_STATUSES = new Set<unknown>(['open', 'done', 'dropped']);

function isProvided(value: unknown): boolean {
  return value !== undefined && value !== null;
}

export function validateWorkingState(state: WorkingState): void {
  const seen = new Set<string>();
  for (const todo of state.todos) {
    if (!isWorkingTodo(todo) || seen.has(todo.id)) {
      throw new Error('InvalidArguments: todo requires stable ID and body');
    }
    seen.add(todo.id);
  }
}

function measureGoalNotes(goal: string, notes: string): { tokens: number; bytes: number } {
  const bytes = new TextEncoder().encode(JSON.stringify({ goal, notes })).length;
  return { tokens: Math.ceil(bytes / 3), bytes };
}

function statesEqual(a: WorkingState, b: WorkingState): boolean {
  if (a.goal !== b.goal || a.notes !== b.notes || a.todos.length !== b.todos.length) return false;
  for (let index = 0; index < a.todos.length; index += 1) {
    const left = a.todos[index];
    const right = b.todos[index];
    if (
      left.id !== right.id ||
      left.body !== right.body ||
      left.status !== right.status ||
      left.before_delivery !== right.before_delivery
    ) {
      return false;
    }
  }
  return true;
}

function appendCreatedTodo(
  candidate: WorkingState,
  id: string,
  todo: TodoUpdate,
  outcomes: TodoOutcome[]
): void {
  if (typeof todo.body !== 'string' || todo.body.trim().length === 0) {
    throw new Error('InvalidArguments: todo body is required and must be non-empty when creating');
  }
  const status = todo.status ?? 'open';
  candidate.todos.push({
    id,
    body: todo.body,
    status,
    before_delivery: todo.before_delivery ?? false,
  });
  outcomes.push({ id, created: true, status });
}

/** 应用一次工作状态更新；无实质变更时 `changed: false` 且 revision 不递增。 */
export function applyWorkingStateUpdate(
  current: WorkingState,
  update: WorkingStateUpdate = {},
  options?: WorkingStateUpdateOptions
): { next: WorkingState; report: UpdateReport } {
  const rawUpdate: unknown = update;
  if (rawUpdate === null || typeof rawUpdate !== 'object' || Array.isArray(rawUpdate)) {
    throw new Error('InvalidArguments: working state update must be an object');
  }
  const generateId = options?.generateId ?? defaultGenerateId;
  const candidate: WorkingState = {
    revision: current.revision,
    goal: current.goal,
    notes: current.notes,
    todos: current.todos.map((todo) => ({ ...todo })),
  };
  const replacedFields: string[] = [];
  if (isProvided(update.goal)) {
    if (typeof update.goal !== 'string') {
      throw new Error('InvalidArguments: goal must be a string or null');
    }
    candidate.goal = update.goal;
    replacedFields.push('goal');
  }
  if (isProvided(update.notes)) {
    if (typeof update.notes !== 'string') {
      throw new Error('InvalidArguments: notes must be a string or null');
    }
    candidate.notes = update.notes;
    replacedFields.push('notes');
  }
  const goalNotesChanged = replacedFields.length > 0;
  const rawTodos = update.todos;
  if (isProvided(rawTodos) && !Array.isArray(rawTodos)) {
    throw new Error('InvalidArguments: todos must be an array or null');
  }
  const todoUpdates = rawTodos ?? [];
  const explicitIds = new Set<string>();
  for (const todo of todoUpdates) {
    const rawTodo: unknown = todo;
    if (rawTodo === null || typeof rawTodo !== 'object' || Array.isArray(rawTodo)) {
      throw new Error('InvalidArguments: todo update must be an object');
    }
    if (isProvided(todo.id) && typeof todo.id !== 'string') {
      throw new Error('InvalidArguments: todo id must be a string or null');
    }
    if (isProvided(todo.body) && typeof todo.body !== 'string') {
      throw new Error('InvalidArguments: todo body must be a string or null');
    }
    if (isProvided(todo.status) && !TODO_STATUSES.has(todo.status)) {
      throw new Error('InvalidArguments: unknown todo status');
    }
    if (isProvided(todo.before_delivery) && typeof todo.before_delivery !== 'boolean') {
      throw new Error('InvalidArguments: before_delivery must be a boolean or null');
    }
    if (typeof todo.id === 'string' && todo.id.trim().length > 0) explicitIds.add(todo.id);
  }
  const seenInRequest = new Set<string>();
  const outcomes: TodoOutcome[] = [];
  for (const todo of todoUpdates) {
    const rawId = todo.id;
    if (rawId !== undefined && rawId !== null) {
      if (rawId.trim().length === 0) {
        throw new Error(
          'InvalidArguments: todo id must be non-empty; omit it to create one with an automatic ID'
        );
      }
      if (seenInRequest.has(rawId)) {
        throw new Error(
          `InvalidArguments: duplicate todo id \`${rawId}\` in one update; nothing was applied`
        );
      }
      seenInRequest.add(rawId);
      if (todo.body === '') {
        throw new Error(
          'InvalidArguments: todo body cannot be cleared; omit it to keep the existing body'
        );
      }
      const existing = candidate.todos.find((item) => item.id === rawId);
      if (existing) {
        if (todo.body != null) existing.body = todo.body;
        if (todo.status != null) existing.status = todo.status;
        if (todo.before_delivery != null) existing.before_delivery = todo.before_delivery;
        outcomes.push({ id: rawId, created: false, status: existing.status });
      } else {
        appendCreatedTodo(candidate, rawId, todo, outcomes);
      }
    } else {
      const id = generateId();
      if (id.trim().length === 0) {
        throw new Error(
          'InvalidArguments: todo id must be non-empty; omit it to create one with an automatic ID'
        );
      }
      if (explicitIds.has(id) || candidate.todos.some((item) => item.id === id)) {
        throw new Error(
          `InvalidArguments: duplicate todo id \`${id}\` in one update; nothing was applied`
        );
      }
      appendCreatedTodo(candidate, id, todo, outcomes);
    }
  }
  validateWorkingState(candidate);
  if (goalNotesChanged) {
    const before = measureGoalNotes(current.goal, current.notes);
    const after = measureGoalNotes(candidate.goal, candidate.notes);
    const over = after.tokens > GOAL_NOTES_TOKEN_LIMIT || after.bytes > GOAL_NOTES_BYTE_LIMIT;
    const grew = after.tokens > before.tokens || after.bytes > before.bytes;
    if (over && grew) {
      throw new Error(
        `BudgetExceeded: goal+notes would be ${after.tokens} tokens / ${after.bytes} bytes (limit ${GOAL_NOTES_TOKEN_LIMIT} / ${GOAL_NOTES_BYTE_LIMIT}); shorten or clear notes first`
      );
    }
  }
  const changed = !statesEqual(candidate, current);
  if (changed) {
    if (
      !Number.isSafeInteger(current.revision) ||
      current.revision < 0 ||
      current.revision >= Number.MAX_SAFE_INTEGER
    ) {
      throw new Error('InternalError: working state revision overflow');
    }
    candidate.revision = current.revision + 1;
  }
  return {
    next: candidate,
    report: {
      revision: candidate.revision,
      changed,
      replacedFields,
      todos: outcomes,
    },
  };
}

/** 投影为 CodeKiln 现有 TodoBar 的 TodoItem[]；dropped 项不在待办条展示。 */
export function workingTodosToLegacyTodoItems(todos: readonly WorkingTodo[]): TodoItem[] {
  const items: TodoItem[] = [];
  for (const todo of todos) {
    if (todo.status === 'dropped') continue;
    items.push({
      content: todo.body,
      status: todo.status === 'done' ? 'completed' : 'pending',
    });
  }
  return items;
}
