import { describe, expect, it } from 'vitest';
import {
  type ActiveRange,
  buildToolPairIndex,
  completeRangeFixpoint,
  type RangeMessage,
  type RangeSnapshot,
  type RangeSpec,
  renderCompressionSummary,
  validateAndPlanRanges,
} from './rangeValidator';
import { type BlockRef, blockRef, type MessageRef, messageRef } from './refs';

const m = (n: number): MessageRef => messageRef(n);
const b = (n: number): BlockRef => blockRef(n);

type MessageExtra = Partial<Omit<RangeMessage, 'ref' | 'role'>>;

function msg(n: number, role: string, extra: MessageExtra = {}): RangeMessage {
  return { ref: m(n), role, ...extra };
}

function spec(
  start: number | string,
  end: number | string,
  overrides: Partial<RangeSpec> = {}
): RangeSpec {
  return {
    start_ref: typeof start === 'number' ? m(start) : start,
    end_ref: typeof end === 'number' ? m(end) : end,
    topic: 'phase',
    state: ['done'],
    ...overrides,
  };
}

describe('renderCompressionSummary', () => {
  it('renders the four fixed sections and mechanical fact lines without a trailing newline', () => {
    const summary = renderCompressionSummary(
      {
        start_ref: m(1),
        end_ref: m(4),
        topic: 'topic',
        state: ['goal one', ' ', 'goal two  '],
        decisions: ['chose A'],
        constraints: ['no deps'],
        refs: ['m00001', ''],
      },
      [m(1), m(3)],
      ['t001', 't002']
    );

    expect(summary).toBe(
      [
        '### Current State',
        '- goal one',
        '- goal two',
        '### Key Decisions',
        '- chose A',
        '### Active Constraints',
        '- no deps',
        '### Anchors',
        '- m00001',
        'Archived user messages: m00001, m00003',
        'Delegated tasks in range: t001, t002',
      ].join('\n')
    );
    expect(summary.endsWith('\n')).toBe(false);
  });

  it('renders placeholders for empty sections and facts and accepts null optional arrays', () => {
    const summary = renderCompressionSummary(
      {
        start_ref: m(1),
        end_ref: m(2),
        topic: 'topic',
        state: ['only state'],
        decisions: null as unknown as string[],
        constraints: undefined,
        refs: null as unknown as string[],
      },
      [],
      []
    );

    expect(summary).toBe(
      [
        '### Current State',
        '- only state',
        '### Key Decisions',
        '- (none)',
        '### Active Constraints',
        '- (none)',
        '### Anchors',
        '- (none)',
        'Archived user messages: (none)',
        'Delegated tasks in range: (none)',
      ].join('\n')
    );
    expect(summary.endsWith('\n')).toBe(false);
  });

  it('renders placeholders when every section and fact is empty', () => {
    const summary = renderCompressionSummary(
      {
        start_ref: m(1),
        end_ref: m(2),
        topic: 'topic',
        state: [' ', 42 as unknown as string],
        decisions: [],
        constraints: [],
        refs: [],
      },
      [],
      []
    );

    expect(summary).toBe(
      [
        '### Current State',
        '- (none)',
        '### Key Decisions',
        '- (none)',
        '### Active Constraints',
        '- (none)',
        '### Anchors',
        '- (none)',
        'Archived user messages: (none)',
        'Delegated tasks in range: (none)',
      ].join('\n')
    );
  });
});

describe('buildToolPairIndex', () => {
  it('indexes call and result positions by call id and tolerates unmatched halves', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant', { callIds: ['c1', 'c2'] }),
      msg(3, 'tool', { resultId: 'c1' }),
      msg(4, 'assistant', { callIds: ['pending'] }),
      msg(5, 'tool', { resultId: 'orphan' }),
    ];

    const index = buildToolPairIndex(messages);

    expect(index.get('c1')).toEqual({ callPos: 1, resultPos: 2 });
    expect(index.get('c2')).toEqual({ callPos: 1, resultPos: null });
    expect(index.get('pending')).toEqual({ callPos: 3, resultPos: null });
    expect(index.get('orphan')).toEqual({ callPos: null, resultPos: 4 });
  });

  it('rejects duplicate tool call ids', () => {
    const messages = [
      msg(1, 'assistant', { callIds: ['c1'] }),
      msg(2, 'assistant', { callIds: ['c1'] }),
    ];

    expect(() => buildToolPairIndex(messages)).toThrow(/duplicate tool use for tool call id `c1`/);
  });

  it('rejects duplicate tool result ids', () => {
    const messages = [msg(1, 'tool', { resultId: 'c1' }), msg(2, 'tool', { resultId: 'c1' })];

    expect(() => buildToolPairIndex(messages)).toThrow(
      /duplicate tool result for tool call id `c1`/
    );
  });
});

describe('completeRangeFixpoint', () => {
  it('iterates tool pairs, response groups and active blocks to a fixpoint', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant', { group: 'g1', callIds: ['c1'] }),
      msg(3, 'tool', { resultId: 'c1' }),
      msg(4, 'assistant', { group: 'g2', callIds: ['c2'] }),
      msg(5, 'assistant', { group: 'g2' }),
      msg(6, 'tool', { resultId: 'c2' }),
      msg(7, 'assistant', { callIds: ['c3'] }),
      msg(8, 'tool', { resultId: 'c3' }),
      msg(9, 'user', { realUser: true }),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [{ id: b(1), start_ref: m(6), end_ref: m(7) }],
      currentGroup: 'current',
    };
    const pairIndex = buildToolPairIndex(messages);

    // index 4 (m5) -> group g2 widens to [3,4] -> pair c2 widens to [3,5]
    // -> block b1 widens to [3,6] -> pair c3 widens to [3,7].
    expect(completeRangeFixpoint(snapshot, pairIndex, 4, 4)).toEqual({
      start: 3,
      end: 7,
    });
    expect(completeRangeFixpoint(snapshot, pairIndex, 3, 7)).toEqual({
      start: 3,
      end: 7,
    });
  });

  it('handles empty snapshots, clamped bounds and reversed bounds', () => {
    const empty: RangeSnapshot = { messages: [], blocks: [] };
    const emptyIndex = buildToolPairIndex([]);
    expect(completeRangeFixpoint(empty, emptyIndex, 3, 5)).toEqual({ start: 3, end: 5 });

    const snapshot: RangeSnapshot = {
      messages: [msg(1, 'assistant'), msg(2, 'assistant'), msg(3, 'assistant')],
      blocks: [],
    };
    const pairIndex = buildToolPairIndex(snapshot.messages);
    expect(completeRangeFixpoint(snapshot, pairIndex, -4, 99)).toEqual({ start: 0, end: 2 });
    expect(completeRangeFixpoint(snapshot, pairIndex, 2, 1)).toEqual({ start: 2, end: 1 });
    expect(completeRangeFixpoint(snapshot, pairIndex, 1, 1)).toEqual({ start: 1, end: 1 });
  });
});

describe('validateAndPlanRanges', () => {
  it('plans a valid range with inclusive indices, supersedes and rendered summary', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'user', { realUser: true }),
      msg(3, 'assistant', { callIds: ['c1'], taskIds: ['t001', 't001', ' t002 ', '   '] }),
      msg(4, 'tool', { resultId: 'c1', taskIds: ['t002'] }),
      msg(5, 'user', { realUser: true }),
      msg(6, 'assistant', { group: 'current' }),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [{ id: b(1), start_ref: m(2), end_ref: m(4) }],
      currentGroup: 'current',
    };
    const range = spec(1, 4, {
      topic: 'Investigate',
      state: ['goal'],
      decisions: ['d'],
      constraints: ['c'],
      refs: ['m00001'],
    });

    const result = validateAndPlanRanges(snapshot, [range]);

    expect(result.errors).toEqual([]);
    expect(result.plans).toEqual([
      {
        spec: range,
        start: 0,
        end: 3,
        supersedes: [b(1)],
        summary: [
          '### Current State',
          '- goal',
          '### Key Decisions',
          '- d',
          '### Active Constraints',
          '- c',
          '### Anchors',
          '- m00001',
          'Archived user messages: m00001, m00002',
          'Delegated tasks in range: t001, t002',
        ].join('\n'),
      },
    ]);
  });

  it('plans multiple disjoint ranges and supersedes only fully covered blocks', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant'),
      msg(3, 'assistant'),
      msg(4, 'user', { realUser: true }),
      msg(5, 'assistant', { group: 'current' }),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [
        { id: b(1), start_ref: m(3), end_ref: m(3) },
        { id: b(2), start_ref: m(2), end_ref: m(3) },
      ],
      currentGroup: 'current',
    };

    const result = validateAndPlanRanges(snapshot, [spec(1, 1), spec(2, 3)]);

    expect(result.errors).toEqual([]);
    expect(result.plans).toHaveLength(2);
    expect(result.plans.map((plan) => [plan.start, plan.end, plan.supersedes])).toEqual([
      [0, 0, []],
      [1, 2, [b(1), b(2)]],
    ]);
    expect(result.plans[0].summary).toContain('Archived user messages: m00001');
    expect(result.plans[1].summary).toBe(
      [
        '### Current State',
        '- done',
        '### Key Decisions',
        '- (none)',
        '### Active Constraints',
        '- (none)',
        '### Anchors',
        '- (none)',
        'Archived user messages: (none)',
        'Delegated tasks in range: (none)',
      ].join('\n')
    );
  });

  it('rejects empty batches, empty topic/state and wrong optional array types', () => {
    const snapshot: RangeSnapshot = {
      messages: [msg(1, 'assistant'), msg(2, 'user', { realUser: true })],
      blocks: [],
    };

    expect(validateAndPlanRanges(snapshot, [])).toEqual({
      errors: ['InvalidArguments: ranges must not be empty'],
      plans: [],
    });

    const emptyFields = validateAndPlanRanges(snapshot, [
      spec(1, 1, { topic: '   ', state: ['', '  '] }),
    ]);
    expect(emptyFields.plans).toEqual([]);
    expect(emptyFields.errors).toHaveLength(2);
    expect(emptyFields.errors[0]).toContain('InvalidArguments: topic must not be empty');
    expect(emptyFields.errors[1]).toContain(
      'InvalidArguments: state requires at least one nonempty item'
    );
    expect(
      emptyFields.errors.every((error) => error.startsWith('ranges[0] (m00001..m00001): '))
    ).toBe(true);

    const badOptional = validateAndPlanRanges(snapshot, [
      spec(1, 1, { decisions: 'not-an-array' as unknown as string[] }),
    ]);
    expect(badOptional.plans).toEqual([]);
    expect(badOptional.errors[0]).toContain(
      'InvalidArguments: decisions must be an array of strings'
    );

    const badOptionalItem = validateAndPlanRanges(snapshot, [
      spec(1, 1, { refs: ['ok', 7 as unknown as string] }),
    ]);
    expect(badOptionalItem.plans).toEqual([]);
    expect(badOptionalItem.errors[0]).toContain(
      'InvalidArguments: refs must be an array of strings'
    );

    const nullableOptional = validateAndPlanRanges(snapshot, [
      spec(1, 1, {
        decisions: null as unknown as string[],
        constraints: null as unknown as string[],
        refs: null as unknown as string[],
      }),
    ]);
    expect(nullableOptional.errors).toEqual([]);
    expect(nullableOptional.plans).toHaveLength(1);

    const badTopic = validateAndPlanRanges(snapshot, [
      spec(1, 1, { topic: 42 as unknown as string }),
    ]);
    expect(badTopic.plans).toEqual([]);
    expect(badTopic.errors[0]).toContain('InvalidArguments: topic must not be empty');

    const mixedState = validateAndPlanRanges(snapshot, [
      spec(1, 1, { state: ['ok', 42 as unknown as string] }),
    ]);
    expect(mixedState.plans).toEqual([]);
    expect(mixedState.errors).toHaveLength(1);
    expect(mixedState.errors[0]).toContain('InvalidArguments: state must be an array of strings');

    const nonStringState = validateAndPlanRanges(snapshot, [
      spec(1, 1, { state: [42 as unknown as string] }),
    ]);
    expect(nonStringState.plans).toEqual([]);
    expect(nonStringState.errors).toHaveLength(2);
    expect(nonStringState.errors.join('\n')).toContain(
      'InvalidArguments: state requires at least one nonempty item'
    );
    expect(nonStringState.errors.join('\n')).toContain(
      'InvalidArguments: state must be an array of strings'
    );

    const nonArrayState = validateAndPlanRanges(snapshot, [
      spec(1, 1, { state: null as unknown as string[] }),
    ]);
    expect(nonArrayState.plans).toEqual([]);
    expect(nonArrayState.errors).toHaveLength(1);
    expect(nonArrayState.errors[0]).toContain(
      'InvalidArguments: state requires at least one nonempty item'
    );
  });

  it('rejects null ranges, invalid range entries and non-string refs with safe labels', () => {
    const snapshot: RangeSnapshot = {
      messages: [msg(1, 'assistant')],
      blocks: [],
    };

    expect(validateAndPlanRanges(snapshot, null as unknown as RangeSpec[])).toEqual({
      errors: ['InvalidArguments: ranges must be an array'],
      plans: [],
    });

    const badEntries = validateAndPlanRanges(snapshot, [
      null as unknown as RangeSpec,
      'bad' as unknown as RangeSpec,
    ]);
    expect(badEntries.plans).toEqual([]);
    expect(badEntries.errors).toEqual([
      'ranges[0]: InvalidArguments: range must be an object',
      'ranges[1]: InvalidArguments: range must be an object',
    ]);

    const missingRefs = validateAndPlanRanges(snapshot, [
      { topic: 'phase', state: ['done'] } as unknown as RangeSpec,
    ]);
    expect(missingRefs.plans).toEqual([]);
    expect(missingRefs.errors).toEqual([
      'ranges[0]: InvalidArguments: start_ref must be a string',
      'ranges[0]: InvalidArguments: end_ref must be a string',
    ]);
    expect(missingRefs.errors.join('\n')).not.toContain('undefined');

    const nonStringRefs = validateAndPlanRanges(snapshot, [
      spec(1, 1, {
        start_ref: 42 as unknown as string,
        end_ref: { bad: true } as unknown as string,
      }),
    ]);
    expect(nonStringRefs.plans).toEqual([]);
    expect(nonStringRefs.errors).toEqual([
      'ranges[0]: InvalidArguments: start_ref must be a string',
      'ranges[0]: InvalidArguments: end_ref must be a string',
    ]);
    expect(nonStringRefs.errors.join('\n')).not.toContain('[object Object]');

    const oneNonStringRef = validateAndPlanRanges(snapshot, [
      spec(1, 1, { end_ref: 99 as unknown as string }),
    ]);
    expect(oneNonStringRef.plans).toEqual([]);
    expect(oneNonStringRef.errors).toEqual([
      'ranges[0]: InvalidArguments: end_ref must be a string',
    ]);
  });

  it('rejects ranges covering unpaired tool calls or orphan results', () => {
    const unpairedCall = validateAndPlanRanges(
      {
        messages: [msg(1, 'assistant', { callIds: ['pending'] }), msg(2, 'assistant')],
        blocks: [],
      },
      [spec(1, 1)]
    );
    expect(unpairedCall.plans).toEqual([]);
    expect(unpairedCall.errors).toEqual([
      'ranges[0] (m00001..m00001): range contains unpaired tool call `pending`',
    ]);

    const orphanResult = validateAndPlanRanges(
      {
        messages: [msg(1, 'tool', { resultId: 'orphan' }), msg(2, 'assistant')],
        blocks: [],
      },
      [spec(1, 1)]
    );
    expect(orphanResult.plans).toEqual([]);
    expect(orphanResult.errors).toEqual([
      'ranges[0] (m00001..m00001): range contains orphan tool result `orphan`',
    ]);

    const outside = validateAndPlanRanges(
      {
        messages: [
          msg(1, 'assistant'),
          msg(2, 'assistant', { callIds: ['pending'] }),
          msg(3, 'tool', { resultId: 'orphan' }),
        ],
        blocks: [],
      },
      [spec(1, 1)]
    );
    expect(outside.errors).toEqual([]);
    expect(outside.plans).toHaveLength(1);

    const outsideBefore = validateAndPlanRanges(
      {
        messages: [
          msg(1, 'assistant', { callIds: ['pending'] }),
          msg(2, 'tool', { resultId: 'orphan' }),
          msg(3, 'assistant'),
        ],
        blocks: [],
      },
      [spec(3, 3)]
    );
    expect(outsideBefore.errors).toEqual([]);
    expect(outsideBefore.plans).toHaveLength(1);
  });

  it('reports unknown start and end refs together and rejects reversed ranges', () => {
    const snapshot: RangeSnapshot = {
      messages: [
        msg(1, 'user', { realUser: true }),
        msg(2, 'assistant'),
        msg(3, 'assistant'),
        msg(4, 'user', { realUser: true }),
      ],
      blocks: [],
    };

    const unknown = validateAndPlanRanges(snapshot, [spec('m99999', 'm88888', { topic: '   ' })]);
    expect(unknown.plans).toEqual([]);
    expect(unknown.errors).toHaveLength(3);
    const unknownText = unknown.errors.join('\n');
    expect(unknownText).toContain('InvalidArguments: topic must not be empty');
    expect(unknownText).toContain('unknown start message ref `m99999`');
    expect(unknownText).toContain('unknown end message ref `m88888`');

    const reversed = validateAndPlanRanges(snapshot, [spec(3, 2)]);
    expect(reversed.plans).toEqual([]);
    expect(reversed.errors).toHaveLength(1);
    expect(reversed.errors[0]).toContain('reversed message range');

    const mixedBatch = validateAndPlanRanges(snapshot, [spec('m99999', 'm99999'), spec(1, 2)]);
    expect(mixedBatch.plans).toEqual([]);
    expect(mixedBatch.errors.some((e) => e.includes('unknown start message ref `m99999`'))).toBe(
      true
    );
  });

  it('rejects ranges reaching the current response group and names its first ref', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant'),
      msg(3, 'assistant'),
      msg(4, 'assistant', { group: 'current' }),
      msg(5, 'tool'),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [],
      currentGroup: 'current',
    };

    const result = validateAndPlanRanges(snapshot, [spec(2, 4)]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain(
      'range end m00004 reaches the current response group; it must end before m00004'
    );
  });

  it('rejects compressing the latest real user message but allows synthetic user messages', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant', { callIds: ['c1'] }),
      msg(3, 'tool', { resultId: 'c1' }),
      msg(4, 'user', { realUser: true }),
      msg(5, 'assistant', { group: 'current' }),
    ];
    const result = validateAndPlanRanges({ messages, blocks: [], currentGroup: 'current' }, [
      spec(2, 4),
    ]);
    expect(result.plans).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('the latest real user message cannot be compressed');

    const synthetic = validateAndPlanRanges(
      {
        messages: [
          msg(1, 'assistant'),
          msg(2, 'user', { realUser: false }),
          msg(3, 'user', { realUser: true }),
        ],
        blocks: [],
      },
      [spec(1, 2)]
    );
    expect(synthetic.errors).toEqual([]);
    expect(synthetic.plans[0]).toMatchObject({ start: 0, end: 1 });
  });

  it('rejects a split tool pair and suggests completed refs without committing', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant', { group: 'g1', callIds: ['c1'] }),
      msg(3, 'tool', { resultId: 'c1' }),
      msg(4, 'user', { realUser: true }),
      msg(5, 'assistant', { group: 'current' }),
    ];

    const result = validateAndPlanRanges({ messages, blocks: [], currentGroup: 'current' }, [
      spec(2, 2),
    ]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toBe(
      'ranges[0] (m00002..m00002): range splits a tool pair; suggested start_ref=m00002 end_ref=m00003'
    );
    expect(result.errors[0]).not.toContain('requires m');
  });

  it('rejects a split response group and suggests the full group', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant', { group: 'g1' }),
      msg(3, 'assistant', { group: 'g1' }),
      msg(4, 'user', { realUser: true }),
      msg(5, 'assistant', { group: 'current' }),
    ];

    const result = validateAndPlanRanges({ messages, blocks: [], currentGroup: 'current' }, [
      spec(2, 2),
    ]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toBe(
      'ranges[0] (m00002..m00002): range splits a response group; suggested start_ref=m00002 end_ref=m00003'
    );
  });

  it('suggests the single full multi-layer fixpoint without intermediate endpoints', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant', { group: 'g1', callIds: ['c1'] }),
      msg(3, 'tool', { resultId: 'c1' }),
      msg(4, 'assistant', { group: 'g2', callIds: ['c2'] }),
      msg(5, 'assistant', { group: 'g2' }),
      msg(6, 'tool', { resultId: 'c2' }),
      msg(7, 'assistant', { callIds: ['c3'] }),
      msg(8, 'tool', { resultId: 'c3' }),
      msg(9, 'user', { realUser: true }),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [{ id: b(1), start_ref: m(6), end_ref: m(7) }],
    };

    const result = validateAndPlanRanges(snapshot, [spec(5, 5)]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toEqual([
      'ranges[0] (m00005..m00005): range splits a response group; suggested start_ref=m00004 end_ref=m00008',
    ]);
  });

  it('rejects partially covered active blocks and suggests full coverage', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant'),
      msg(3, 'assistant'),
      msg(4, 'user', { realUser: true }),
      msg(5, 'assistant', { group: 'current' }),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [{ id: b(1), start_ref: m(2), end_ref: m(3) }],
      currentGroup: 'current',
    };

    const result = validateAndPlanRanges(snapshot, [spec(3, 3)]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toBe(
      'ranges[0] (m00003..m00003): active summary b00001 (m00002..m00003) is only partially covered; cover it completely or exclude it completely; suggested start_ref=m00002 end_ref=m00003'
    );
  });

  it('reports overlaps on every resolved range even when a range has other errors', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant'),
      msg(3, 'assistant'),
      msg(4, 'user', { realUser: true }),
      msg(5, 'assistant', { group: 'current' }),
    ];

    const result = validateAndPlanRanges({ messages, blocks: [], currentGroup: 'current' }, [
      spec(1, 2, { topic: ' ' }),
      spec(2, 3),
    ]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toHaveLength(3);
    const joined = result.errors.join('\n');
    expect(joined).toContain('InvalidArguments: topic must not be empty');
    expect(joined).toContain('ranges[0] (m00001..m00002): overlapping ranges[1]');
    expect(joined).toContain('ranges[1] (m00002..m00003): overlapping ranges[0]');
  });

  it('collects every hard-boundary problem in one range and never emits crossing refs', () => {
    const messages: RangeMessage[] = [
      msg(1, 'assistant'),
      msg(2, 'assistant'),
      msg(3, 'assistant'),
      msg(4, 'user', { realUser: true }),
      msg(5, 'assistant', { group: 'g2', callIds: ['c2'] }),
      msg(6, 'tool', { resultId: 'c2', group: 'g2' }),
      msg(7, 'assistant', { group: 'current' }),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [{ id: b(1), start_ref: m(1), end_ref: m(2) }],
      currentGroup: 'current',
    };

    const result = validateAndPlanRanges(snapshot, [spec(2, 5)]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toHaveLength(4);
    const joined = result.errors.join('\n');
    expect(joined).toContain('the latest real user message cannot be compressed');
    expect(joined).toContain('range splits a tool pair');
    expect(joined).toContain(
      '; completing outward would cross the compression boundary; narrow the range so it does not intersect the tool pair, response group or active summary'
    );
    expect(joined).toContain('range splits a response group');
    expect(joined).toContain(
      'active summary b00001 (m00001..m00002) is only partially covered; cover it completely or exclude it completely'
    );
    expect(joined).not.toContain('suggested start_ref');
    expect(joined).not.toContain('requires m');
    expect(joined).not.toContain('m00002..m00006');
    expect(joined).not.toContain('m00005..m00006');
  });

  it('treats a completion crossing the current group as a boundary crossing without endpoints', () => {
    const messages: RangeMessage[] = [
      msg(1, 'assistant', { callIds: ['c1'] }),
      msg(2, 'assistant', { group: 'cur' }),
      msg(3, 'tool', { resultId: 'c1' }),
    ];

    const result = validateAndPlanRanges({ messages, blocks: [], currentGroup: 'cur' }, [
      spec(1, 1),
    ]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toEqual([
      'ranges[0] (m00001..m00001): range splits a tool pair; completing outward would cross the compression boundary; narrow the range so it does not intersect the tool pair, response group or active summary',
    ]);
    expect(result.errors[0]).not.toContain('requires m');
  });

  it('suppresses completion refs when outward expansion reaches an unpaired call', () => {
    const messages: RangeMessage[] = [
      msg(1, 'assistant'),
      msg(2, 'assistant', { callIds: ['pending'] }),
      msg(3, 'assistant'),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [{ id: b(1), start_ref: m(2), end_ref: m(3) }],
    };

    const result = validateAndPlanRanges(snapshot, [spec(3, 3)]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toEqual([
      'ranges[0] (m00003..m00003): active summary b00001 (m00002..m00003) is only partially covered; cover it completely or exclude it completely; completing outward would cross the compression boundary; narrow the range so it does not intersect the tool pair, response group or active summary',
    ]);
    expect(result.errors[0]).not.toContain('suggested start_ref');
  });

  it('warns when a completion suggestion overlaps another requested range', () => {
    const messages: RangeMessage[] = [
      msg(1, 'user', { realUser: true }),
      msg(2, 'assistant'),
      msg(3, 'assistant'),
      msg(4, 'assistant'),
      msg(5, 'user', { realUser: true }),
      msg(6, 'assistant', { group: 'current' }),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [{ id: b(1), start_ref: m(3), end_ref: m(4) }],
      currentGroup: 'current',
    };

    const result = validateAndPlanRanges(snapshot, [spec(3, 3), spec(4, 4)]);

    expect(result.plans).toEqual([]);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toContain('suggested start_ref=m00003 end_ref=m00004');
    expect(result.errors[0]).toContain(
      '(the suggestion overlaps ranges[1]; merge the ranges or shrink them)'
    );
    expect(result.errors[1]).toContain(
      '(the suggestion overlaps ranges[0]; merge the ranges or shrink them)'
    );
    expect(result.errors.join('\n')).not.toContain('overlapping ranges[');
    expect(result.errors.join('\n')).not.toContain('requires m');
  });

  it('handles empty and boundary snapshots', () => {
    const empty = validateAndPlanRanges({ messages: [], blocks: [] }, [spec(1, 1)]);
    expect(empty.plans).toEqual([]);
    expect(empty.errors).toEqual([
      'ranges[0] (m00001..m00001): unknown start message ref `m00001`',
      'ranges[0] (m00001..m00001): unknown end message ref `m00001`',
    ]);

    const latestAtZero = validateAndPlanRanges(
      { messages: [msg(1, 'user', { realUser: true })], blocks: [] },
      [spec(1, 1)]
    );
    expect(latestAtZero.errors).toEqual([
      'ranges[0] (m00001..m00001): the latest real user message cannot be compressed',
    ]);

    const groupAtZero = validateAndPlanRanges(
      { messages: [msg(1, 'assistant', { group: 'cur' })], blocks: [], currentGroup: 'cur' },
      [spec(1, 1)]
    );
    expect(groupAtZero.errors).toEqual([
      'ranges[0] (m00001..m00001): range end m00001 reaches the current response group; it must end before m00001',
    ]);
  });

  it('reports duplicate message refs and missing message refs', () => {
    const duplicate = validateAndPlanRanges(
      { messages: [msg(1, 'assistant'), { ref: m(1), role: 'assistant' }], blocks: [] },
      [spec(1, 1)]
    );
    expect(duplicate.plans).toEqual([]);
    expect(duplicate.errors).toEqual(['ValidationFailed: duplicate message ref `m00001`']);

    const missingRef = validateAndPlanRanges(
      {
        messages: [{ ref: '' as MessageRef, role: 'assistant' }, msg(2, 'assistant')],
        blocks: [],
      },
      [spec(2, 2)]
    );
    expect(missingRef.plans).toEqual([]);
    expect(missingRef.errors).toEqual([
      'InvalidSnapshot: message at index 0 is missing a string ref',
    ]);

    const nullMessage = validateAndPlanRanges(
      {
        messages: [
          msg(1, 'user', { realUser: true }),
          null as unknown as RangeMessage,
          msg(2, 'assistant', { group: 'cur' }),
        ],
        blocks: [],
        currentGroup: 'cur',
      },
      [spec(1, 2)]
    );
    expect(nullMessage.plans).toEqual([]);
    expect(nullMessage.errors).toContain(
      'InvalidSnapshot: message at index 1 is missing a string ref'
    );
  });

  it('reports malformed blocks and duplicate tool call ids without throwing', () => {
    const messages: RangeMessage[] = [
      msg(1, 'assistant', { callIds: ['dup'] }),
      msg(2, 'assistant', { callIds: ['dup'] }),
      msg(3, 'user', { realUser: true }),
    ];
    const snapshot: RangeSnapshot = {
      messages,
      blocks: [{ id: b(1), start_ref: 'm99999', end_ref: 'm99999' }],
      currentGroup: 'missing',
    };

    const result = validateAndPlanRanges(snapshot, [spec(1, 2)]);

    expect(result.plans).toEqual([]);
    const joined = result.errors.join('\n');
    expect(joined).toContain('duplicate tool use for tool call id `dup`');
    expect(joined).toContain('active summary b00001 references unknown start message ref `m99999`');

    const malformedBlocks = validateAndPlanRanges(
      {
        messages: [msg(1, 'assistant'), msg(2, 'assistant')],
        blocks: [
          null as unknown as ActiveRange,
          'bad' as unknown as ActiveRange,
          { id: b(1), start_ref: m(2), end_ref: m(1) },
        ],
      },
      [spec(1, 1)]
    );
    expect(malformedBlocks.plans).toEqual([]);
    expect(malformedBlocks.errors.join('\n')).toContain(
      'InvalidSnapshot: active summary block must be an object'
    );
    expect(malformedBlocks.errors.join('\n')).toContain(
      'InvalidRange: active summary b00001 has a reversed range `m00002`..`m00001`'
    );

    const broken = validateAndPlanRanges(
      {
        messages: null as unknown as RangeMessage[],
        blocks: null as unknown as ActiveRange[],
      },
      [spec(1, 1)]
    );
    expect(broken.plans).toEqual([]);
    expect(broken.errors.length).toBeGreaterThan(0);

    const nullSnapshot = validateAndPlanRanges(null as unknown as RangeSnapshot, [spec(1, 1)]);
    expect(nullSnapshot.plans).toEqual([]);
    expect(nullSnapshot.errors.join('\n')).toContain('InvalidSnapshot: messages must be an array');
    expect(nullSnapshot.errors.join('\n')).toContain('InvalidSnapshot: blocks must be an array');

    const duplicateResult = validateAndPlanRanges(
      {
        messages: [msg(1, 'tool', { resultId: 'r1' }), msg(2, 'tool', { resultId: 'r1' })],
        blocks: [],
      },
      [spec(1, 1)]
    );
    expect(duplicateResult.plans).toEqual([]);
    expect(duplicateResult.errors).toEqual([
      'duplicate tool result for tool call id `r1`',
      'ranges[0] (m00001..m00001): range contains orphan tool result `r1`',
    ]);
  });
});
