import { Script } from 'node:vm';
import {
  availableLocalResultTokens,
  type BudgetConfig,
  splitResultBudget,
} from '@shared/contextEngine';
import { describe, expect, it, vi } from 'vitest';
import type { SessionContextSnapshot } from './ledger';
import {
  countUnansweredToolCalls,
  normalizeDeliveryArgs,
  normalizeOutlineArgs,
  normalizeReadArgs,
  normalizeSearchArgs,
  outlineContext,
  readContext,
  readDelivery,
  resultTokenBudget,
  searchContext,
} from './queryEngine';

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

const block = (id: string, start: string, end: string, topic: string, summary: string) => ({
  id,
  start_ref: start,
  end_ref: end,
  topic,
  summary,
  supersedes: [],
});

function fixture(overrides: Record<string, unknown> = {}) {
  const longDelivery = `delivery report ${'x'.repeat(4000)}`;
  const messages = [
    message('m00001', 'user', {
      entryId: 'e1',
      realUser: true,
      userTurnId: 'turn-1',
      group: 'turn-1',
      timestamp: 100,
      origin: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'hello alpha first request' }] },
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
        api: 'anthropic',
        provider: 'secret-provider',
        model: 'claude',
        responseId: 'resp-1',
        usage: { input: 1 },
        content: [
          { type: 'text', text: 'thinking alpha before tool' },
          { type: 'thinking', thinking: 'private thought', signature: 'sig-secret' },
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
      origin: 'toolResult',
      resultId: 'call-1',
      archived: true,
      message: {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'read',
        content: [{ type: 'text', text: 'beta file contents' }],
        details: { token: 'detail-secret', ok: true },
        isError: false,
        timestamp: 300,
      },
    }),
    message('m00004', 'assistant', {
      entryId: 'e4',
      userTurnId: 'turn-1',
      group: 'resp-2',
      timestamp: 400,
      origin: 'assistant',
      callIds: ['q-1'],
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'q-1',
            name: 'search_context',
            arguments: { terms: ['alpha'] },
          },
        ],
      },
    }),
    message('m00005', 'toolResult', {
      entryId: 'e5',
      userTurnId: 'turn-1',
      group: 'resp-2',
      timestamp: 500,
      origin: 'toolResult',
      resultId: 'q-1',
      message: {
        role: 'toolResult',
        toolCallId: 'q-1',
        toolName: 'search_context',
        content: [{ type: 'text', text: 'alpha from query output' }],
        isError: false,
        timestamp: 500,
      },
    }),
    message('m00006', 'user', {
      entryId: 'e6',
      realUser: true,
      userTurnId: 'turn-2',
      group: 'turn-2',
      timestamp: 600,
      origin: 'user',
      message: {
        role: 'user',
        content: 'second gamma request\nline two\nline three\nline four',
      },
    }),
    message('m00007', 'assistant', {
      entryId: 'e7',
      userTurnId: 'turn-2',
      group: 'resp-3',
      timestamp: 700,
      origin: 'assistant',
      callIds: ['cc-1'],
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'cc-1',
            name: 'compress_context',
            arguments: { old: 'secret compress input' },
          },
        ],
      },
    }),
    message('m00008', 'toolResult', {
      entryId: 'e8',
      userTurnId: 'turn-2',
      group: 'resp-3',
      timestamp: 800,
      origin: 'toolResult',
      resultId: 'cc-1',
      message: {
        role: 'toolResult',
        toolCallId: 'cc-1',
        toolName: 'compress_context',
        content: [{ type: 'text', text: 'compressed ok' }],
        isError: false,
        timestamp: 800,
      },
    }),
    message('m00009', 'toolResult', {
      entryId: 'e9',
      userTurnId: 'turn-2',
      group: 'resp-3',
      timestamp: 900,
      origin: 'toolResult',
      resultId: 'sa-1',
      taskIds: ['task-1'],
      message: {
        role: 'toolResult',
        toolCallId: 'sa-1',
        toolName: 'subagent',
        content: [{ type: 'text', text: 'delivery alpha report body' }],
        details: {
          runId: 'task-1',
          summary: 'saved summary',
          final_message: 'final saved',
          delivery: 'delivery saved',
          token: 'detail-secret',
        },
        isError: false,
        timestamp: 900,
      },
    }),
    message('m00010', 'toolResult', {
      entryId: 'e10',
      userTurnId: 'turn-2',
      group: 'resp-3',
      timestamp: 1000,
      origin: 'toolResult',
      resultId: 'sa-2',
      taskIds: ['task-2'],
      message: {
        role: 'toolResult',
        toolCallId: 'sa-2',
        toolName: 'subagent',
        content: [{ type: 'text', text: longDelivery }],
        details: { runId: 'task-2' },
        isError: false,
        timestamp: 1000,
      },
    }),
  ];
  const active = block('b00001', 'm00002', 'm00003', 'early work', 'summary alpha for early work');
  return {
    messages,
    blocks: [active],
    allBlocks: [block('b00000', 'm00001', 'm00001', 'old', 'old summary'), active],
    working: { revision: 0, goal: '', notes: '', todos: [] },
    budget: { modelConfigIdentity: '', samples: [] },
    committedCalls: new Set(['cc-1']),
    revision: 'rev-1',
    currentGroup: 'resp-3',
    ...overrides,
  } as unknown as SessionContextSnapshot;
}

const snapshot = (overrides: Record<string, unknown> = {}) => fixture(overrides);

describe('searchContext', () => {
  it('searches terms and regex, filters records, and never echoes query tool output', () => {
    const snap = snapshot();
    const alpha = searchContext(snap, { terms: ['alpha'] });
    const refs = alpha.items.map((item) => item.identity.ref);
    expect(refs).toContain('m00001');
    expect(refs).toContain('m00002');
    expect(refs).toContain('m00004');
    expect(refs).toContain('b00001');
    expect(refs).toContain('m00009');
    expect(refs).not.toContain('m00005');
    expect(alpha.snapshot_revision).toBe('rev-1');
    expect(alpha.total).toBe(alpha.items.length);
    expect(searchContext(snap, { terms: ['query output'] }).total).toBe(0);

    expect(
      searchContext(snap, {
        filters: { record_types: ['tool_result'] },
        terms: ['alpha'],
      }).items.map((item) => item.identity.ref)
    ).toEqual(['m00009']);
    expect(
      searchContext(snap, {
        filters: { tool_names: ['read'], call_ids: ['call-1'] },
        terms: ['beta'],
      }).items.map((item) => item.identity.ref)
    ).toEqual(['m00003']);
    expect(
      searchContext(snap, {
        filters: { tool_names: ['read'], call_ids: ['q-1'] },
        terms: ['alpha'],
      }).total
    ).toBe(0);
    expect(
      searchContext(snap, {
        filters: { block_ids: ['b00001'] },
        terms: ['alpha'],
      }).items.map((item) => item.identity.ref)
    ).toEqual(['b00001', 'm00002']);
    expect(
      searchContext(snap, {
        filters: { origins: ['toolResult'] },
        terms: ['alpha'],
      }).items.map((item) => item.identity.ref)
    ).toEqual(['m00009']);
    expect(
      searchContext(snap, {
        filters: { time_from: 600, time_to: 800 },
        terms: ['compress'],
      }).items.map((item) => item.identity.ref)
    ).toEqual(['m00008', 'm00007']);
    expect(
      searchContext(snap, {
        filters: { visibility: ['archived'] },
        terms: ['beta'],
      }).items.map((item) => item.identity.ref)
    ).toEqual(['m00003']);
    expect(
      searchContext(snap, {
        filters: { visibility: ['omitted'] },
        terms: ['compress_context'],
      }).items.map((item) => item.identity.ref)
    ).toEqual(['m00007']);
  });

  it('supports any/all matching, sort order, and strict XOR/type validation', () => {
    const snap = snapshot();
    expect(searchContext(snap, { match: 'all', terms: ['alpha', 'beta'] }).total).toBe(0);
    expect(searchContext(snap, { match: 'any', terms: ['alpha', 'beta'] }).total).toBeGreaterThan(
      0
    );
    const oldest = searchContext(snap, { sort: 'oldest', terms: ['alpha'] });
    const newest = searchContext(snap, { sort: 'newest', terms: ['alpha'] });
    expect(oldest.items[0].identity.ref).toBe('m00001');
    expect(newest.items[0].identity.ref).toBe('m00009');
    expect(searchContext(snap, { regex: 'alpha|gamma' }).total).toBeGreaterThan(0);
    expect(searchContext(snap, { case_sensitive: true, terms: ['ALPHA'] }).total).toBe(0);
    for (const args of [{}, { terms: [] }, { regex: ' ', terms: [' '] }]) {
      expect(() => searchContext(snap, args)).toThrow(
        'InvalidArguments: Provide either terms or regex, e.g. {"terms":["example"]}.'
      );
    }
    for (const regex of ['alpha', 'none', '.*']) {
      expect(() => searchContext(snap, { regex, terms: ['alpha'] })).toThrow(
        'InvalidArguments: Both terms and regex were provided; provide only one. Omit regex to search by keywords, e.g. {"scope":"memory","terms":["example"]}.'
      );
    }
    expect(searchContext(snap, { regex: ' ', terms: ['alpha'] }).total).toBeGreaterThan(0);
    expect(() => searchContext(snap, { regex: '('.padEnd(4097, 'a') })).toThrow(/4 KiB/i);
    expect(() => normalizeSearchArgs({ regex: '界'.repeat(1366) })).toThrow(/4 KiB/);
    expect(() => normalizeSearchArgs({ regex: 'a*a*a*a*b' })).toThrow(/regex/i);
    expect(
      searchContext(snap, { terms: ['beta'], filters: { visibility: ['covered'] } }).items.some(
        (item) => item.identity.ref === 'm00003'
      )
    ).toBe(true);
    expect(() => searchContext(snap, { regex: 'alpha', filters: { bogus: 1 } })).toThrow(
      /unknown field/i
    );
  });

  it('短文本批量运行正则，锚点、片段序号和每段的命中上限独立计算', () => {
    const messages = Array.from({ length: 70 }, (_, i) =>
      message(`m${String(i + 1).padStart(5, '0')}`, 'user', {
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'ignore' },
            { type: 'text', text: i === 33 ? 'a'.repeat(80_000) : 'aaa' },
          ],
        },
      })
    );
    const snap = fixture({ messages, blocks: [], allBlocks: [] });
    const runs = vi.spyOn(Script.prototype, 'runInContext');
    try {
      const result = searchContext(snap, { regex: '^a|a' }, 'aggregate');
      expect(result.total).toBe(70);
      expect(result.items[0]).toMatchObject({ match_count: 500, snippets: [{ part: 1 }] });
      expect(
        result.items
          .slice(1)
          .every((item) => item.match_count === 3 && item.snippets[0].text === 'aaa')
      ).toBe(true);
      expect(runs.mock.calls.length).toBeLessThan(20);
      expect(runs.mock.calls.every(([, limits]) => limits?.timeout === 50)).toBe(true);
    } finally {
      runs.mockRestore();
    }
  });

  it('rejects catastrophic and lookaround/backreference regexes before scanning', () => {
    const snap = snapshot({
      messages: [
        message('m00001', 'user', {
          realUser: true,
          message: { role: 'user', content: `${'a'.repeat(30000)}!` },
        }),
      ],
    });
    for (const regex of ['(a+)+$', '(a|aa)+$', '(a)\\1', '(?=a)', '(?<=a)b', 'a{100000}']) {
      expect(() => searchContext(snap, { regex })).toThrow(/regex|InvalidArguments/i);
    }
  });

  it('paginates with revision-bound cursors and explicit budget errors', () => {
    const snap = snapshot();
    const first = searchContext(snap, { limit: 1, terms: ['alpha'] });
    expect(first.items).toHaveLength(1);
    expect(first.total).toBeGreaterThan(1);
    expect(first.next_cursor).toBeTypeOf('string');
    const second = searchContext(snap, {
      cursor: first.next_cursor!,
      limit: 1,
      terms: ['alpha'],
    });
    expect(second.items).toHaveLength(1);
    expect(second.items[0].identity.ref).not.toBe(first.items[0].identity.ref);
    expect(() => searchContext(snap, { cursor: 'bad-cursor', terms: ['alpha'] })).toThrow(
      /invalid cursor/i
    );
    expect(() =>
      searchContext({ ...snap, revision: 'rev-2' } as never, {
        cursor: first.next_cursor!,
        terms: ['alpha'],
      })
    ).toThrow(/CursorExpired/i);
    expect(() =>
      searchContext(snap, { cursor: first.next_cursor!, sort: 'newest', terms: ['alpha'] })
    ).toThrow(/CursorExpired/i);

    const limited = searchContext(
      snap,
      { limit: 20, terms: ['alpha'] },
      { bytes: 700, tokens: 300 }
    );
    expect(limited.items).toHaveLength(1);
    expect(limited.next_cursor).toBeTypeOf('string');
    expect(() => searchContext(snap, { terms: ['alpha'] }, { bytes: 1, tokens: 1 })).toThrow(
      /BudgetExceeded/i
    );
  });

  it('never exposes provider private fields or secret fields in snippets', () => {
    const snap = snapshot();
    for (const secret of ['sk-secret', 'sig-secret', 'secret-provider', 'secret compress input']) {
      const result = searchContext(snap, { terms: [secret] });
      expect(result.total, secret).toBe(0);
    }
    const json = JSON.stringify(searchContext(snap, { terms: ['alpha'] }));
    expect(json).not.toContain('secret-provider');
    expect(json).not.toContain('sig-secret');
    expect(json).not.toContain('sk-secret');
    expect(json).not.toContain('detail-secret');
  });
});

describe('outlineContext', () => {
  it('lists records, crops by range/block/user_turn, groups by turn, and paginates', () => {
    const snap = snapshot();
    const all = outlineContext(snap, {});
    const refs = all.items.map((item) => item.ref);
    expect(refs).toContain('m00001');
    expect(refs).toContain('b00000');
    expect(refs).toContain('b00001');
    expect(all.items.find((item) => item.ref === 'm00002')).toMatchObject({
      record_type: 'tool_call',
      visibility: 'archived',
      covered_by: 'b00001',
    });
    expect(all.items.find((item) => item.ref === 'm00006')?.preview).toContain(
      'second gamma request'
    );

    const range = outlineContext(snap, {
      selector: { range: { start_ref: 'm00002', end_ref: 'm00003' } },
    });
    expect(range.items.map((item) => item.ref)).toContain('m00002');
    expect(range.items.map((item) => item.ref)).toContain('m00003');
    expect(range.items.some((item) => item.ref === 'm00001')).toBe(false);

    const byBlock = outlineContext(snap, { selector: { block_id: 'b00001' } });
    expect(byBlock.items.map((item) => item.ref)).toEqual(['b00001', 'm00002', 'm00003']);

    const byTurn = outlineContext(snap, {
      group_by: 'user_turn',
      selector: { user_turn_id: 'turn-1' },
    });
    expect(byTurn.items.map((item) => item.ref)).toContain('m00001');
    expect(byTurn.items.map((item) => item.ref)).toContain('m00005');
    expect(byTurn.items.some((item) => item.ref === 'm00006')).toBe(false);
    expect(byTurn.items.find((item) => item.ref === 'm00001')?.user_turn_id).toBe('turn-1');

    const first = outlineContext(snap, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.next_cursor).toBeTypeOf('string');
    const second = outlineContext(snap, { cursor: first.next_cursor!, limit: 2 });
    expect(second.items[0].ref).not.toBe(first.items[0].ref);
    expect(() =>
      outlineContext(snap, { selector: { block_id: 'b00001', user_turn_id: 'turn-1' } })
    ).toThrow(/at most one/i);
    expect(() => outlineContext(snap, { selector: { block_id: 'b09999' } })).toThrow(/UnknownRef/i);
    expect(() =>
      outlineContext(snap, {
        selector: { range: { start_ref: 'm00003', end_ref: 'm00001' } },
      })
    ).toThrow(/reversed/i);
  });
});

describe('readContext', () => {
  it('reads messages with parts, pointers, lines, raw sanitized views and blocks', () => {
    const snap = snapshot();
    const raw = readContext(snap, {
      part: 2,
      pointer: '/path',
      target: { kind: 'message', ref: 'm00002' },
    });
    expect(raw.parts[0]).toMatchObject({ ref: 'm00002', part: 2, pointer: '/path', text: 'a.ts' });
    expect(
      readContext(snap, {
        part: 2,
        pointer: '/apiKey',
        target: { kind: 'message', ref: 'm00002' },
      }).parts[0].text
    ).toBe('[REDACTED]');
    expect(() =>
      readContext(snap, {
        part: 2,
        pointer: '/missing',
        target: { kind: 'message', ref: 'm00002' },
      })
    ).toThrow(/InvalidPointer/i);
    expect(() =>
      readContext(snap, { part: 0, pointer: '/x', target: { kind: 'message', ref: 'm00002' } })
    ).toThrow(/InvalidPointer/i);

    const lines = readContext(snap, {
      lines: { count: 2, start: 2 },
      target: { kind: 'message', ref: 'm00006' },
    });
    expect(lines.parts[0].text).toContain('line two');
    expect(lines.parts[0].text).toContain('line three');
    expect(lines.parts[0].text).not.toContain('line four');
    expect(lines.parts[0]).toMatchObject({ line_start: 2, line_end: 3 });
    expect(() =>
      readContext(snap, {
        lines: { start: 99 },
        target: { kind: 'message', ref: 'm00006' },
      })
    ).toThrow(/line start/i);

    const rawMessage = readContext(snap, {
      target: { kind: 'message', ref: 'm00002' },
      view: 'raw',
    });
    const rawJson = JSON.stringify(rawMessage);
    expect(rawJson).not.toContain('secret-provider');
    expect(rawJson).not.toContain('sig-secret');
    expect(rawJson).not.toContain('sk-secret');
    expect(rawJson).toContain('[REDACTED]');
    expect(rawMessage.parts).toHaveLength(3);

    const omitted = readContext(snap, {
      target: { kind: 'message', ref: 'm00007' },
    });
    expect(omitted.parts[0].text).toContain('input_omitted');
    expect(omitted.parts[0].text).not.toContain('secret compress input');

    expect(
      readContext(snap, { target: { kind: 'object', ref: 'm00001' } }).parts[0].text
    ).toContain('hello alpha first request');
    expect(
      readContext(snap, { target: { kind: 'block', block_id: 'b00001' } }).parts[0].text
    ).toContain('summary alpha for early work');
    expect(
      readContext(snap, {
        target: { kind: 'range', start_ref: 'm00001', end_ref: 'm00003' },
      }).parts.map((part) => part.ref)
    ).toEqual(['m00001', 'm00002', 'm00002', 'm00002', 'm00003']);
    const pair = readContext(snap, {
      target: { kind: 'call_pair', call_id: 'call-1' },
    });
    expect(pair.parts.map((part) => part.ref)).toEqual(['m00002', 'm00002', 'm00002', 'm00003']);
    expect(JSON.stringify(pair)).toContain('beta file contents');

    expect(() =>
      readContext(snap, { part: 9, target: { kind: 'message', ref: 'm00001' } })
    ).toThrow(/part index/i);
    expect(() => readContext(snap, { target: { kind: 'message', ref: 'm09999' } })).toThrow(
      /UnknownRef/i
    );
    expect(() => readContext(snap, { target: { kind: 'object', ref: 'global:n0001' } })).toThrow(
      /remote query bridge/i
    );
    expect(() =>
      readContext(snap, { target: { kind: 'message', ref: 'm00001', block_id: 'b00001' } })
    ).toThrow(/does not take block_id/i);
  });

  it('paginates long reads with cursors and rejects impossible budgets', () => {
    const full = 'x'.repeat(2000);
    const snap = snapshot({
      messages: [
        message('m00001', 'user', {
          realUser: true,
          message: { role: 'user', content: full },
        }),
      ],
    });
    let cursor: string | undefined;
    let text = '';
    for (let page = 0; page < 50; page += 1) {
      const result = readContext(
        snap,
        { cursor, target: { kind: 'message', ref: 'm00001' } },
        { bytes: 500, tokens: 160 }
      );
      text += result.parts.map((part) => part.text).join('');
      if (!result.next_cursor) break;
      cursor = result.next_cursor;
    }
    expect(text).toBe(full);

    const first = readContext(
      snap,
      { target: { kind: 'message', ref: 'm00001' } },
      { bytes: 420, tokens: 140 }
    );
    expect(first.next_cursor).toBeTypeOf('string');
    expect(() =>
      readContext({ ...snap, revision: 'rev-2' } as never, {
        cursor: first.next_cursor!,
        target: { kind: 'message', ref: 'm00001' },
      })
    ).toThrow(/CursorExpired/i);
    expect(() =>
      readContext(snap, { target: { kind: 'message', ref: 'm00001' } }, { bytes: 1, tokens: 1 })
    ).toThrow(/BudgetExceeded/i);
  });
});

describe('readDelivery', () => {
  it('reads saved session delivery fields and paginates under budget', () => {
    const snap = snapshot();
    const summary = readDelivery(snap, { task_id: 'task-1' });
    expect(summary).toMatchObject({
      field: 'summary',
      record_type: 'tool_result',
      ref: 'm00009',
      task_id: 'task-1',
      text: 'saved summary',
    });
    expect(summary.content_ref).toMatch(/^[0-9a-f]{64}$/);
    expect(readDelivery(snap, { field: 'final_message', task_id: 'task-1' }).text).toBe(
      'final saved'
    );
    expect(readDelivery(snap, { field: 'delivery', task_id: 'task-1' }).text).toBe(
      'delivery saved'
    );
    const fallback = readDelivery(snap, { task_id: 'task-2' });
    expect(JSON.stringify(fallback)).not.toContain('detail-secret');

    let cursor: string | undefined;
    let text = '';
    for (let page = 0; page < 100; page += 1) {
      const chunk = readDelivery(snap, { cursor, task_id: 'task-2' }, { bytes: 1000, tokens: 400 });
      text += chunk.text;
      if (!chunk.next_cursor) break;
      cursor = chunk.next_cursor;
    }
    expect(text).toBe((fallback as { text: string }).text);
    expect(text).toMatch(/^delivery report x+$/);
    expect(() => readDelivery(snap, { task_id: 'missing' })).toThrow(/UnknownRef/i);
    expect(() => readDelivery(snap, { project_id: 'p', task_id: 'task-1' })).toThrow(
      /remote query bridge/i
    );
    expect(() => normalizeDeliveryArgs({ field: 'other', task_id: 't' })).toThrow(/field/i);
  });
});

describe('normalization and budget helpers', () => {
  it('normalizes optional filler fields strictly and idempotently', () => {
    const searchRaw = {
      case_sensitive: null,
      cursor: '',
      filters: {
        block_ids: [],
        call_ids: null,
        origins: ['toolResult'],
        range: null,
        record_types: [],
        time_from: null,
        time_to: 800,
        tool_names: [],
        visibility: ['archived', 'visible'],
      },
      limit: 5,
      match: null,
      project_id: '',
      regex: '',
      scope: '',
      sort: 'oldest',
      terms: [' alpha ', 'beta'],
    };
    const search = normalizeSearchArgs(searchRaw);
    expect(search).toEqual({
      filters: {
        origins: ['toolResult'],
        time_to: 800,
        visibility: ['archived', 'visible'],
      },
      limit: 5,
      sort: 'oldest',
      terms: ['alpha', 'beta'],
    });
    expect(normalizeSearchArgs(search)).toEqual(search);

    for (const regex of [' alpha ', 'none', '.*']) {
      expect(normalizeSearchArgs({ regex, terms: [' ', ''] })).toEqual({ regex });
    }
    expect(() => normalizeSearchArgs({ regex: 'a', terms: Array(33).fill('') })).toThrow(/32/);
    expect(() => normalizeSearchArgs({ regex: 'a', terms: [' '.repeat(513)] })).toThrow(/512/);
    expect(() => normalizeSearchArgs({ terms: [`${' '.repeat(512)}x`] })).toThrow(/512/);

    const outline = normalizeOutlineArgs({
      group_by: '',
      limit: null,
      selector: {
        block_id: '',
        range: null,
        user_turn_id: ' turn-1 ',
      },
    });
    expect(outline).toEqual({ selector: { user_turn_id: 'turn-1' } });
    expect(normalizeOutlineArgs(outline)).toEqual(outline);

    const read = normalizeReadArgs({
      cursor: null,
      lines: { count: null, start: 2 },
      part: 1,
      pointer: '',
      target: {
        block_id: '',
        call_id: null,
        end_ref: null,
        kind: 'message',
        ref: ' m00001 ',
        start_ref: null,
      },
      view: '',
    });
    expect(read).toEqual({
      lines: { start: 2 },
      part: 1,
      target: { kind: 'message', ref: 'm00001' },
    });
    expect(normalizeReadArgs(read)).toEqual(read);
    expect(() => normalizeReadArgs({ target: { kind: 'range', start_ref: 'm00001' } })).toThrow(
      /requires start_ref and end_ref/i
    );
  });

  it('derives unanswered tool calls dynamically and splits result budget', () => {
    const snap = snapshot();
    expect(countUnansweredToolCalls(snap)).toBe(0);
    const withPending = snapshot({
      messages: [
        ...snap.messages,
        message('m00011', 'assistant', {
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
    expect(countUnansweredToolCalls(withPending)).toBe(2);
    const config: BudgetConfig = { contextWindow: 11000, maxOutputTokens: 0 };
    const available = availableLocalResultTokens(withPending.budget, config, 0);
    const expected = Math.min(4000, splitResultBudget(available, 2));
    expect(resultTokenBudget(withPending, config, 0, 4000)).toBe(expected);
    expect(resultTokenBudget(withPending, config, 0, 4000)).toBeLessThan(4000);
    expect(
      countUnansweredToolCalls(
        snapshot({
          messages: [
            ...withPending.messages,
            message('m00012', 'toolResult', {
              resultId: 'pending-1',
              message: {
                role: 'toolResult',
                toolCallId: 'pending-1',
                toolName: 'search_context',
                content: [{ type: 'text', text: 'ok' }],
                isError: false,
              },
            }),
          ],
        })
      )
    ).toBe(1);
  });
});
