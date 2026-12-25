import type { ProjectedMessage } from '@shared/types/agent';
import { describe, expect, it } from 'vitest';
import { buildTimeline, foldTimeline, type TimelineItem } from './timeline';

const A = 'c1a2b3c4-0000-4000-8000-00000000000a';
const B = 'c1a2b3c4-0000-4000-8000-00000000000b';
const user = (text: string): ProjectedMessage => ({
  role: 'user',
  content: [{ type: 'text', text }],
});
const text = (value: string): ProjectedMessage => ({
  role: 'assistant',
  stopReason: 'stop',
  content: [{ type: 'text', text: value }],
});
const call = (...entries: [string, Record<string, unknown>, string?][]): ProjectedMessage => ({
  role: 'assistant',
  stopReason: 'toolUse',
  content: entries.map(([id, args, name = 'subagent']) => ({
    type: 'toolCall' as const,
    id,
    name,
    arguments: args,
  })),
});
const result = (
  id: string,
  value: string,
  opts: { isError?: boolean; name?: string } = {}
): ProjectedMessage => ({
  role: 'toolResult',
  toolCallId: id,
  toolName: opts.name ?? 'subagent',
  isError: opts.isError ?? false,
  content: [{ type: 'text', text: value }],
});
const json = (value: unknown) => JSON.stringify(value);
const spawn = { operation: 'spawn', description: '甲', prompt: '做甲' };
const spawnReceipt = (agentId = A, runId = 'r1') =>
  json({ agentId, runId, mode: 'task', status: 'running' });
const sendReceipt = (agentId = A, runId = 'r2') =>
  json({ agentId, runId, delivery: 'steer', status: 'running' });
const run = (over: Record<string, unknown> = {}) => ({
  owner: { ownerId: 'c', projectId: 'p', kind: 'chatSession' },
  agentId: A,
  runId: 'r1',
  mode: 'task',
  status: 'succeeded',
  createdAt: 1000,
  startedAt: 2000,
  finishedAt: 14000,
  ...over,
});
const waitReceipt = (runs: unknown[]) => json({ runs, timedOut: false, interrupted: false });
const waitCall = (runIds = ['r1']) => call(['w1', { operation: 'wait', runIds, until: 'all' }]);
const waitRes = (runs: unknown[]) => result('w1', waitReceipt(runs));
const reportCall = (runId = 'r1') => call(['q1', { operation: 'report', runId }]);
const reportRes = (runOver: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  result('q1', json({ run: run(runOver), ...extra }));
const fold = (
  messages: ProjectedMessage[],
  running = false,
  options?: Parameters<typeof foldTimeline>[3]
) => {
  const raw = buildTimeline(messages, running);
  return {
    rawTools: raw.filter((i) => i.kind === 'tool'),
    folded: foldTimeline(raw, running, new Set(), options),
  };
};
const delOf = (item: TimelineItem | undefined) =>
  item?.kind === 'tool' ? item.delegation : undefined;
const toolsOf = (items: TimelineItem[]) => items.filter((i) => i.kind === 'tool');
const spawnBase = () => [user('派活'), call(['s1', spawn]), result('s1', spawnReceipt())];
describe('foldTimeline 子代理 delegation 投影', () => {
  it('保留超时、中断及字段异常的等待行，不把部分结果误当成功', () => {
    for (const flags of [
      { timedOut: true },
      { interrupted: true },
      { timedOut: 'no' },
      { ok: false },
    ]) {
      const { folded, rawTools } = fold([
        ...spawnBase(),
        waitCall(),
        result('w1', json({ runs: [run()], ...flags })),
      ]);
      expect(folded.at(-1)).toBe(rawTools[1]);
      expect(delOf(folded[1])?.branches[0].status).toBe('running');
    }
  });

  it('同一 Run 上的 steer 采用附带的 wait 耗时，保留原角色和模型', () => {
    const { folded } = fold([
      user('派活'),
      call(['s1', { ...spawn, agent_type: 'tester' }]),
      result(
        's1',
        json({ agentId: A, runId: 'r1', status: 'running', selection: { model: 'P/test' } })
      ),
      call(['s2', { operation: 'send', agentId: A, message: '继续', wait: true }]),
      result(
        's2',
        json({
          agentId: A,
          runId: 'r1',
          status: 'running',
          delivery: 'steer',
          report: { runs: [run()] },
        })
      ),
    ]);
    expect(delOf(folded[1])?.branches).toMatchObject([
      {
        status: 'succeeded',
        operation: 'send',
        durationMs: 12000,
        model: 'P/test',
        role: 'tester',
      },
    ]);
  });
  it('连续并行 spawn 合并为首行 tool，沿用首 key', () => {
    const { rawTools, folded } = fold(
      [
        user('并行派活'),
        call(['s1', spawn], ['s2', spawn]),
        result('s1', spawnReceipt(A, 'r1')),
        result('s2', spawnReceipt(B, 'r2')),
      ],
      true
    );
    expect(rawTools).toHaveLength(2);
    expect(rawTools.every((i) => !delOf(i))).toBe(true);
    expect(folded.map((i) => i.kind)).toEqual(['user', 'tool']);
    expect(folded[1].key).toBe(rawTools[0].key);
    expect(delOf(folded[1])).toMatchObject({
      branches: [
        { key: rawTools[0].key, operation: 'spawn', agentId: A, runId: 'r1', status: 'running' },
        { key: rawTools[1].key, operation: 'spawn', agentId: B, runId: 'r2', status: 'running' },
      ],
      turnRunning: true,
      hasFollowingText: false,
    });
    expect(delOf(folded[1])?.rows).toEqual(rawTools);
  });
  it('send 作为独立分支', () => {
    const { rawTools, folded } = fold([
      ...spawnBase(),
      call(['d1', { operation: 'send', agentId: A, message: '继续' }]),
      result('d1', sendReceipt()),
    ]);
    expect(folded.map((i) => i.kind)).toEqual(['user', 'tool']);
    expect(delOf(folded[1])).toMatchObject({
      branches: [
        { key: rawTools[0].key, operation: 'spawn', agentId: A, runId: 'r1', status: 'running' },
        { key: rawTools[1].key, operation: 'send', agentId: A, runId: 'r2', status: 'running' },
      ],
    });
    expect(delOf(folded[1])?.rows).toEqual(rawTools);
  });
  it('wait 多 run 吸收状态耗时，report 吸收 text', () => {
    const { rawTools, folded } = fold([
      user('并行派活'),
      call(['s1', spawn], ['s2', spawn]),
      result('s1', spawnReceipt(A, 'r1')),
      result('s2', spawnReceipt(B, 'r2')),
      waitCall(['r1', 'r2']),
      waitRes([
        run({ agentId: A, runId: 'r1', status: 'succeeded', startedAt: 2000, finishedAt: 14000 }),
        run({ agentId: B, runId: 'r2', status: 'failed', startedAt: 1000, finishedAt: 4000 }),
      ]),
      reportCall('r1'),
      reportRes(
        { agentId: A, runId: 'r1', status: 'succeeded', startedAt: 2000, finishedAt: 14000 },
        { text: '甲的结论' }
      ),
    ]);
    expect(rawTools).toHaveLength(4);
    expect(folded.map((i) => i.kind)).toEqual(['user', 'tool']);
    expect(delOf(folded[1])?.branches).toMatchObject([
      {
        key: rawTools[0].key,
        operation: 'spawn',
        agentId: A,
        runId: 'r1',
        status: 'succeeded',
        durationMs: 12000,
        text: '甲的结论',
      },
      {
        key: rawTools[1].key,
        operation: 'spawn',
        agentId: B,
        runId: 'r2',
        status: 'failed',
        durationMs: 3000,
      },
    ]);
    expect(delOf(folded[1])?.rows).toEqual(rawTools);
  });
  it('正文打断连续两次 spawn，不合并', () => {
    const { rawTools, folded } = fold([
      ...spawnBase(),
      text('中间说明'),
      call(['s2', spawn]),
      result('s2', spawnReceipt(B, 'r2')),
    ]);
    expect(folded.map((i) => i.kind)).toEqual(['user', 'tool', 'text', 'tool']);
    expect(delOf(folded[1])?.branches).toMatchObject([
      { key: rawTools[0].key, operation: 'spawn', agentId: A, runId: 'r1', status: 'running' },
    ]);
    expect(delOf(folded[3])?.branches).toMatchObject([
      { key: rawTools[1].key, operation: 'spawn', agentId: B, runId: 'r2', status: 'running' },
    ]);
  });
  it('无正文但换 user 时两次 spawn 不合并', () => {
    const { folded } = fold([
      ...spawnBase(),
      user('第二轮'),
      call(['s2', spawn]),
      result('s2', spawnReceipt(B, 'r2')),
    ]);
    expect(folded.map((i) => i.kind)).toEqual(['user', 'tool', 'user', 'tool']);
    expect(delOf(folded[1])?.branches).toHaveLength(1);
    expect(delOf(folded[3])?.branches).toHaveLength(1);
  });
  it('正文或 user 分隔时不吸收 wait/report', () => {
    for (const [kind, separator] of [
      ['text', text('说明')],
      ['user', user('继续')],
    ] as const) {
      const { folded } = fold([
        ...spawnBase(),
        separator,
        waitCall(),
        waitRes([run()]),
        reportCall(),
        reportRes({}, { text: '结论' }),
      ]);
      expect(folded.map((i) => i.kind)).toEqual(['user', 'tool', kind, 'tool', 'tool']);
      expect(delOf(folded[1])?.branches).toMatchObject([
        { operation: 'spawn', agentId: A, runId: 'r1', status: 'running' },
      ]);
      expect(delOf(folded[1])?.branches).toHaveLength(1);
      expect(delOf(folded[3])).toBeUndefined();
      expect(delOf(folded[4])).toBeUndefined();
    }
  });
  it('单分支仍产出 delegation，直连只看 branches.length', () => {
    const { rawTools, folded } = fold([...spawnBase(), text('完成')]);
    expect(folded.map((i) => i.kind)).toEqual(['user', 'tool', 'text']);
    expect(delOf(folded[1])?.branches).toMatchObject([
      { key: rawTools[0].key, operation: 'spawn', agentId: A, runId: 'r1', status: 'running' },
    ]);
    expect(delOf(folded[1])?.branches).toHaveLength(1);
    expect(delOf(folded[1])?.rows).toEqual(rawTools);
    expect(delOf(folded[1])?.hasFollowingText).toBe(true);
  });
  it('附带后台任务或系统提醒的 spawn 仍渲染为委派卡并保留 notices', () => {
    const { folded } = fold([
      user('复核'),
      call(['s1', { ...spawn, name: 'removal-crosscheck', description: '只读复核' }]),
      result(
        's1',
        `<background-task-update>\nCommand finished.\n</background-task-update>\n\n${spawnReceipt(A, 'r1')}`
      ),
    ]);
    expect(folded.map((i) => i.kind)).toEqual(['user', 'tool']);
    expect(delOf(folded[1])?.branches).toMatchObject([
      { operation: 'spawn', agentId: A, runId: 'r1', status: 'running' },
    ]);
    const tool = folded[1];
    expect(tool.kind === 'tool' ? tool.notices : undefined).toEqual([
      { tag: 'background-task-update', text: 'Command finished.' },
    ]);
  });
  it('兄弟节点的 agent-notification 不重置 turnRunning，且其后的正文可标记 hasFollowingText', () => {
    const notice = user(
      [
        '<agent-notification>',
        `Subagent "甲" (agentId ${A}, runId r1) succeeded after 3s.`,
        '## Results',
        '已完成 A。',
        '<usage>subagent_tokens: 100\ntool_uses: 1\nduration_ms: 3000</usage>',
        '</agent-notification>',
      ].join('\n')
    );
    const { folded: whileThinking } = fold(
      [
        user('并行派活'),
        call(['s1', spawn], ['s2', spawn]),
        result('s1', spawnReceipt(A, 'r1')),
        result('s2', spawnReceipt(B, 'r2')),
        notice,
      ],
      true
    );
    expect(delOf(whileThinking[1])).toMatchObject({
      turnRunning: true,
      hasFollowingText: false,
    });
    const { folded: afterProse } = fold(
      [
        user('并行派活'),
        call(['s1', spawn], ['s2', spawn]),
        result('s1', spawnReceipt(A, 'r1')),
        result('s2', spawnReceipt(B, 'r2')),
        notice,
        text('我来接着改。'),
      ],
      true
    );
    expect(delOf(afterProse[1])).toMatchObject({
      turnRunning: true,
      hasFollowingText: true,
    });
  });
  it('执行中的阻塞 spawn(wait:true) 在回执到达前即展示为运行中的委派分支', () => {
    const { folded } = fold(
      [
        user('复核'),
        call([
          's1',
          {
            operation: 'spawn',
            name: 'removal-crosscheck',
            description: '只读复核',
            prompt: '检查边界',
            wait: true,
            model: 'm/auto/deepseek-v4.1-flash',
          },
        ]),
      ],
      true
    );
    expect(folded.map((i) => i.kind)).toEqual(['user', 'tool']);
    expect(delOf(folded[1])?.branches).toMatchObject([
      {
        operation: 'spawn',
        status: 'running',
        title: 'removal-crosscheck · 只读复核',
        task: '检查边界',
        model: 'm/auto/deepseek-v4.1-flash',
      },
    ]);
  });
  describe('保守回退', () => {
    const expectSpawnKept = (messages: ProjectedMessage[]) => {
      const { rawTools, folded } = fold(messages, false, { compact: true });
      const tools = toolsOf(folded);
      expect(tools.map((i) => i.key)).toEqual(rawTools.map((i) => i.key));
      expect(delOf(tools[0])?.branches).toMatchObject([
        { key: rawTools[0].key, operation: 'spawn', agentId: A, runId: 'r1', status: 'running' },
      ]);
      expect(delOf(tools[0])?.branches).toHaveLength(1);
      for (const tool of tools.slice(1)) expect(delOf(tool)).toBeUndefined();
    };
    it('合法派发后的解析失败或无关行原样回退', () => {
      expectSpawnKept([...spawnBase(), waitCall(), result('w1', 'not-json')]);
      expectSpawnKept([
        ...spawnBase(),
        call(['m1', { operation: 'message', to: 'unknown', text: '顺带说一句' }]),
        result('m1', '(delivered to coworker "unknown" — async)'),
      ]);
      expectSpawnKept([
        ...spawnBase(),
        call(['r1', { path: 'a.ts' }, 'read']),
        result('r1', 'ok', { name: 'read' }),
      ]);
    });
    it('合法派发后的目标不一致或混合外批次回退', () => {
      expectSpawnKept([
        ...spawnBase(),
        reportCall('run-other'),
        reportRes({ runId: 'run-other' }, { text: '别处结论' }),
      ]);
      expectSpawnKept([
        ...spawnBase(),
        waitCall(['r1', 'run-outside']),
        waitRes([run(), run({ agentId: B, runId: 'run-outside' })]),
      ]);
    });
    it('合法派发后的工具报错或错误输出回退', () => {
      expectSpawnKept([
        ...spawnBase(),
        waitCall(),
        result('w1', waitReceipt([run()]), { isError: true }),
      ]);
      expectSpawnKept([
        ...spawnBase(),
        reportCall(),
        reportRes({ status: 'failed' }, { error: 'boom' }),
      ]);
    });
    it('wait 请求与回执身份相悖保守回退', () => {
      expectSpawnKept([...spawnBase(), waitCall(), waitRes([run({ runId: 'r2' })])]);
      expectSpawnKept([...spawnBase(), waitCall(), waitRes([run({ agentId: B, runId: 'r1' })])]);
    });
    it('无派发或独立 list/stop/dismiss 原样回退', () => {
      const cases: ProjectedMessage[][] = [
        [user('派活'), call(['s1', spawn]), result('s1', 'not-json')],
        [user('等'), waitCall(), waitRes([run()])],
        [user('读'), reportCall(), reportRes({}, { text: '结论' })],
        [
          user('列'),
          call(['l1', { operation: 'list' }]),
          result(
            'l1',
            json({ agents: [{ agentId: A, mode: 'task', status: 'ready', latestRun: run() }] })
          ),
        ],
        [
          user('停'),
          call(['t1', { operation: 'stop', runId: 'r1' }]),
          result('t1', json({ agentId: A, runId: 'r1', status: 'cancelled' })),
        ],
        [
          user('解'),
          call(['d1', { operation: 'dismiss', agentId: A }]),
          result('d1', json({ agentId: A })),
        ],
      ];
      for (const messages of cases) {
        const { rawTools, folded } = fold(messages, false, { compact: true });
        const tools = toolsOf(folded);
        expect(tools.map((i) => i.key)).toEqual(rawTools.map((i) => i.key));
        expect(tools.every((i) => !delOf(i))).toBe(true);
      }
    });
  });
});
