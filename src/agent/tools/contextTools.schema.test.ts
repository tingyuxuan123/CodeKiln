import { type JsonObject, validateToolArguments } from '@earendil-works/pi-ai';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { JsonSchema } from '@shared/capabilities/types';
import { type BudgetReport, estimateLocalTokens } from '@shared/contextEngine';
import { describe, expect, it, vi } from 'vitest';
import { matchesJsonSchema } from '../../tooling/jsonSchemaMatch';
import { ContextLedger } from '../contextEngine/ledger';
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

  const manifest = (revision: string, label: string) => ({
    revision,
    budget: { ...report, secret: 'hidden-budget' },
    restricted: false,
    partitions: [{ name: 'history' as const, tokens: 1000, secret: 'hidden-partition' }],
    largest: [{ ref: `${label}-ref`, tokens: 900, secret: 'hidden-largest' }],
    secret: 'hidden-manifest',
  });
  const manifests = () => ({
    ...statusInput(),
    lastSent: { ...manifest('older', 'sent'), actualInput: 1500, cachedRead: 300, cacheWrite: 0 },
    nextPreview: manifest('rev-1', 'preview'),
  });
  const call = async (tool: ReturnType<typeof createContextStatusTool>, raw: unknown) => {
    const prepared = tool.prepareArguments!(raw);
    const args = validateToolArguments(tool, {
      type: 'toolCall',
      id: 'status',
      name: tool.name,
      arguments: prepared as JsonObject,
    });
    const result = await tool.execute('status', args, undefined, undefined, undefined as never);
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    const page = JSON.parse(text);
    expect(result.details).toEqual(page);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16 * 1024);
    expect(estimateLocalTokens(page)).toBeLessThanOrEqual(4000);
    return page;
  };

  it('在 pi schema 前归一化字符串化参数、占位值，保留明确的空 include', async () => {
    const tool = createContextStatusTool({ snapshot: statusSnapshot, status: manifests });
    const raw = { target: ' last_sent ', include: '[" partitions "]', cursor: '  ' };
    const prepared = tool.prepareArguments!(JSON.stringify(raw));
    expect(prepared).toEqual({ target: 'last_sent', include: ['partitions'] });
    expect(tool.prepareArguments!(prepared)).toEqual(prepared);
    expect(tool.prepareArguments!({ target: '', include: null, cursor: null })).toEqual({});
    const page = await call(tool, raw);
    expect(page.last_sent).toMatchObject({
      revision: 'older',
      actual_input: 1500,
      cached_read: 300,
      cache_write: 0,
      partitions: [{ name: 'history', tokens: 1000 }],
    });
    expect(page.actual_minus_estimate).toBe(300);
    expect(page.cache_read_ratio).toBe(0.2);
    expect(page).not.toHaveProperty('next_preview');
    expect(JSON.stringify(page)).not.toMatch(/preview-|hidden-|sent-ref/);
    const empty = await call(tool, { include: [] });
    expect(empty).toMatchObject({
      compress_must_end_before: 'm00005',
      latest_real_user_ref: 'm00004',
      next_preview_status: 'ready',
      items: [],
      next_cursor: null,
    });
    expect(JSON.stringify(empty)).not.toMatch(/partitions|largest|active_ranges|hidden-/);
  });

  it('只返回所选预测的最大项，不拿旧报告或过期预览冒充下一次请求', async () => {
    const tool = createContextStatusTool({ snapshot: statusSnapshot, status: manifests });
    const args = { target: 'next_preview', include: ['largest'] };
    const page = await call(tool, args);
    expect(page).toMatchObject({
      next_preview: { revision: 'rev-1', budget: report },
      largest_total: 1,
      items: [{ section: 'largest', value: { ref: 'preview-ref', tokens: 900 } }],
    });
    expect(JSON.stringify(page)).not.toMatch(/last_sent|sent-ref|hidden-|partitions/);
    for (const status of [
      statusInput,
      () => ({ ...manifests(), nextPreview: manifest('old', 'stale') }),
    ]) {
      const unavailable = await call(
        createContextStatusTool({ snapshot: statusSnapshot, status }),
        args
      );
      expect(unavailable).toMatchObject({ next_preview_status: 'unavailable', items: [] });
      expect(JSON.stringify(unavailable)).not.toMatch(/stale-|b00001|sent-ref/);
    }
  });

  it('查询可查看会话全部待办，但不催办其他请求遗留的事项', async () => {
    const tool = createContextStatusTool({
      snapshot: () =>
        snapshot({
          deliveryTodoIds: [],
          working: {
            revision: 2,
            goal: '',
            notes: '',
            todos: [{ id: 'old', body: 'still accessible', status: 'open', before_delivery: true }],
          },
        }),
      status: statusInput,
    });
    const page = await call(tool, { include: ['tasks'] });
    expect(page.before_delivery_intents_total).toBe(1);
    expect(JSON.stringify(page.warnings)).not.toMatch(/before-delivery/);
  });

  it('保护最新真实用户，按存储顺序只提醒尚未完成的交付前待办', async () => {
    const tool = createContextStatusTool({
      snapshot: () =>
        snapshot({
          messages: [
            ...compressMessages(),
            msg('m00006', 'user', { realUser: false, group: 'g3' }),
          ],
          currentGroup: 'g3',
          working: {
            revision: 2,
            goal: '',
            notes: '',
            todos: ['open', 'done', 'dropped', 'open', 'open'].map((status, i) => ({
              id: `t${i}`,
              body: `body-${i}`,
              status,
              before_delivery: i !== 3,
            })),
          },
        }),
      status: statusInput,
    });
    const page = await call(tool, { include: ['protected', 'tasks'] });
    expect(page).toMatchObject({
      compress_must_end_before: 'm00005',
      protected_records_total: 1,
      before_delivery_intents_total: 2,
      intent_reminders_total: 0,
      items: [
        { section: 'before_delivery_intents', value: { ref: 'todo/t0', body: 'body-0' } },
        { section: 'before_delivery_intents', value: { ref: 'todo/t4', body: 'body-4' } },
        {
          section: 'protected_records',
          value: { ref: 'm00004', protection_reasons: ['latest_real_user'] },
        },
      ],
    });
    expect(JSON.stringify(page)).not.toMatch(/body-[123]|active_ranges|partitions|largest/);
    const ranges = await call(tool, { include: ['ranges'] });
    expect(ranges.uncompressed_ranges_total).toBe(1);
    expect(JSON.stringify(ranges)).not.toMatch(/body-|protected_records|before_delivery_intents/);
  });

  it('拒绝额外字段、错误类型和伪造游标，不把参数带入结果', async () => {
    const tool = createContextStatusTool({ snapshot: statusSnapshot, status: manifests });
    for (const raw of [
      null,
      [],
      { target: 'all' },
      { include: ['tasks', null] },
      { include: ['other'] },
      { include: {} },
      { cursor: 1 },
      { cursor: 'x'.repeat(5000) },
      { cursor: ' '.repeat(5000) },
      { include: new Array(1) },
      { extra: true },
      {
        cursor: Buffer.from(JSON.stringify({ offset: -1, query: 'forged' })).toString('base64url'),
      },
    ]) {
      await expect(
        tool.execute('bad', raw as never, undefined, undefined, undefined as never)
      ).rejects.toThrow(/InvalidArguments|CursorExpired/);
    }
  });

  it('连续真实查询写入 call/result、校准和新预测后仍能读完同一快照，内容或查询变化则失效', async () => {
    const manager = SessionManager.inMemory();
    const ledger = new ContextLedger(manager);
    manager.appendMessage({ role: 'user', timestamp: 1, content: 'first' });
    const todos = Array.from({ length: 100 }, (_, i) => ({
      id: `t${i}`,
      body: `任务 ${i} ${'树'.repeat(85)}`,
      status: 'open' as const,
      before_delivery: true,
    }));
    ledger.save({ revision: 1, goal: '', notes: '', todos });
    const ask = (id: string) =>
      manager.appendMessage({
        role: 'assistant',
        timestamp: 2,
        provider: 'test',
        model: 'test',
        api: 'openai-completions',
        stopReason: 'toolUse',
        content: [{ type: 'toolCall', name: 'context_status', arguments: {}, id }],
        usage: {
          input: 4,
          output: 1,
          totalTokens: 5,
          cacheRead: 0,
          cacheWrite: 0,
          cost: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 },
        },
      });
    ask('q0');
    const tool = createContextStatusTool({
      snapshot: () => ledger.snapshot(),
      status: () => {
        const { revision, messages } = ledger.snapshot();
        return { ...manifests(), nextPreview: manifest(revision, `view-${messages.length}`) };
      },
    });
    const query = { target: 'both', include: ['tasks', 'ranges', 'largest'] };
    const first = await call(tool, query);
    expect(first.next_cursor).toEqual(expect.any(String));
    expect(first.before_delivery_intents_total).toBe(todos.length);
    expect(first.pending_tool_results).toBe(1);
    for (const change of [
      { include: ['tasks'] },
      { target: 'next_preview' },
      { cursor: `${first.next_cursor}x` },
    ]) {
      await expect(call(tool, { ...query, cursor: first.next_cursor, ...change })).rejects.toThrow(
        /CursorExpired|InvalidArguments/
      );
    }
    let page = first;
    const refs: string[] = [];
    const largest: string[] = [];
    let i = 0;
    for (;;) {
      expect(page.snapshot_revision).toBe(first.snapshot_revision);
      expect(page.compress_must_end_before).toBe('m00002');
      expect(page.before_delivery_intents_total).toBe(todos.length);
      expect(page.warnings).toEqual(first.warnings);
      expect(page.items.length).toBeGreaterThan(0);
      for (const item of page.items) {
        if (item.section === 'before_delivery_intents') refs.push(item.value.ref);
        if (item.section === 'largest') largest.push(`${item.target}:${item.value.ref}`);
      }
      if (!page.next_cursor) break;
      expect(i).toBeLessThan(10);
      manager.appendMessage({
        role: 'toolResult',
        timestamp: 3,
        toolName: 'context_status',
        toolCallId: `q${i}`,
        content: [{ type: 'text', text: JSON.stringify(page) }],
        isError: false,
      });
      ledger.record({ contextWindow: 99999 }, { local: 24, estimatedBeforeSend: 24, actual: 25 });
      ask(`q${++i}`);
      page = await call(tool, { ...query, cursor: page.next_cursor });
    }
    expect(refs).toEqual(todos.map(({ id }) => `todo/${id}`));
    expect(largest).toEqual(['last_sent:sent-ref', 'next_preview:view-2-ref']);
    const fresh = await call(tool, query);
    ledger.save({ revision: 2, goal: 'changed', notes: '', todos });
    await expect(call(tool, { ...query, cursor: fresh.next_cursor })).rejects.toThrow(
      /CursorExpired/
    );
    const afterSave = await call(tool, query);
    manager.appendMessage({ role: 'user', timestamp: 4, content: 'new user' });
    await expect(call(tool, { ...query, cursor: afterSave.next_cursor })).rejects.toThrow(
      /CursorExpired/
    );
  });

  it('大报告只在 items 中分页，不在旧字段、嵌套 manifest 或 details 重复列表', async () => {
    const blocks = Array.from({ length: 120 }, (_, i) => ({
      id: `b${i}`,
      start_ref: `m${i}`,
      end_ref: `m${i}`,
      topic: `range ${i}`,
      summary: 'secret',
    }));
    let currentGroup = 'g119';
    const options = {
      snapshot: () =>
        snapshot({
          blocks,
          allBlocks: blocks,
          currentGroup,
          messages: blocks.map((b, i) => msg(b.start_ref, 'assistant', { group: `g${i}` })),
        }),
      status: manifests,
    };
    const tool = createContextStatusTool(options);
    const first = await call(tool, {});
    expect(first.next_cursor).toEqual(expect.any(String));
    expect(first.active_ranges_total).toBe(blocks.length);
    expect(first).not.toHaveProperty('active_ranges');
    expect(first).not.toHaveProperty('uncompressed_ranges');
    expect(first).not.toHaveProperty('largest');
    expect(first.next_preview.partitions).toEqual([{ name: 'history', tokens: 1000 }]);
    expect(first.next_preview).not.toHaveProperty('largest');
    expect(JSON.stringify(first)).not.toContain('secret');
    const second = await call(tool, { cursor: first.next_cursor });
    expect(second.active_ranges_total).toBe(first.active_ranges_total);
    expect(second.items[0]).not.toEqual(first.items[0]);
    await expect(
      call(createContextStatusTool(options), { cursor: first.next_cursor })
    ).rejects.toThrow(/CursorExpired/);
    currentGroup = 'g118';
    await expect(call(tool, { cursor: first.next_cursor })).rejects.toThrow(/CursorExpired/);
  });

  it('单条必需记录本身超限时明确失败而不是空页死循环或静默截断', async () => {
    const tool = createContextStatusTool({
      snapshot: () =>
        snapshot({
          working: {
            revision: 1,
            goal: '',
            notes: '',
            todos: [{ id: 'huge', status: 'open', before_delivery: true, body: '树'.repeat(6000) }],
          },
        }),
      status: statusInput,
    });
    await expect(call(tool, { include: ['tasks'] })).rejects.toThrow(/BudgetExceeded/);
    expect((await call(tool, { include: [] })).items).toEqual([]);
  });
});
