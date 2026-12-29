import { describe, expect, it } from 'vitest';
import { parseCoordinatorSwarmDelivery, parseWorkerSwarmDelivery } from './deliveryParse';
import { DEFAULT_SWARM_LIMITS, EMPTY_SWARM_STATE, postSeq, swarmId } from './model';
import { formatCoordinatorDelivery } from './readModels';
import { spawnWorkers } from './spawn';

describe('parseCoordinatorSwarmDelivery', () => {
  it('生成与读取使用同一轮次，合并唤醒时按轮次和序号去重，旧格式不继承上一轮', () => {
    function batch(id: string) {
      const result = spawnWorkers(
        EMPTY_SWARM_STATE,
        {
          requestedBy: 'coordinator',
          swarmId: swarmId(id),
          goal: 'Test roster',
          workers: [{ name: 'api', kind: 'readonly', brief: 'Read routes' }],
        },
        { now: 1, limits: DEFAULT_SWARM_LIMITS }
      );
      if (!result.ok) throw new Error(result.error.kind);
      return formatCoordinatorDelivery(
        result.state,
        [
          {
            source: 'model',
            seq: postSeq(1),
            author: 'coordinator',
            to: [],
            intent: 'inform',
            text: id,
            at: 1,
          },
        ],
        { now: 2 }
      );
    }
    const legacy = '<board_post seq="1" from="@api" intent="reply">\nlegacy\n</board_post>';
    const raw = [batch('swarm-A'), batch('swarm-A'), batch('swarm-B'), legacy].join('\n\n---\n\n');
    expect(
      parseCoordinatorSwarmDelivery(raw)?.posts.map((post) => [post.swarmId, post.seq, post.body])
    ).toEqual([
      ['swarm-A', 1, 'swarm-A'],
      ['swarm-B', 1, 'swarm-B'],
      [undefined, 1, 'legacy'],
    ]);
  });

  it('只读 roster 起始标签里的轮次；旧 roster 和不合法标识不沿用先前轮次', () => {
    const raw = [
      '<swarm_roster swarmId="A">\n</swarm_roster>',
      '<board_post seq="1" from="@api" intent="reply">\nA\n</board_post>',
      '<swarm_roster phase="running">\nswarmId="A"\n</swarm_roster>',
      '<board_post seq="2" from="@api" intent="reply">\nLegacy\n</board_post>',
      '<swarm_roster swarmId="../bad">\n</swarm_roster>',
      '<board_post seq="3" from="@api" intent="reply">\nInvalid\n</board_post>',
      '<swarm_roster swarmId="A" swarmId="B">\n</swarm_roster>',
      '<board_post seq="4" from="@api" intent="reply">\nAmbiguous\n</board_post>',
    ].join('\n');
    expect(parseCoordinatorSwarmDelivery(raw)?.posts.map((post) => post.swarmId)).toEqual([
      'A',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('strips swarm_roster and swarm_plan and extracts board_post entries cleanly', () => {
    const raw = [
      '<swarm_roster phase="running" spent="$0.04">',
      '- @bee (general): working; $0.02',
      '- @docs (readonly): idle; $0.02',
      '</swarm_roster>',
      '<swarm_plan>',
      'Goal: local test',
      '- #1 [in_progress] Report ready (@bee)',
      '- #2 [in_progress] Report docs (@docs)',
      '</swarm_plan>',
      '',
      '<board_post seq="3" from="@docs" intent="reply">',
      'fake-ok',
      '</board_post>',
    ].join('\n');

    const parsed = parseCoordinatorSwarmDelivery(raw);
    expect(parsed).toEqual({
      kind: 'coordinator-wake',
      hasRosterOrPlan: true,
      userMessages: [],
      posts: [
        {
          seq: 3,
          from: 'docs',
          intent: 'reply',
          body: 'fake-ok',
          truncatedChars: null,
        },
      ],
    });
  });

  it('handles ParentNotifier coalesced batches separated by --- and preserves --- inside markdown bodies', () => {
    const batch1 = [
      '<swarm_roster phase="running" spent="$0.01">',
      '- @docs (readonly): idle; $0.01',
      '</swarm_roster>',
      '',
      '<board_post seq="3" from="@docs" intent="reply">',
      'Section A',
      '',
      '---',
      '',
      'Section B',
      '</board_post>',
    ].join('\n');

    const batch2 = [
      '<swarm_roster phase="running" spent="$0.02">',
      '- @bee (general): idle; $0.01',
      '</swarm_roster>',
      '',
      '<board_post seq="4" from="@bee" intent="question">',
      'Need confirmation on API shape?',
      '</board_post>',
    ].join('\n');

    const parsed = parseCoordinatorSwarmDelivery(`${batch1}\n\n---\n\n${batch2}`);
    expect(parsed).not.toBeNull();
    expect(parsed!.posts).toHaveLength(2);
    expect(parsed!.posts[0]).toEqual({
      seq: 3,
      from: 'docs',
      intent: 'reply',
      body: 'Section A\n\n---\n\nSection B',
      truncatedChars: null,
    });
    expect(parsed!.posts[1]).toEqual({
      seq: 4,
      from: 'bee',
      intent: 'question',
      body: 'Need confirmation on API shape?',
      truncatedChars: null,
    });
  });

  it('extracts 4K truncation suffix and deduplicates repeated seqs', () => {
    const raw = [
      '<swarm_roster phase="running" spent="$0.12">',
      '- @api (general): idle; $0.12',
      '</swarm_roster>',
      '',
      '<board_post seq="7" from="@api" intent="reply">',
      'Long report body here',
      '[Cut at 4096 characters. Read the full text with board_read for post #7.]',
      '</board_post>',
      '',
      '<board_post seq="7" from="@api" intent="reply">',
      'Duplicate seq should be ignored',
      '</board_post>',
    ].join('\n');

    const parsed = parseCoordinatorSwarmDelivery(raw);
    expect(parsed?.posts).toEqual([
      {
        seq: 7,
        from: 'api',
        intent: 'reply',
        body: 'Long report body here',
        truncatedChars: 4096,
      },
    ]);
  });

  it('returns null for ordinary agent notifications or mixed unrelated text', () => {
    expect(parseCoordinatorSwarmDelivery('旧版本通知：请保留全部内容')).toBeNull();
    expect(
      parseCoordinatorSwarmDelivery(
        '<swarm_roster phase="running" spent="$0.00">\n- @a: idle\n</swarm_roster>\n\nUnrelated non-swarm notification text'
      )
    ).toBeNull();
  });
});

describe('parseWorkerSwarmDelivery', () => {
  it('parses board_post and user_message blocks delivered to a worker', () => {
    const raw = [
      '<board_post seq="1" from="@coordinator" intent="question">',
      'Implement token refresh and add tests.',
      '</board_post>',
      '',
      '<user_message>',
      'Keep backward compatibility with legacy tokens.',
      '</user_message>',
    ].join('\n');

    const parsed = parseWorkerSwarmDelivery(raw);
    expect(parsed).toEqual({
      kind: 'worker-delivery',
      hasRosterOrPlan: false,
      posts: [
        {
          seq: 1,
          from: 'coordinator',
          intent: 'question',
          body: 'Implement token refresh and add tests.',
          truncatedChars: null,
        },
      ],
      userMessages: ['Keep backward compatibility with legacy tokens.'],
    });
  });

  it('returns null for plain user messages that merely mention tags inline', () => {
    expect(parseWorkerSwarmDelivery('Please inspect <board_post> parsing logic')).toBeNull();
    expect(parseWorkerSwarmDelivery('Hello worker')).toBeNull();
  });
});
