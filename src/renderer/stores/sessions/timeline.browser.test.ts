import type { ProjectedMessage } from '@shared/types/agent';
import { describe, expect, it } from 'vitest';
import { buildTimeline, foldTimeline, type TimelineItem } from './timeline';

const messages: ProjectedMessage[] = [
  { role: 'user', content: [{ type: 'text', text: '登录' }] },
  {
    role: 'assistant',
    content: [
      {
        type: 'toolCall',
        id: 'n',
        name: 'browser_navigate',
        arguments: { url: 'https://example.com/login', description: '进入登录页' },
      },
    ],
  },
  {
    role: 'toolResult',
    toolCallId: 'n',
    toolName: 'browser_navigate',
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          tabId: 'tab-a',
          observation: 'Appeared: - textbox "密码" [ref=e1] [kind=fill]',
        }),
      },
    ],
  },
  {
    role: 'assistant',
    content: [
      {
        type: 'toolCall',
        id: 'f',
        name: 'browser_fill',
        arguments: { tabId: 'tab-a', ref: 'e1', value: 'secret-password', description: '填写密码' },
      },
    ],
  },
  {
    role: 'toolResult',
    toolCallId: 'f',
    toolName: 'browser_fill',
    content: [{ type: 'text', text: '{}' }],
  },
];

describe('browser activity timeline', () => {
  const call = (
    id: string,
    name: string,
    args: Record<string, unknown>,
    result: Record<string, unknown> = {},
    isError = false
  ): ProjectedMessage[] => [
    { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] },
    {
      role: 'toolResult',
      toolCallId: id,
      toolName: name,
      isError,
      content: [
        {
          type: 'text',
          text: JSON.stringify({ browserTarget: 'builtin', tabId: 'one', ...result }),
        },
      ],
    },
  ];
  it('compacts repeated same-tab scrolls and completed thoughts only in the visible projection', () => {
    const rows = buildTimeline(
      [
        ...call('1', 'browser_scroll', { direction: 'down' }),
        ...call('2', 'browser_scroll', { direction: 'down' }),
        ...call('3', 'browser_scroll', { direction: 'down' }),
        ...call('4', 'browser_scroll', { direction: 'up' }),
        ...call('5', 'browser_scroll', { direction: 'up' }, { tabId: 'two' }),
      ],
      false
    );
    rows.splice(1, 0, {
      kind: 'thinking',
      text: 'first',
      key: 'thought-1',
      streaming: false,
      durationMs: 1200,
    });
    rows.splice(3, 0, {
      kind: 'thinking',
      text: 'second',
      key: 'thought-2',
      streaming: false,
      durationMs: 800,
    });
    const [head] = foldTimeline(rows, false, new Set());
    if (head.kind !== 'tool-group') throw new Error('missing group');
    const open = foldTimeline(rows, false, new Set([head.key]));
    expect(head.browser).toMatchObject({ count: 5, thinkingMs: 2000 });
    expect(head.children).toHaveLength(7);
    expect(open.filter((row) => row.kind === 'tool')).toHaveLength(3);
    expect(open[1]).toMatchObject({ browser: { repeats: 3 } });
    const thoughts = open.filter((row) => row.kind === 'thinking');
    expect(thoughts).toHaveLength(1);
    expect(thoughts[0]).toMatchObject({ durationMs: 2000, text: 'first\n\nsecond' });
    expect(rows[0]).not.toHaveProperty('browser.repeats');
  });
  it('combines a batch scroll run without conflating distinct clicks, tabs or active steps', () => {
    const steps = [
      { action: 'scroll', direction: 'down' },
      { action: 'scroll', direction: 'down' },
      { action: 'click', target: 'More' },
      { action: 'click', target: 'More' },
    ];
    const rows = buildTimeline(call('x', 'browser_act', { steps }, { completed: 4 }), false);
    const [head] = foldTimeline(rows, false, new Set());
    const open = foldTimeline(rows, false, new Set([head.key]));
    const batch = open[1];
    if (batch.kind !== 'tool') throw new Error('missing tool');
    expect(batch.browser?.steps).toHaveLength(3);
    expect(batch.browser?.steps[0]).toMatchObject({ repeats: 2 });
    expect(head).toMatchObject({ browser: { count: 4 } });
  });
  it('downgrades only an unsent final click retried on the same tab and target, never an ambiguous delivery', () => {
    const retry = (tabId: string, target: string, delivery: string) => {
      const rows = buildTimeline(
        [
          messages[0],
          ...call(
            'first',
            'browser_act',
            { steps: [{ action: 'scroll' }, { action: 'click', target: 'Rankings' }] },
            {
              kind: 'browser_act_interrupted',
              completed: 1,
              step: { ordinal: 2, delivery },
              error: 'Target not found: Rankings',
            },
            true
          ),
          ...call('read', 'browser_read', {}),
          ...call('retry', 'browser_click', { target }, { tabId, actionCompleted: true }),
          { role: 'assistant', content: [{ type: 'text', text: 'Checked.' }] },
        ],
        false
      );
      const group = foldTimeline(rows, false, new Set())[1];
      const log = foldTimeline(rows, false, new Set(), { collapseCompletedActivity: true })[1];
      return { group, log, rows };
    };
    const good = retry('one', 'Rankings', 'not-dispatched');
    expect(good.group).toMatchObject({
      browser: { failed: 0, retried: 1 },
      children: [{ state: 'error', browser: { retried: true } }, {}, {}],
    });
    expect(good.log).toMatchObject({ worklog: { failed: 0 } });
    expect(good.rows[1]).not.toHaveProperty('browser.retried');
    expect(retry('two', 'Rankings', 'not-dispatched').group).toMatchObject({
      browser: { failed: 1 },
    });
    expect(retry('one', 'Other', 'not-dispatched').group).toMatchObject({ browser: { failed: 1 } });
    expect(retry('one', 'Rankings', 'possibly-dispatched').group).toMatchObject({
      browser: { warnings: 1 },
    });
  });
  it('keeps a named browser task as the heading while the current action changes', () => {
    const rows = buildTimeline(
      [
        ...call(
          'batch',
          'browser_act',
          {
            description: '搜索相关笔记',
            steps: [
              { action: 'fill', target: '关键词', text: 'Agent' },
              { action: 'press', key: 'Enter' },
            ],
          },
          { completed: 2 }
        ),
        ...call('scroll', 'browser_scroll', { direction: 'down', description: '查看下一屏' }),
        {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              name: 'browser_read',
              id: 'live',
              arguments: { description: '核对排行榜内容' },
            },
          ],
        },
      ],
      true
    );
    const [group] = foldTimeline(rows, true, new Set());
    expect(group).toMatchObject({
      browser: {
        label: { text: '搜索相关笔记' },
        activeCallId: 'live',
        liveLabel: { text: '核对排行榜内容' },
      },
    });
  });

  it('keeps live thoughts, approvals and differences in scroll targets separate', () => {
    const rows = buildTimeline(
      [
        ...call('a', 'browser_scroll', { direction: 'down', target: 'Panel A' }),
        ...call('b', 'browser_scroll', { direction: 'down', target: 'Panel B' }),
        ...call('c', 'browser_scroll', { direction: 'down', target: 'Panel B' }),
      ],
      true
    );
    const last = rows[2];
    if (last.kind !== 'tool') throw new Error('missing action');
    last.approvalReview = {
      verdict: 'allow',
      allow: 1,
      ask: 0,
      block: 0,
      actionHash: 'a'.repeat(64),
      model: 'reviewer',
    };
    rows.push({
      kind: 'thinking',
      streaming: true,
      text: 'live',
      key: 'live-thought',
      durationMs: null,
    });
    const [group] = foldTimeline(rows, true, new Set());
    const open = foldTimeline(rows, true, new Set([group.key]));
    expect(open.filter((row) => row.kind === 'tool')).toHaveLength(3);
    expect(open.at(-1)).toMatchObject({ kind: 'thinking', text: 'live', streaming: true });
  });

  it('only links an entire group to a single shared receipt tab', () => {
    const group = (tab: string) => {
      const copy = structuredClone(messages);
      copy[2].content = [{ type: 'text', text: '{"browserTarget":"builtin","tabId":"page-a"}' }];
      copy[4].content = [
        { type: 'text', text: JSON.stringify({ browserTarget: 'builtin', tabId: tab }) },
      ];
      return foldTimeline(buildTimeline(copy, false), false, new Set()).find(
        (item) => item.kind === 'tool-group'
      );
    };
    expect(group('page-a')?.browser?.tabId).toBe('page-a');
    expect(group('page-b')?.browser?.tabId).toBeUndefined();
  });

  it('reports a real batch purpose and duration without calling an idle group active during model thinking', () => {
    const rows = buildTimeline(messages, false);
    for (const row of rows) if (row.kind === 'tool') row.durationMs = 630;
    const group = foldTimeline(rows, true, new Set()).find((row) => row.kind === 'tool-group');
    expect(group).toMatchObject({
      exploring: false,
      browser: { label: { text: '填写密码' }, durationMs: 1260 },
    });
    const last = rows.at(-1);
    if (last?.kind !== 'tool') throw new Error('missing tool');
    last.durationMs = null;
    const partial = foldTimeline(rows, false, new Set()).find((row) => row.kind === 'tool-group');
    expect(partial?.browser?.durationMs).toBeUndefined();
  });

  it.each([true, false])(
    'keeps uncertain actions visible and expandable above the answer (compact %s)',
    (compact) => {
      const copy = structuredClone(messages);
      copy.at(-1)!.content = [
        {
          type: 'text',
          text: JSON.stringify({ actionCompleted: true, observationError: 'page disappeared' }),
        },
      ];
      const rows = buildTimeline(
        [...copy, { role: 'assistant', content: [{ type: 'text', text: 'Please check.' }] }],
        false
      );
      const options = { compact, collapseCompletedActivity: true };
      const folded = foldTimeline(rows, false, new Set(), options);
      const group = folded.find((row) => row.kind === 'tool-group' && row.browser);
      if (group?.kind !== 'tool-group') throw new Error('hidden browser warning');
      expect(group.browser).toMatchObject({ warnings: 1, failed: 0 });
      expect(folded.at(-1)).toMatchObject({ kind: 'text', text: 'Please check.' });
      const expanded = foldTimeline(rows, false, new Set([group.key]), options);
      expect(expanded.filter((row) => row.kind === 'tool')).toHaveLength(2);
      const log = expanded.find((row) => row.kind === 'tool-group' && row.worklog);
      expect(log).toMatchObject({ expanded: false, worklog: { failed: 0 } });
      const both = foldTimeline(rows, false, new Set([group.key, log!.key]), options);
      expect(both.filter((row) => row.kind === 'tool')).toHaveLength(2);
    }
  );

  it('keeps a single possibly dispatched action out of the worklog failure tally', () => {
    const rows = buildTimeline(
      [
        messages[0],
        {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              name: 'browser_act',
              id: 'save',
              arguments: { steps: [{ action: 'click', target: 'Save' }] },
            },
          ],
        },
        {
          role: 'toolResult',
          toolName: 'browser_act',
          toolCallId: 'save',
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                kind: 'browser_act_interrupted',
                completed: 0,
                step: { ordinal: 1, delivery: 'possibly-dispatched' },
                error: 'Browser action aborted',
              }),
            },
          ],
        },
        { role: 'assistant', content: [{ type: 'text', text: 'Check the page.' }] },
      ],
      false
    );
    const folded = foldTimeline(rows, false, new Set(), { collapseCompletedActivity: true });
    expect(folded[1]).toMatchObject({ worklog: { failed: 0 } });
    expect(folded[2]).toMatchObject({
      kind: 'tool',
      state: 'error',
      browser: { attention: 'verify' },
    });
  });

  it('uses observed labels in old history without descriptions and scopes identical refs to their tab', () => {
    const old = structuredClone(messages);
    for (const message of old)
      if (message.role === 'assistant')
        for (const part of message.content)
          if (part.type === 'toolCall')
            delete (part.arguments as Record<string, unknown>).description;
    const rows = buildTimeline(old, false).filter((row) => row.kind === 'tool');
    expect(rows[1].browser?.label).toEqual({ key: 'Fill {{target}}', target: '密码' });
    const other: ProjectedMessage[] = [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'n2',
            name: 'browser_navigate',
            arguments: { url: 'https://example.com/search' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'n2',
        toolName: 'browser_navigate',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              tabId: 'tab-b',
              observation: 'Appeared: - textbox "搜索" [ref=e1] [kind=fill]',
            }),
          },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'f2',
            name: 'browser_fill',
            arguments: { tabId: 'tab-a', ref: 'e1', value: 'secret' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'f2',
        toolName: 'browser_fill',
        content: [{ type: 'text', text: '{}' }],
      },
    ];
    const scoped = buildTimeline([...old, ...other], false).filter((row) => row.kind === 'tool');
    expect(scoped.at(-1)?.browser?.label).toEqual({ key: 'Fill {{target}}', target: '密码' });
  });
  it('builds business labels while preserving the authoritative raw tool output separately', () => {
    const rows = buildTimeline(messages, false).filter((row) => row.kind === 'tool');
    expect(rows[0].browser?.label).toEqual({ text: '进入登录页' });
    expect(rows[1].browser?.label).toEqual({ text: '填写密码' });
    expect(rows[0].output).toContain('tab-a');
    expect(JSON.stringify(rows.map((row) => row.browser))).not.toContain('secret-password');
  });

  it.each([false, true])(
    'groups live and historical browser steps independently of compact mode (%s)',
    (compact) => {
      const rows = buildTimeline(messages, false);
      for (const running of [false, true]) {
        const folded = foldTimeline(rows, running, new Set(), { compact });
        const group = folded.find((row) => row.kind === 'tool-group');
        expect(group?.kind).toBe('tool-group');
        if (group?.kind !== 'tool-group') throw new Error('missing group');
        expect(group.browser?.count).toBe(2);
        expect(group.children.filter((row) => row.kind === 'tool')).toHaveLength(2);
        const expanded = foldTimeline(rows, running, new Set([group.key]), { compact });
        expect(expanded.filter((row) => row.kind === 'tool' && row.nested)).toHaveLength(2);
      }
    }
  );

  it('counts real thinking duration, exposes failures collapsed, and does not swallow final answers', () => {
    const rows = buildTimeline(messages, false);
    rows.splice(2, 0, {
      kind: 'thinking',
      key: 'thinking',
      text: 'private reasoning',
      streaming: false,
      durationMs: 3000,
    });
    const failure = rows.findLast((row) => row.kind === 'tool');
    if (failure?.kind === 'tool') failure.state = 'error';
    const answer: TimelineItem = {
      kind: 'text',
      key: 'answer',
      text: '请重试登录',
      streaming: false,
    };
    const folded = foldTimeline([...rows, answer], false, new Set());
    const group = folded.find((row) => row.kind === 'tool-group');
    if (group?.kind !== 'tool-group') throw new Error('missing browser group');
    expect(group.browser).toMatchObject({ count: 2, thinkingMs: 3000, failed: 1 });
    expect(folded.at(-1)).toBe(answer);
  });

  it('warns collapsed when an action was delivered but the page could not be observed', () => {
    const copy = structuredClone(messages);
    const last = copy.at(-1)!;
    last.content = [
      {
        type: 'text',
        text: '{"actionCompleted":true,"observationError":"Page changed; verify before retrying"}',
      },
    ];
    const group = foldTimeline(buildTimeline(copy, false), false, new Set()).find(
      (row) => row.kind === 'tool-group'
    );
    if (group?.kind !== 'tool-group') throw new Error('missing group');
    expect(group.browser?.warnings).toBe(1);
    expect(group.browser?.failed).toBe(0);
  });
});
