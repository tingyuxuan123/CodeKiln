import { describe, expect, it } from 'vitest';
import { parseContextEntry } from './types';
import {
  applyWorkingStateUpdate,
  emptyWorkingState,
  GOAL_NOTES_BYTE_LIMIT,
  GOAL_NOTES_TOKEN_LIMIT,
  type WorkingState,
  type WorkingStateUpdate,
  workingTodosToLegacyTodoItems,
} from './workingState';

function uuidGenerator() {
  let n = 0;
  return () => {
    n += 1;
    return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  };
}

function update(
  state: WorkingState,
  patch: WorkingStateUpdate,
  generateId: () => string = uuidGenerator()
) {
  return applyWorkingStateUpdate(state, patch, { generateId });
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('emptyWorkingState', () => {
  it('返回 revision 0 的空工作状态且每次是新对象', () => {
    const a = emptyWorkingState();
    const b = emptyWorkingState();
    expect(a).toEqual({ revision: 0, goal: '', notes: '', todos: [] });
    expect(a).not.toBe(b);
    expect(a.todos).not.toBe(b.todos);
  });
});

describe('applyWorkingStateUpdate', () => {
  it('更新 goal/notes/todos 时递增 revision 且不修改入参', () => {
    const initial = emptyWorkingState();
    const { next, report } = update(initial, {
      goal: '完成上下文引擎',
      notes: '保持最小改动',
      todos: [{ body: '写测试' }],
    });
    expect(next.revision).toBe(1);
    expect(next.goal).toBe('完成上下文引擎');
    expect(next.notes).toBe('保持最小改动');
    expect(next.todos).toHaveLength(1);
    expect(next.todos[0]).toMatchObject({
      body: '写测试',
      status: 'open',
      before_delivery: false,
    });
    expect(report).toEqual({
      revision: 1,
      changed: true,
      replacedFields: ['goal', 'notes'],
      todos: [
        {
          id: next.todos[0]?.id,
          created: true,
          status: 'open',
        },
      ],
    });
    expect(initial).toEqual({ revision: 0, goal: '', notes: '', todos: [] });
  });

  it('无实质变更时不递增 revision', () => {
    const state = {
      ...emptyWorkingState(),
      revision: 3,
      goal: 'g',
      notes: 'n',
      todos: [{ id: 't1', body: 'a', status: 'open' as const, before_delivery: false }],
    };
    const noop = update(state, {});
    expect(noop.report).toEqual({
      revision: 3,
      changed: false,
      replacedFields: [],
      todos: [],
    });
    expect(noop.next).not.toBe(state);
    expect(noop.next).toEqual(state);

    const sameFields = update(state, {
      goal: 'g',
      notes: 'n',
      todos: [{ id: 't1', body: 'a', status: 'open', before_delivery: false }],
    });
    expect(sameFields.report.changed).toBe(false);
    expect(sameFields.report.revision).toBe(3);
    expect(sameFields.report.replacedFields).toEqual(['goal', 'notes']);
    expect(sameFields.next.revision).toBe(3);
  });

  it('null 字段保持原值，空字符串清空 goal/notes', () => {
    const state = {
      ...emptyWorkingState(),
      revision: 2,
      goal: 'g',
      notes: 'n',
      todos: [{ id: 't1', body: 'a', status: 'open' as const, before_delivery: false }],
    };
    const unchanged = update(state, { goal: null, notes: null, todos: null });
    expect(unchanged.report.changed).toBe(false);
    expect(unchanged.next).toEqual(state);

    const cleared = update(state, { goal: '', notes: '' });
    expect(cleared.next.goal).toBe('');
    expect(cleared.next.notes).toBe('');
    expect(cleared.next.revision).toBe(3);
    expect(cleared.report.changed).toBe(true);
  });

  it('按指定 ID 更新 todo，保留顺序与其他字段', () => {
    const generateId = uuidGenerator();
    const first = update(
      emptyWorkingState(),
      {
        todos: [{ body: 'one' }, { body: 'two', before_delivery: true }, { body: 'three' }],
      },
      generateId
    );
    const [one, two, three] = first.next.todos;
    const updated = update(
      first.next,
      {
        todos: [{ id: two?.id, body: 'two updated', status: 'done' }],
      },
      generateId
    );
    expect(updated.next.todos.map((todo) => todo.id)).toEqual([one?.id, two?.id, three?.id]);
    expect(updated.next.todos[0]).toEqual(one);
    expect(updated.next.todos[1]).toEqual({
      id: two?.id,
      body: 'two updated',
      status: 'done',
      before_delivery: true,
    });
    expect(updated.next.todos[2]).toEqual(three);
    expect(updated.report.todos).toEqual([{ id: two?.id, created: false, status: 'done' }]);
    expect(updated.next.revision).toBe(first.next.revision + 1);
  });

  it('允许显式 ID 创建新 todo，更新不存在的 ID 必须带非空 body', () => {
    const created = update(emptyWorkingState(), {
      todos: [{ id: 'custom-1', body: 'explicit', status: 'done', before_delivery: true }],
    });
    expect(created.next.todos).toEqual([
      { id: 'custom-1', body: 'explicit', status: 'done', before_delivery: true },
    ]);
    expect(created.report.todos).toEqual([{ id: 'custom-1', created: true, status: 'done' }]);

    expect(() => update(emptyWorkingState(), { todos: [{ id: 'missing' }] })).toThrow();
    expect(() =>
      update(emptyWorkingState(), { todos: [{ id: 'missing', body: '   ' }] })
    ).toThrow();
  });

  it('无 ID 时生成 UUID，并支持注入生成器', () => {
    const withDefault = applyWorkingStateUpdate(emptyWorkingState(), {
      todos: [{ body: 'default uuid' }],
    });
    expect(withDefault.next.todos[0]?.id).toMatch(UUID_PATTERN);

    const generated = update(
      emptyWorkingState(),
      { todos: [{ body: 'a' }, { id: null, body: 'b' }] },
      uuidGenerator()
    );
    expect(generated.next.todos.map((todo) => todo.id)).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ]);
  });

  it('同一批更新中的重复 / 空 ID 整体拒绝且不产生部分应用', () => {
    const state = { ...emptyWorkingState(), revision: 7, goal: 'keep' };
    expect(() =>
      update(state, {
        goal: 'should not apply',
        todos: [
          { id: 'dup', body: 'a' },
          { id: 'dup', body: 'b' },
        ],
      })
    ).toThrow();
    expect(() => update(state, { todos: [{ id: '', body: 'a' }] })).toThrow();
    expect(() => update(state, { todos: [{ id: '   ', body: 'a' }] })).toThrow();
    expect(state).toEqual({ ...emptyWorkingState(), revision: 7, goal: 'keep' });
  });

  it('生成 ID 为空白、与现有 ID 或本次显式 ID 冲突时整体拒绝', () => {
    const state = update(emptyWorkingState(), {
      todos: [{ id: 'existing', body: 'keep me' }],
    }).next;
    for (const badId of ['', '   ']) {
      expect(() =>
        update(emptyWorkingState(), { todos: [{ body: 'auto' }] }, () => badId)
      ).toThrow();
    }
    expect(() => update(state, { todos: [{ body: 'auto' }] }, () => 'existing')).toThrow();
    expect(update(state, { todos: [{ id: 'existing', status: 'done' }] }).next.todos).toEqual([
      { id: 'existing', body: 'keep me', status: 'done', before_delivery: false },
    ]);

    // 自动生成 ID 必须避开本批后续显式 ID，也不能与先前自动生成 ID 重复。
    expect(() =>
      update(
        emptyWorkingState(),
        { todos: [{ body: 'auto' }, { id: 'later', body: 'explicit' }] },
        () => 'later'
      )
    ).toThrow();
    expect(() =>
      update(emptyWorkingState(), { todos: [{ body: 'first' }, { body: 'second' }] }, () => 'same')
    ).toThrow();
  });

  it('更新结果可通过 types.ts 持久化恢复', () => {
    const { next } = update(emptyWorkingState(), {
      goal: '完成',
      notes: '备注',
      todos: [
        { body: '写测试', before_delivery: true },
        { id: 'done-1', body: '已完成', status: 'done' },
      ],
    });
    const parsed = parseContextEntry('enso.working-state', { version: 1, ...next });
    expect(parsed).toEqual({
      type: 'enso.working-state',
      data: { version: 1, ...next },
    });
  });

  it('拒绝非字符串 goal/notes、非数组 todos 与非法 todo 字段类型', () => {
    const state = update(emptyWorkingState(), {
      goal: 'g',
      notes: 'n',
      todos: [{ id: 't1', body: 'original' }],
    }).next;
    const invalidUpdates: unknown[] = [
      null,
      [],
      1,
      { goal: 1 },
      { notes: 1 },
      { todos: 1 },
      { todos: [null] },
      { todos: [1] },
      { todos: [[]] },
      { todos: [{ id: 1, body: 'x' }] },
      { todos: [{ id: 't1', body: 1 }] },
      { todos: [{ id: 't1', status: 'blocked' }] },
      { todos: [{ id: 't1', before_delivery: 'yes' }] },
      { todos: [{ body: 'x', status: 'blocked' }] },
      { todos: [{ body: 'x', before_delivery: 'yes' }] },
    ];
    for (const invalid of invalidUpdates) {
      expect(() =>
        applyWorkingStateUpdate(state, invalid as WorkingStateUpdate, {
          generateId: uuidGenerator(),
        })
      ).toThrow();
    }
    expect(state).toEqual({
      revision: 1,
      goal: 'g',
      notes: 'n',
      todos: [{ id: 't1', body: 'original', status: 'open', before_delivery: false }],
    });
  });

  it('保留合法 null 字段与原值/默认值语义', () => {
    const state = update(emptyWorkingState(), {
      goal: 'g',
      notes: 'n',
      todos: [{ id: 't1', body: 'a', status: 'done', before_delivery: true }],
    }).next;
    const next = update(
      state,
      {
        todos: [
          { id: 't1', body: null, status: null, before_delivery: null },
          { id: null, body: 'auto', status: null, before_delivery: null },
        ],
      },
      () => 'auto-null'
    ).next;
    expect(next.todos).toEqual([
      { id: 't1', body: 'a', status: 'done', before_delivery: true },
      { id: 'auto-null', body: 'auto', status: 'open', before_delivery: false },
    ]);
  });

  it('拒绝候选中的重复 ID 与坏 todo 快照', () => {
    const duplicate: WorkingState = {
      ...emptyWorkingState(),
      todos: [
        { id: 'dup', body: 'a', status: 'open', before_delivery: false },
        { id: 'dup', body: 'b', status: 'open', before_delivery: false },
      ],
    };
    expect(() => update(duplicate, {})).toThrow();
    const badSnapshot: WorkingState = {
      ...emptyWorkingState(),
      todos: [{ id: 'bad', body: 'a', status: 'blocked' as never, before_delivery: false }],
    };
    expect(() => update(badSnapshot, {})).toThrow();
  });

  it('创建要求非空 body，更新不允许清空 body', () => {
    const state = update(emptyWorkingState(), {
      todos: [{ id: 't1', body: 'original' }],
    }).next;
    expect(() => update(state, { todos: [{ body: '' }] })).toThrow();
    expect(() => update(state, { todos: [{ body: '   ' }] })).toThrow();
    expect(() => update(state, { todos: [{ id: 't1', body: '' }] })).toThrow();
    expect(() => update(state, { todos: [{ id: 't1', body: '   ' }] })).toThrow();
    expect(() => update(emptyWorkingState(), { todos: [{}] })).toThrow();
    // null body 在更新时保持原值。
    const untouched = update(state, { todos: [{ id: 't1', body: null, status: 'done' }] });
    expect(untouched.next.todos[0]).toEqual({
      id: 't1',
      body: 'original',
      status: 'done',
      before_delivery: false,
    });
  });

  it('goal+notes 超限且增长时拦截，缩小/清空/仅改 todo 永远放行', () => {
    expect(GOAL_NOTES_TOKEN_LIMIT).toBe(2048);
    expect(GOAL_NOTES_BYTE_LIMIT).toBe(16384);

    const near = update(emptyWorkingState(), { goal: 'a'.repeat(100), notes: 'n'.repeat(100) });
    expect(() => update(near.next, { goal: 'a'.repeat(7000) })).toThrow();
    expect(() => update(near.next, { notes: '你'.repeat(7000) })).toThrow();
    // 超限也可以清空或缩小。
    const oversized: WorkingState = {
      ...emptyWorkingState(),
      revision: 5,
      goal: 'a'.repeat(7000),
      notes: '',
      todos: [],
    };
    const cleared = update(oversized, { goal: '' });
    expect(cleared.next.goal).toBe('');
    expect(cleared.next.revision).toBe(6);
    expect(cleared.report.changed).toBe(true);

    const shrunk = update(oversized, { goal: 'a'.repeat(10) });
    expect(shrunk.next.goal).toHaveLength(10);
    expect(shrunk.report.changed).toBe(true);

    // 触及 goal/notes 但未增长：即使仍超限也不拦截。
    const noGrowth = update(oversized, { goal: 'a'.repeat(7000) });
    expect(noGrowth.report.changed).toBe(false);
    expect(noGrowth.next.revision).toBe(5);

    // 仅改 todo：即使 goal+notes 超限也放行。
    const todoOnly = update(oversized, { todos: [{ body: 'todo while over' }] });
    expect(todoOnly.next.todos).toHaveLength(1);
    expect(todoOnly.next.revision).toBe(6);

    // 缩小后重新增长到超限仍需拦截。
    expect(() => update(shrunk.next, { goal: 'a'.repeat(7000) })).toThrow();
  });

  it('revision 溢出时拒绝更新', () => {
    const maxState: WorkingState = {
      ...emptyWorkingState(),
      revision: Number.MAX_SAFE_INTEGER,
    };
    expect(() => update(maxState, { goal: 'x' })).toThrow();
    for (const revision of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        update({ ...emptyWorkingState(), revision, goal: 'old' }, { goal: 'new' })
      ).toThrow();
    }
  });
});

describe('workingTodosToLegacyTodoItems', () => {
  it('投影为 TodoBar 兼容项：open->pending、done->completed、dropped 不显示', () => {
    const todos = [
      { id: 'a', body: '待办 A', status: 'open' as const, before_delivery: true },
      { id: 'b', body: '完成 B', status: 'done' as const, before_delivery: false },
      { id: 'c', body: '丢弃 C', status: 'dropped' as const, before_delivery: false },
      { id: 'd', body: '待办 D', status: 'open' as const, before_delivery: false },
    ];
    expect(workingTodosToLegacyTodoItems(todos)).toEqual([
      { content: '待办 A', status: 'pending' },
      { content: '完成 B', status: 'completed' },
      { content: '待办 D', status: 'pending' },
    ]);
    expect(workingTodosToLegacyTodoItems([])).toEqual([]);
  });
});
