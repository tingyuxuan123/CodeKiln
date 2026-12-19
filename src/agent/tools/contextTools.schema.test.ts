import type { JsonSchema } from '@shared/capabilities/types';
import type { BudgetReport } from '@shared/contextEngine';
import { describe, expect, it, vi } from 'vitest';
import { matchesJsonSchema } from '../../tooling/jsonSchemaMatch';
import { createCompressContextTool } from './compressContext';
import { createContextStatusTool } from './contextStatus';
import { createWorkingStateUpdateTool } from './workingStateUpdate';

const msg = (
  ref: string,
  role: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  ref,
  role,
  entryId: `entry-${ref}`,
  timestamp: 1,
  origin: 'test',
  archived: false,
  message: { role, content: ref },
  ...extra,
});

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    messages: [],
    blocks: [],
    allBlocks: [],
    working: { revision: 0, goal: '', notes: '', todos: [] },
    budget: { modelConfigIdentity: '', samples: [] },
    committedCalls: new Set<string>(),
    revision: 'rev-1',
    ...overrides,
  } as never;
}

const compressMessages = () => [
  msg('m00001', 'user', { realUser: true, group: 'g0' }),
  msg('m00002', 'assistant', { group: 'g1', callIds: ['call-1'] }),
  msg('m00003', 'toolResult', { group: 'g1', resultId: 'call-1' }),
  msg('m00004', 'user', { realUser: true, group: 'g2' }),
  msg('m00005', 'assistant', { group: 'g3' }),
];

const compressTool = () =>
  createCompressContextTool({
    snapshot: () => snapshot({ messages: compressMessages(), currentGroup: 'g3' }),
    commit: vi.fn(),
  });

describe('compress_context schema and normalization', () => {
  it('normalizes nullable/empty optional arrays before validation and is idempotent', () => {
    const tool = compressTool();
    const raw = {
      ranges: [
        {
          start_ref: 'm00002',
          end_ref: 'm00003',
          topic: 'done',
          state: ['verified'],
          decisions: null,
          constraints: '',
          refs: [],
        },
        {
          start_ref: 'm00001',
          end_ref: 'm00001',
          topic: 'older',
          state: ['ok'],
          decisions: [],
          constraints: null,
          refs: null,
        },
      ],
    };
    const prepared = tool.prepareArguments!(raw as never);
    expect(matchesJsonSchema(tool.parameters as unknown as JsonSchema, prepared)).toBe(true);
    expect(prepared).toEqual({
      ranges: [
        { start_ref: 'm00002', end_ref: 'm00003', topic: 'done', state: ['verified'] },
        { start_ref: 'm00001', end_ref: 'm00001', topic: 'older', state: ['ok'] },
      ],
    });
    expect(tool.prepareArguments!(prepared)).toEqual(prepared);
    expect(matchesJsonSchema(tool.parameters as unknown as JsonSchema, prepared)).toBe(true);
  });

  it('explains the copied input_omitted placeholder in prepare and execute', async () => {
    const tool = compressTool();
    expect(() => tool.prepareArguments!({ input_omitted: true } as never)).toThrow(
      /input_omitted.*placeholder/i
    );
    await expect(
      tool.execute(
        'call-1',
        { input_omitted: true } as never,
        undefined,
        undefined,
        undefined as never
      )
    ).rejects.toThrow(/input_omitted.*placeholder/i);
  });

  it('reports every invalid range with suggestions and never commits a failed batch', async () => {
    const commit = vi.fn();
    const tool = createCompressContextTool({
      snapshot: () => snapshot({ messages: compressMessages(), currentGroup: 'g3' }),
      commit,
    });
    const raw = {
      ranges: [
        { start_ref: 'm00002', end_ref: 'm00002', topic: 'partial', state: ['ok'] },
        { start_ref: 'm09999', end_ref: 'm00003', topic: 'bad', state: ['ok'] },
      ],
    };
    await expect(
      tool.execute('call-1', raw as never, undefined, undefined, undefined as never)
    ).rejects.toThrow(
      /ranges\[0\].*splits a tool pair[\s\S]*ranges\[1\].*unknown start message ref/
    );
    await expect(
      tool.execute('call-1', raw as never, undefined, undefined, undefined as never)
    ).rejects.toThrow(/ranges\[0\][\s\S]*suggested start_ref=m00002 end_ref=m00003/);
    expect(commit).not.toHaveBeenCalled();
  });

  it('commits validated plans and returns the committed receipt', async () => {
    const commit = vi.fn((callId: string, plans: unknown[]) => {
      expect(callId).toBe('call-1');
      expect(plans).toHaveLength(1);
      expect(plans[0]).toMatchObject({
        start: 1,
        end: 2,
        supersedes: [],
      });
      return [
        {
          id: 'b00001',
          start_ref: 'm00002',
          end_ref: 'm00003',
          topic: 'done',
          summary: '### Current State\n- ok',
          supersedes: [],
        },
      ];
    });
    const tool = createCompressContextTool({
      snapshot: () => snapshot({ messages: compressMessages(), currentGroup: 'g3' }),
      commit: commit as never,
    });
    const result = await tool.execute(
      'call-1',
      {
        ranges: [{ start_ref: 'm00002', end_ref: 'm00003', topic: 'done', state: ['ok'] }],
      } as never,
      undefined,
      undefined,
      undefined as never
    );
    expect(commit).toHaveBeenCalledTimes(1);
    const receipt = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '');
    expect(receipt).toEqual({
      committed: [
        {
          block_id: 'b00001',
          start_ref: 'm00002',
          end_ref: 'm00003',
          replaced: [],
          archived_user_refs: [],
        },
      ],
    });
    expect(result.details).toEqual(receipt);
  });
});

describe('working_state_update schema and normalization', () => {
  const initial = () => ({
    revision: 4,
    goal: 'ship',
    notes: 'keep notes',
    todos: [{ id: 't1', body: 'old task', status: 'open', before_delivery: true }],
  });

  it('normalizes OpenAI filled empty/null placeholders idempotently without clearing goal/notes', () => {
    const tool = createWorkingStateUpdateTool({
      snapshot: () => snapshot({ working: initial() }),
      save: vi.fn(),
    });
    const raw = {
      goal: '',
      notes: '',
      clear_goal: null,
      clear_notes: '',
      todos: [
        { id: '', body: 'new task', status: '', before_delivery: null },
        { id: 't1', body: '', status: 'done', before_delivery: null },
      ],
    };
    const prepared = tool.prepareArguments!(raw as never);
    expect(matchesJsonSchema(tool.parameters as unknown as JsonSchema, prepared)).toBe(true);
    expect(prepared).toEqual({
      todos: [{ body: 'new task' }, { id: 't1', status: 'done' }],
    });
    expect(tool.prepareArguments!(prepared)).toEqual(prepared);
  });

  it('updates todos with details.todos legacy projection, keeping goal/notes and saving once', async () => {
    let state = initial();
    const save = vi.fn((next: typeof state) => {
      state = next;
    });
    const tool = createWorkingStateUpdateTool({
      snapshot: () => snapshot({ working: state }),
      save: save as never,
    });
    const result = await tool.execute(
      'call-1',
      {
        goal: '',
        notes: '',
        todos: [
          { id: '', body: 'new task', status: '', before_delivery: null },
          { id: 't1', body: '', status: 'done', before_delivery: null },
        ],
      } as never,
      undefined,
      undefined,
      undefined as never
    );
    expect(save).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({
      revision: 5,
      goal: 'ship',
      notes: 'keep notes',
    });
    expect(state.todos[0]).toMatchObject({ id: 't1', body: 'old task', status: 'done' });
    expect(state.todos[1]).toMatchObject({ body: 'new task', status: 'open' });
    expect((result.details as { todos: unknown[] }).todos).toEqual([
      { content: 'old task', status: 'completed' },
      { content: 'new task', status: 'pending' },
    ]);
    expect(result.details).toMatchObject({ revision: 5, changed: true });
  });

  it('supports explicit clearing via clear flags and ignores empty-string fillers', async () => {
    let state = initial();
    const save = vi.fn((next: typeof state) => {
      state = next;
    });
    const tool = createWorkingStateUpdateTool({
      snapshot: () => snapshot({ working: state }),
      save: save as never,
    });
    await tool.execute(
      'call-1',
      { clear_goal: true, clear_notes: true } as never,
      undefined,
      undefined,
      undefined as never
    );
    expect(state.goal).toBe('');
    expect(state.notes).toBe('');
    expect(state.revision).toBe(5);

    await tool.execute(
      'call-2',
      { goal: 'next', notes: '' } as never,
      undefined,
      undefined,
      undefined as never
    );
    expect(state.goal).toBe('next');
    expect(state.notes).toBe('');
    expect(state.revision).toBe(6);
  });

  it('does not save when nothing materially changed and rejects invalid updates before saving', async () => {
    let state = initial();
    const save = vi.fn((next: typeof state) => {
      state = next;
    });
    const tool = createWorkingStateUpdateTool({
      snapshot: () => snapshot({ working: state }),
      save: save as never,
    });
    const noop = await tool.execute(
      'call-1',
      { goal: 'ship', notes: 'keep notes' } as never,
      undefined,
      undefined,
      undefined as never
    );
    expect(save).not.toHaveBeenCalled();
    expect(noop.details).toMatchObject({ revision: 4, changed: false });

    await expect(
      tool.execute(
        'call-2',
        { todos: [{ id: 'missing' }] } as never,
        undefined,
        undefined,
        undefined as never
      )
    ).rejects.toThrow(/body/i);
    expect(save).not.toHaveBeenCalled();
  });

  it('serializes concurrent executions so each sees the previous save', async () => {
    let state = initial();
    const savedRevisions: number[] = [];
    const tool = createWorkingStateUpdateTool({
      snapshot: () => snapshot({ working: state }),
      save: ((next: typeof state) => {
        state = next;
        savedRevisions.push(next.revision);
      }) as never,
    });
    await Promise.all([
      tool.execute('call-1', { goal: 'a' } as never, undefined, undefined, undefined as never),
      tool.execute('call-2', { notes: 'b' } as never, undefined, undefined, undefined as never),
    ]);
    expect(state).toMatchObject({ revision: 6, goal: 'a', notes: 'b' });
    expect(savedRevisions).toEqual([5, 6]);
  });
});

describe('context_status', () => {
  const report: BudgetReport = {
    method: 'utf8_json_bytes_div3_fixed_budget_v2',
    localEstimate: 1000,
    calibrated: true,
    calibrationStatus: 'calibrated',
    calibrationNote: 'previous actual/local ratio',
    estimate: 1200,
    capacity: 10000,
    safetyMargin: 1024,
    toolReserve: 800,
    occupancy: 0.2224,
    zone: 'warning',
    remaining: -3024,
    allowed: true,
  };
  const statusInput = () => ({
    report,
    top: [
      { ref: 'm00001', tokens: 100 },
      { ref: 'b00001', tokens: 900 },
      { ref: 'm00002', tokens: 300 },
      { ref: 'm00003', tokens: 700 },
      { ref: 'm00004', tokens: 500 },
      { ref: 'm00005', tokens: 50 },
      { ref: 'm00006', tokens: 600 },
    ],
    restricted: true,
    cacheReadRatio: 0.75,
  });
  const statusSnapshot = () =>
    snapshot({
      messages: compressMessages(),
      blocks: [
        {
          id: 'b00001',
          start_ref: 'm00002',
          end_ref: 'm00003',
          topic: 'done',
          summary: '### Current State\n- ok',
          supersedes: [],
        },
      ],
      allBlocks: [
        {
          id: 'b00000',
          start_ref: 'm00001',
          end_ref: 'm00001',
          topic: 'older',
          summary: 'old',
          supersedes: [],
        },
        {
          id: 'b00001',
          start_ref: 'm00002',
          end_ref: 'm00003',
          topic: 'done',
          summary: '### Current State\n- ok',
          supersedes: [],
        },
      ],
      currentGroup: 'g3',
    });

  it('accepts an empty object schema idempotently', () => {
    const tool = createContextStatusTool({
      snapshot: () => statusSnapshot(),
      status: () => statusInput(),
    });
    const prepared = tool.prepareArguments!({} as never);
    expect(matchesJsonSchema(tool.parameters as unknown as JsonSchema, prepared)).toBe(true);
    expect(tool.prepareArguments!(prepared)).toEqual(prepared);
  });

  it('reports partitions, calibration, cache ratio, top-5 largest, ranges and compress_end_limit', async () => {
    const tool = createContextStatusTool({
      snapshot: () => statusSnapshot(),
      status: () => statusInput(),
    });
    const result = await tool.execute(
      'call-1',
      {} as never,
      undefined,
      undefined,
      undefined as never
    );
    const parsed = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '');
    expect(result.details).toEqual(parsed);
    expect(parsed.budget).toEqual(report);
    expect(parsed.partitions).toMatchObject({
      local_estimate: 1000,
      estimate: 1200,
      capacity: 10000,
      safety_margin: 1024,
      tool_reserve: 800,
      remaining: -3024,
      occupancy: 0.2224,
      zone: 'warning',
      allowed: true,
      restricted: true,
    });
    expect(parsed.calibration).toEqual({
      status: 'calibrated',
      calibrated: true,
      note: 'previous actual/local ratio',
      method: 'utf8_json_bytes_div3_fixed_budget_v2',
    });
    expect(parsed.calibration_status).toBe('calibrated');
    expect(parsed.cache_read_ratio).toBe(0.75);
    expect(parsed.restricted).toBe(true);
    expect(parsed.largest).toEqual([
      { ref: 'b00001', tokens: 900 },
      { ref: 'm00003', tokens: 700 },
      { ref: 'm00006', tokens: 600 },
      { ref: 'm00004', tokens: 500 },
      { ref: 'm00002', tokens: 300 },
    ]);
    expect(parsed.active_ranges).toEqual([
      {
        block_id: 'b00001',
        active: true,
        start_ref: 'm00002',
        end_ref: 'm00003',
        covered_message_count: 2,
        topic: 'done',
      },
    ]);
    expect(parsed.uncompressed_ranges).toEqual([
      { start_ref: 'm00001', end_ref: 'm00001', message_count: 1 },
      { start_ref: 'm00004', end_ref: 'm00005', message_count: 2 },
    ]);
    expect(parsed.compress_end_limit).toBe('m00005');
    expect(parsed.block_counts).toEqual({ active: 1, inactive: 1 });
    expect(parsed.message_counts).toEqual({ raw: 5, visible: 4 });
  });

  it('reports null boundary and cache ratio when absent', async () => {
    const tool = createContextStatusTool({
      snapshot: () => snapshot({ messages: compressMessages() }),
      status: () => ({ report, top: [], restricted: false }),
    });
    const result = await tool.execute(
      'call-1',
      {} as never,
      undefined,
      undefined,
      undefined as never
    );
    const parsed = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '');
    expect(parsed.compress_end_limit).toBeNull();
    expect(parsed.cache_read_ratio).toBeNull();
    expect(parsed.restricted).toBe(false);
    expect(parsed.active_ranges).toEqual([]);
    expect(parsed.uncompressed_ranges).toEqual([
      { start_ref: 'm00001', end_ref: 'm00005', message_count: 5 },
    ]);
  });
});
