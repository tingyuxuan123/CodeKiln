import type { JsonSchema } from '@shared/capabilities/types';
import { type BudgetConfig, estimateLocalTokens } from '@shared/contextEngine';
import { Value } from 'typebox/value';
import { describe, expect, it, vi } from 'vitest';
import { matchesJsonSchema } from '../../tooling/jsonSchemaMatch';
import type { SessionContextSnapshot } from '../contextEngine/ledger';
import { createContextQueryTools, type RemoteQueryBridge } from './contextQuery';

const message = (
  ref: string,
  role: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  ref,
  role,
  entryId: `entry-${ref}`,
  timestamp: 1,
  origin: role,
  archived: false,
  message: { role, content: ref },
  ...extra,
});

function fixture(overrides: Record<string, unknown> = {}) {
  const longBody = `delivery ${'y'.repeat(4000)}`;
  const messages = [
    message('m00001', 'user', {
      entryId: 'e1',
      realUser: true,
      userTurnId: 'turn-1',
      group: 'turn-1',
      timestamp: 100,
      origin: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'hello alpha' }] },
    }),
    message('m00002', 'assistant', {
      entryId: 'e2',
      userTurnId: 'turn-1',
      group: 'resp-1',
      timestamp: 200,
      origin: 'assistant',
      callIds: ['call-1'],
      archived: true,
      message: {
        role: 'assistant',
        provider: 'secret-provider',
        api: 'anthropic',
        responseId: 'resp-1',
        usage: { input: 1 },
        content: [
          { type: 'text', text: 'alpha before tool' },
          { type: 'thinking', thinking: 'thought', signature: 'sig-secret' },
          {
            type: 'toolCall',
            id: 'call-1',
            name: 'read',
            arguments: { path: 'a.ts', apiKey: 'sk-secret' },
          },
        ],
      },
    }),
    message('m00003', 'toolResult', {
      entryId: 'e3',
      userTurnId: 'turn-1',
      group: 'resp-1',
      timestamp: 300,
      resultId: 'call-1',
      archived: true,
      message: {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'read',
        content: [{ type: 'text', text: 'beta file contents' }],
        details: { token: 'detail-secret' },
        isError: false,
        timestamp: 300,
      },
    }),
    message('m00004', 'user', {
      entryId: 'e4',
      realUser: true,
      userTurnId: 'turn-2',
      group: 'turn-2',
      timestamp: 400,
      message: {
        role: 'user',
        content: 'second gamma request\nline two\nline three\nline four',
      },
    }),
    message('m00005', 'toolResult', {
      entryId: 'e5',
      userTurnId: 'turn-2',
      group: 'resp-2',
      timestamp: 500,
      resultId: 'sa-1',
      taskIds: ['task-1'],
      message: {
        role: 'toolResult',
        toolCallId: 'sa-1',
        toolName: 'subagent',
        content: [{ type: 'text', text: 'delivery body' }],
        details: { runId: 'task-1', summary: 'saved summary', token: 'detail-secret' },
        isError: false,
        timestamp: 500,
      },
    }),
    message('m00006', 'toolResult', {
      entryId: 'e6',
      userTurnId: 'turn-2',
      group: 'resp-2',
      timestamp: 600,
      resultId: 'sa-2',
      taskIds: ['task-2'],
      message: {
        role: 'toolResult',
        toolCallId: 'sa-2',
        toolName: 'subagent',
        content: [{ type: 'text', text: longBody }],
        details: { runId: 'task-2' },
        isError: false,
        timestamp: 600,
      },
    }),
  ];
  const active = {
    id: 'b00001',
    start_ref: 'm00002',
    end_ref: 'm00003',
    topic: 'early work',
    summary: 'summary alpha for early work',
    supersedes: [],
  };
  return {
    messages,
    blocks: [active],
    allBlocks: [active],
    working: { revision: 0, goal: '', notes: '', todos: [] },
    budget: { modelConfigIdentity: '', samples: [] },
    committedCalls: new Set<string>(),
    revision: 'rev-1',
    currentGroup: 'resp-2',
    ...overrides,
  } as unknown as SessionContextSnapshot;
}

const config = (): BudgetConfig => ({ contextWindow: 60000, maxOutputTokens: 0 });

function setup(
  overrides: {
    snapshot?: SessionContextSnapshot;
    config?: BudgetConfig;
    baseLocalTokens?: number;
    remote?: RemoteQueryBridge;
  } = {}
) {
  const state = {
    snapshot: overrides.snapshot ?? fixture(),
    config: overrides.config ?? config(),
    baseLocalTokens: overrides.baseLocalTokens ?? 0,
    remote: overrides.remote,
  };
  const tools = createContextQueryTools({
    snapshot: () => state.snapshot,
    config: () => state.config,
    baseLocalTokens: () => state.baseLocalTokens,
    ...(state.remote ? { remote: state.remote } : {}),
  });
  return {
    state,
    tools,
    tool: (name: string) => {
      const found = tools.find((tool) => tool.name === name);
      if (!found) throw new Error(`missing tool ${name}`);
      return found;
    },
  };
}

const call = async (tool: ReturnType<typeof setup>['tools'][number], args: unknown) => {
  const result = await tool.execute(
    'call-1',
    args as never,
    undefined,
    undefined,
    undefined as never
  );
  const text = result.content.find((part) => part.type === 'text')?.text ?? '';
  return { details: result.details, parsed: JSON.parse(text), result, text };
};

describe('context query tools schema and normalization', () => {
  it('registers four read-only parallel tools with strict TypeBox schemas', () => {
    const { tools } = setup();
    expect(tools.map((tool) => tool.name)).toEqual([
      'context_outline',
      'search_context',
      'read_context',
      'read_delivery',
    ]);
    for (const tool of tools) {
      expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.prepareArguments).toBeTypeOf('function');
      expect(tool.executionMode).toBe('parallel');
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });

  it('normalizes OpenAI filled null/empty optional fields before schema validation and is idempotent', () => {
    const { tool } = setup();
    const cases: Array<{ name: string; raw: Record<string, unknown>; expected: unknown }> = [
      {
        name: 'search_context',
        raw: {
          case_sensitive: null,
          cursor: '',
          filters: {
            block_ids: null,
            call_ids: [],
            origins: ['toolResult'],
            range: null,
            record_types: ['tool_result'],
            time_from: null,
            time_to: null,
            tool_names: [],
            visibility: ['archived'],
          },
          limit: 5,
          match: null,
          project_id: '',
          regex: '',
          scope: '',
          sort: 'oldest',
          terms: [' alpha ', 'beta'],
        },
        expected: {
          filters: {
            origins: ['toolResult'],
            record_types: ['tool_result'],
            visibility: ['archived'],
          },
          limit: 5,
          sort: 'oldest',
          terms: ['alpha', 'beta'],
        },
      },
      {
        name: 'search_context',
        raw: {
          scope: 'memory',
          terms: [' alpha '],
          regex: ' ',
          filters: { range: { start_ref: '', end_ref: '' }, tool_names: [], block_ids: [] },
        },
        expected: { scope: 'memory', terms: ['alpha'] },
      },
      {
        name: 'search_context',
        raw: { regex: ' alpha ', terms: [], filters: { range: { start_ref: ' ', end_ref: null } } },
        expected: { regex: ' alpha ' },
      },
      {
        name: 'search_context',
        raw: { regex: 'none', terms: ['', '  '] },
        expected: { regex: 'none' },
      },
      {
        name: 'context_outline',
        raw: {
          cursor: null,
          group_by: '',
          limit: null,
          project_id: '',
          scope: null,
          selector: { block_id: '', range: null, user_turn_id: ' turn-1 ' },
        },
        expected: { selector: { user_turn_id: 'turn-1' } },
      },
      {
        name: 'context_outline',
        raw: {
          selector: { block_id: ' ', user_turn_id: '', range: { start_ref: null, end_ref: '' } },
        },
        expected: {},
      },
      {
        name: 'read_context',
        raw: {
          cursor: '',
          lines: { count: null, start: 2 },
          part: 1,
          pointer: '',
          project_id: null,
          scope: '',
          target: {
            block_id: '',
            call_id: null,
            end_ref: '',
            kind: 'message',
            ref: ' m00001 ',
            start_ref: null,
          },
          view: '',
        },
        expected: {
          lines: { start: 2 },
          part: 1,
          target: { kind: 'message', ref: 'm00001' },
        },
      },
      {
        name: 'read_delivery',
        raw: {
          cursor: null,
          field: null,
          project_id: '',
          task_id: ' task-1 ',
        },
        expected: { task_id: 'task-1' },
      },
    ];
    for (const item of cases) {
      const current = tool(item.name);
      const prepared = current.prepareArguments!(item.raw as never);
      expect(prepared, item.name).toEqual(item.expected);
      expect(
        matchesJsonSchema(current.parameters as unknown as JsonSchema, prepared),
        item.name
      ).toBe(true);
      expect(Value.Check(current.parameters, prepared), item.name).toBe(true);
      expect(current.prepareArguments!(prepared), item.name).toEqual(prepared);
    }
  });

  it('lets models omit optional choices with empty placeholders without losing schema limits', () => {
    const { tool } = setup();
    const search = tool('search_context').parameters;
    const range = { start_ref: '', end_ref: '' };
    const filters = {
      range,
      record_types: [],
      tool_names: [],
      call_ids: [],
      block_ids: [],
      origins: [],
      visibility: [],
    };
    expect(Value.Check(search, { terms: [], regex: '', filters })).toBe(true);
    expect(
      Value.Check(search, {
        terms: [''],
        filters: {
          record_types: [''],
          tool_names: [''],
          call_ids: [''],
          block_ids: [''],
          origins: [''],
        },
      })
    ).toBe(true);
    expect(
      Value.Check(tool('context_outline').parameters, {
        selector: { range, block_id: '', user_turn_id: '' },
      })
    ).toBe(true);
    for (const bad of [
      { terms: Array(33).fill('x') },
      { terms: ['x'.repeat(513)] },
      { regex: 'x'.repeat(4097) },
      { filters: { visibility: Array(5).fill('visible') } },
      { filters: { range: { ...range, extra: '' } } },
    ]) {
      expect(Value.Check(search, bad)).toBe(false);
    }
  });

  it('strictly rejects unknown fields, wrong types, conflicting fields, and invalid enums', async () => {
    const { tools } = setup();
    const search = tools.find((tool) => tool.name === 'search_context')!;
    for (const bad of [
      { terms: ['x'], extra: true },
      { terms: 'x' },
      { terms: ['x'], regex: 'none' },
      { terms: ['x'], regex: '.*' },
      { terms: ['x', ''] },
      { terms: ['x', '  '] },
      { terms: [' ', 1], regex: 'x' },
      { terms: ['x'], regex: 1 },
      { terms: ['x'], filters: { unknown: [] } },
      { terms: ['x'], filters: { range: { start_ref: ' ', end_ref: 'm00003' } } },
      { terms: ['x'], filters: { range: { start_ref: 'bad', end_ref: 'm00003' } } },
      { terms: ['x'], filters: { range: { start_ref: '', end_ref: '', extra: true } } },
      { terms: ['x'], filters: { range: { start_ref: '' } } },
      { terms: ['x'], filters: { tool_names: ['read', ' '] } },
      { terms: [' '] },
      { terms: ['x'], limit: 0 },
      { terms: ['x'], sort: 'random' },
      { terms: ['x'], filters: { visibility: ['unknown'] } },
      { terms: ['x'], filters: { range: { start_ref: 'm00001' } } },
      { terms: ['x'], case_sensitive: 'yes' },
      { scope: 'other', terms: ['x'] },
    ]) {
      expect(() => search.prepareArguments!(bad as never), JSON.stringify(bad)).toThrow(
        /InvalidArguments/
      );
      await expect(
        search.execute('call-1', bad as never, undefined, undefined, undefined as never)
      ).rejects.toThrow();
    }
    const read = tools.find((tool) => tool.name === 'read_context')!;
    expect(() =>
      read.prepareArguments!({
        target: { kind: 'message', ref: 'm00001', block_id: 'b00001' },
      } as never)
    ).toThrow(/does not take block_id/i);
    expect(() =>
      read.prepareArguments!({ target: { kind: 'range', start_ref: 'm00001' } } as never)
    ).toThrow(/requires start_ref and end_ref/i);
    expect(() => read.prepareArguments!({ target: { kind: 'block' } } as never)).toThrow(
      /requires block_id/i
    );
    const outline = tools.find((tool) => tool.name === 'context_outline')!;
    expect(() =>
      outline.prepareArguments!({
        selector: { block_id: 'b00001', user_turn_id: 'turn-1' },
      } as never)
    ).toThrow(/at most one/i);
    const delivery = tools.find((tool) => tool.name === 'read_delivery')!;
    expect(() => delivery.prepareArguments!({} as never)).toThrow(/task_id/i);

    expect(matchesJsonSchema(delivery.parameters as unknown as JsonSchema, { task_id: 1 })).toBe(
      false
    );
    expect(
      matchesJsonSchema(delivery.parameters as unknown as JsonSchema, {
        task_id: 't',
        extra: true,
      })
    ).toBe(false);
    expect(
      matchesJsonSchema(search.parameters as unknown as JsonSchema, { terms: ['x'], limit: 0 })
    ).toBe(false);
  });
});

describe('context query tool execution', () => {
  it('executes search, outline, read and delivery with details equal to JSON content', async () => {
    const { tool } = setup();
    const search = await call(tool('search_context'), { terms: ['alpha'] });
    expect(search.details).toEqual(search.parsed);
    expect(
      search.parsed.items.map((item: { identity: { ref: string } }) => item.identity.ref)
    ).toContain('m00001');
    const outline = await call(tool('context_outline'), { limit: 2 });
    expect(outline.parsed.items).toHaveLength(2);
    expect(outline.parsed.next_cursor).toBeTypeOf('string');
    const read = await call(tool('read_context'), {
      part: 2,
      pointer: '/path',
      target: { kind: 'message', ref: 'm00002' },
    });
    expect(read.parsed.parts[0].text).toBe('a.ts');
    const delivery = await call(tool('read_delivery'), { task_id: 'task-1' });
    expect(delivery.parsed.text).toBe('saved summary');
  });

  it('never returns provider private or secret fields from query results', async () => {
    const { tool } = setup();
    const secretSearch = await call(tool('search_context'), { terms: ['sk-secret'] });
    expect(secretSearch.parsed.total).toBe(0);
    expect(secretSearch.text).not.toContain('sk-secret');
    const raw = await call(tool('read_context'), {
      target: { kind: 'message', ref: 'm00002' },
      view: 'raw',
    });
    for (const secret of ['secret-provider', 'sig-secret', 'sk-secret', 'detail-secret']) {
      expect(raw.text).not.toContain(secret);
    }
    const delivery = await call(tool('read_delivery'), { task_id: 'task-1' });
    expect(delivery.text).not.toContain('detail-secret');
  });

  it('rejects catastrophic regex quickly at tool execution', async () => {
    const longText = `${'a'.repeat(30000)}!`;
    const { tool } = setup({
      snapshot: fixture({
        messages: [
          message('m00001', 'user', {
            realUser: true,
            message: { role: 'user', content: longText },
          }),
        ],
      }),
    });
    await expect(
      tool('search_context').execute(
        'call-1',
        { regex: '(a+)+$' } as never,
        undefined,
        undefined,
        undefined as never
      )
    ).rejects.toThrow(/regex|InvalidArguments/i);
  });

  it('远程搜索将工具的取消信号传到 worker 请求', async () => {
    const controller = new AbortController();
    const remote = vi.fn<RemoteQueryBridge>(async () => ({ items: [], total: 0 }));
    const { tool } = setup({ remote });
    await tool('search_context').execute(
      'c',
      { scope: 'tasks', terms: ['alpha'] } as never,
      controller.signal,
      undefined,
      undefined as never
    );
    expect(remote.mock.calls[0][2]).toBe(controller.signal);
  });

  it('routes non-session scopes through the remote bridge and enforces limits', async () => {
    const remote = vi.fn<RemoteQueryBridge>(async () => ({
      items: [],
      next_cursor: null,
      snapshot_revision: 'remote-rev',
      total: 0,
    }));
    const { tool } = setup({ remote });
    const search = await call(tool('search_context'), {
      project_id: 'proj',
      scope: 'project_sessions',
      terms: ['alpha'],
    });
    expect(remote).toHaveBeenCalledWith(
      'search_context',
      expect.objectContaining({ project_id: 'proj', scope: 'project_sessions', terms: ['alpha'] }),
      undefined
    );
    expect(search.parsed).toMatchObject({ snapshot_revision: 'remote-rev', total: 0 });

    await call(tool('read_context'), { target: { kind: 'object', ref: 'global:n0001' } });
    expect(remote).toHaveBeenLastCalledWith(
      'read_context',
      expect.objectContaining({
        scope: 'memory',
        target: { kind: 'object', ref: 'global:n0001' },
      }),
      undefined
    );
    await call(tool('read_delivery'), { project_id: 'proj', task_id: 'task-1' });
    expect(remote).toHaveBeenLastCalledWith(
      'read_delivery',
      expect.objectContaining({ project_id: 'proj', scope: 'tasks', task_id: 'task-1' }),
      undefined
    );
    await call(tool('read_delivery'), { task_id: 'missing-local' });
    expect(remote).toHaveBeenLastCalledWith(
      'read_delivery',
      expect.objectContaining({ scope: 'tasks', task_id: 'missing-local' }),
      undefined
    );

    const noRemote = setup();
    await expect(
      noRemote
        .tool('search_context')
        .execute(
          'call-1',
          { scope: 'memory', terms: ['x'] } as never,
          undefined,
          undefined,
          undefined as never
        )
    ).rejects.toThrow(/remote query bridge/i);
    await expect(
      noRemote
        .tool('read_context')
        .execute(
          'call-1',
          { target: { kind: 'object', ref: 'global:n0001' } } as never,
          undefined,
          undefined,
          undefined as never
        )
    ).rejects.toThrow(/remote query bridge/i);
    await expect(
      noRemote
        .tool('read_delivery')
        .execute(
          'call-1',
          { task_id: 'missing' } as never,
          undefined,
          undefined,
          undefined as never
        )
    ).rejects.toThrow(/UnknownRef/i);

    const hugeRemote = vi.fn<RemoteQueryBridge>(async () => ({
      items: ['x'.repeat(20000)],
    }));
    const huge = setup({ remote: hugeRemote });
    await expect(
      huge
        .tool('search_context')
        .execute(
          'call-1',
          { scope: 'memory', terms: ['x'] } as never,
          undefined,
          undefined,
          undefined as never
        )
    ).rejects.toThrow(/BudgetExceeded/i);
  });

  it('splits concurrent read-only result budget and reports over-budget explicitly', async () => {
    const snap = fixture({
      messages: [
        ...fixture().messages,
        message('m00007', 'assistant', {
          entryId: 'e7',
          callIds: ['pending-1', 'pending-2'],
          message: {
            role: 'assistant',
            content: [
              { type: 'toolCall', id: 'pending-1', name: 'search_context', arguments: {} },
              { type: 'toolCall', id: 'pending-2', name: 'read_context', arguments: {} },
            ],
          },
        }),
      ],
    });
    const { tool } = setup({
      baseLocalTokens: 0,
      config: { contextWindow: 6000, maxOutputTokens: 0 },
      snapshot: snap,
    });
    const first = await call(tool('read_delivery'), { task_id: 'task-2' });
    expect(first.parsed.next_cursor).toBeTypeOf('string');
    expect(estimateLocalTokens(first.parsed)).toBeLessThanOrEqual(488);
    expect(first.parsed.text.length).toBeGreaterThan(0);
    expect(first.parsed.text.length).toBeLessThan(4000);

    const exhausted = setup({
      baseLocalTokens: 5000,
      config: { contextWindow: 6000, maxOutputTokens: 0 },
    });
    await expect(
      exhausted
        .tool('search_context')
        .execute('call-1', { terms: ['alpha'] } as never, undefined, undefined, undefined as never)
    ).rejects.toThrow(/BudgetExceeded/i);
  });
});
