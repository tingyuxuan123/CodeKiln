import { expect, it } from 'vitest';
import {
  applyWorkingStateUpdate,
  emptyWorkingState,
  messageRef,
  recordBudgetSample,
} from './index';
import * as codec from './types';

const sample = { local: 21, estimatedBeforeSend: 24, actual: 27 };
const todo = { id: 't', body: 'verify', status: 'open', before_delivery: true };
const block = {
  id: 'b00002',
  start_ref: 'm00001',
  end_ref: 'm00005',
  topic: 't',
  summary: 's',
  supersedes: ['b00001'],
};
const binding = { entryId: 'abc', ref: 'm00001' };
const commit = { version: 1, callId: 'c', thinkingCutoff: 'm00007', blocks: [block] };
const state = { version: 1, revision: 0, goal: '', notes: '', todos: [todo] };
const budget = { version: 1, modelConfigIdentity: 'c', samples: [sample] };
const anchors = { version: 1, bindings: [binding] };

it('只允许分叉水位线指向同一条映射的末项', () => {
  const fork = { ...anchors, thinkingCutoff: binding.ref };
  expect(codec.parseContextEntry('enso.context-refs', fork)?.data).toEqual(fork);
  expect(
    codec.parseContextEntry('enso.context-refs', { ...fork, thinkingCutoff: 'm00099' })
  ).toBeNull();
});

it('状态、校准和编号可直接往返 JSONL，不需要有损的补字段操作', () => {
  const working = applyWorkingStateUpdate(emptyWorkingState(), {
    goal: '恢复测试',
    todos: [{ body: '确认投影', before_delivery: true }],
  }).next;
  const calibration = recordBudgetSample(
    { modelConfigIdentity: '', samples: [] },
    { contextWindow: 32000 },
    sample
  );
  const entries: codec.ContextEntry[] = [
    { type: 'enso.working-state', data: { version: 1, ...working } },
    { type: 'enso.budget-calibration', data: { version: 1, ...calibration } },
    {
      type: 'enso.context-refs',
      data: {
        version: 1,
        bindings: [
          { entryId: 'm1', ref: messageRef(1) },
          { entryId: 'm2', ref: messageRef(100000) },
        ],
      },
    },
  ];
  for (const { type, data } of entries) {
    expect(codec.parseContextEntry(type, JSON.parse(JSON.stringify(data)))).toStrictEqual({
      type,
      data,
    });
  }
});

it('拒绝倒序区间、超出提交水位线和替换未来块的记录', () => {
  for (const change of [
    { start_ref: 'm00006' },
    { end_ref: 'm00008' },
    { supersedes: ['b00003'] },
  ]) {
    expect(
      codec.parseContextEntry('enso.context-block', {
        ...commit,
        blocks: [{ ...block, ...change }],
      })
    ).toBeNull();
  }
});

it('只恢复四类版本化条目，拒绝未知字段、版本和缺项', () => {
  for (const [type, data] of Object.entries({
    'enso.context-block': commit,
    'enso.working-state': state,
    'enso.budget-calibration': budget,
    'enso.context-refs': anchors,
    'enso.ref-map': anchors,
  })) {
    expect(codec.parseContextEntry(type, data)).toEqual({
      type: type === 'enso.ref-map' ? 'enso.context-refs' : type,
      data,
    });
    for (const invalid of [
      null,
      [],
      42,
      { version: 1 },
      { ...data, version: 2 },
      { ...data, extra: true },
    ])
      expect(codec.parseContextEntry(type, invalid)).toBeNull();
  }
  expect(codec.parseContextEntry('unknown', state)).toBeNull();
});
it('坏记录、重复编号和不安全数值不会进入分支折叠', () => {
  for (const status of ['done', 'dropped']) {
    expect(
      codec.parseContextEntry('enso.working-state', { ...state, todos: [{ ...todo, status }] })
    ).not.toBeNull();
  }
  for (const change of [
    { revision: -1 },
    { notes: [] },
    { goal: null },
    { todos: 1 },
    { todos: [{ ...todo, id: '' }] },
  ]) {
    expect(codec.parseContextEntry('enso.working-state', { ...state, ...change })).toBeNull();
  }
  for (const change of [{ modelConfigIdentity: 1 }, { samples: null }]) {
    expect(codec.parseContextEntry('enso.budget-calibration', { ...budget, ...change })).toBeNull();
  }
  for (const change of [
    { thinkingCutoff: 'b00001' },
    { callId: ' ' },
    { blocks: {} },
    ...['start_ref', 'topic', 'supersedes'].map((key) => ({ blocks: [{ ...block, [key]: null }] })),
  ]) {
    expect(codec.parseContextEntry('enso.context-block', { ...commit, ...change })).toBeNull();
  }
  for (const change of [
    { invalid: 1 },
    { bindings: 1 },
    { bindings: [{ ...binding, entryId: null }] },
  ]) {
    expect(codec.parseContextEntry('enso.context-refs', { version: 1, ...change })).toBeNull();
  }
  for (const bindings of [
    [],
    [null],
    [binding, binding],
    [binding, { ...binding, entryId: 'other' }],
    [binding, { ...binding, ref: 'm00002' }],
    [{ ...binding, ref: 'm00000' }],
  ])
    expect(codec.parseContextEntry('enso.context-refs', { ...anchors, bindings })).toBeNull();
  for (const blocks of [
    [],
    [null],
    [block, block],
    [{ ...block, summary: '' }],
    [{ ...block, id: 'b00000' }],
    [{ ...block, end_ref: 'm00000' }],
    [{ ...block, supersedes: ['b00002'] }],
    [{ ...block, supersedes: ['b00001', 'b00001'] }],
  ])
    expect(codec.parseContextEntry('enso.context-block', { ...commit, blocks })).toBeNull();
  for (const todos of [
    [null],
    [todo, todo],
    [{ ...todo, body: ' ' }],
    [{ ...todo, before_delivery: 1 }],
    [{ ...todo, status: 'unknown' }],
  ])
    expect(codec.parseContextEntry('enso.working-state', { ...state, todos })).toBeNull();
  for (const samples of [
    [null],
    Array(21).fill(sample),
    [{ ...sample, local: 0 }],
    [{ ...sample, actual: Infinity }],
    [{ ...sample, estimatedBeforeSend: 0.5 }],
  ])
    expect(codec.parseContextEntry('enso.budget-calibration', { ...budget, samples })).toBeNull();
});
