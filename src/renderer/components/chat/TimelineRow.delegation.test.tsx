// @vitest-environment happy-dom
import type { AgentRunProgress, ProjectedMessage } from '@shared/types/agent';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentTabContext } from '@/hooks/useSubagentProcess';
import { buildTimeline, foldTimeline } from '@/stores/sessions/timeline';
import { useSubagentRunsStore } from '@/stores/subagentRuns';
import { ChatHostContext, ChatSessionContext } from './chatHost';
import { useDelegationMemory } from './SubagentDelegation';
import { TimelineRow } from './TimelineRow';

const sessions = vi.hoisted(() => ({
  activeId: 'p',
  conversations: {
    p: { id: 'p', coworkerIds: ['c'] },
    c: {
      parentId: 'p',
      child: {
        parentId: 'p',
        agentInstanceId: 'a',
        agentInstanceName: 'Audit',
        dispatchOrigin: 'agent-tool',
      },
      lastModelId: 'audit-model',
      lastSubagentRun: { runId: 'other', status: 'succeeded', startedAt: 1, finishedAt: 555 },
      pendingApprovals: [] as object[],
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Wrong run.' }] }],
    },
  },
}));
const listeners = vi.hoisted(() => new Set<(state: typeof sessions) => void>());
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: Object.assign((select: (state: object) => unknown) => select(sessions), {
    getState: () => sessions,
    subscribe: (listener: (state: typeof sessions) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: object) => unknown) => select({ language: 'en' }),
}));
vi.mock('./Markdown', () => ({ Markdown: () => null }));
vi.mock('./EditDiff', () => ({ EditDiff: () => null }));
vi.mock('./ReadFileView', () => ({ ReadFileView: () => null }));

const dispatch = (agentId: string): ProjectedMessage[] => [
  {
    role: 'assistant',
    content: [
      {
        type: 'toolCall',
        id: agentId,
        name: 'subagent',
        arguments: {
          operation: 'spawn',
          description: `Check ${agentId}`,
          prompt: `Test ${agentId}`,
        },
      },
    ],
  },
  {
    role: 'toolResult',
    toolName: 'subagent',
    toolCallId: agentId,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ agentId, runId: `run-${agentId}`, status: 'running' }),
      },
    ],
  },
];
const wait: ProjectedMessage = {
  role: 'assistant',
  content: [
    {
      type: 'toolCall',
      name: 'subagent',
      id: 'wait',
      arguments: { operation: 'wait', runId: 'run-a' },
    },
  ],
};
const finished: ProjectedMessage = {
  role: 'toolResult',
  toolName: 'subagent',
  toolCallId: 'wait',
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        runs: [
          { agentId: 'a', runId: 'run-a', status: 'succeeded', startedAt: 10, finishedAt: 2010 },
        ],
      }),
    },
  ],
};

let root: Root;
let container: HTMLElement;
const openTab = vi.fn();
const render = (tail: ProjectedMessage[] = [], live = false) =>
  act(async () => {
    const [item] = foldTimeline(buildTimeline([...dispatch('a'), ...tail], true), true, new Set());
    root.render(
      <SubagentTabContext.Provider value={openTab}>
        <ChatSessionContext.Provider value="p">
          <TimelineRow item={item} delegationLive={live} />
        </ChatSessionContext.Provider>
      </SubagentTabContext.Provider>
    );
  });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  openTab.mockReset();
  sessions.conversations.c.pendingApprovals = [];
  sessions.conversations.c.lastSubagentRun.runId = 'other';
  useSubagentRunsStore.getState().replace('p', []);
  useSubagentRunsStore.getState().replace('side-panel', []);
});

describe('delegation timeline', () => {
  const progress: AgentRunProgress = {
    agentId: 'a',
    runId: 'run-a',
    title: 'Audit',
    status: 'running',
    elapsedMs: 5000,
    activity: { phase: 'tool', tool: 'grep', detail: 'checking refs' },
    text: 'Checking imports.',
  };
  const pending = (id: string, operation: 'spawn' | 'send'): ProjectedMessage => ({
    role: 'assistant',
    stopReason: 'toolUse',
    content: [
      {
        type: 'toolCall',
        id,
        name: 'subagent',
        arguments:
          operation === 'spawn'
            ? { operation, description: 'Audit', prompt: 'Check imports', wait: true }
            : { operation, agentId: 'a', message: 'Check again', wait: true },
      },
    ],
  });
  const toggleInfo = () =>
    act(async () => {
      const info = Array.from(container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('Run info')
      );
      info!.click();
    });

  it('keeps one parent progress list for parallel blocking spawns until receipts arrive', async () => {
    const snapshot = [progress, { ...progress, runId: 'run-b', agentId: 'b', text: 'Other task.' }];
    const unsubscribe = vi.fn();
    const agent = {
      subagentProgress: vi.fn(async () => snapshot),
      onSubagentProgress: vi.fn(() => unsubscribe),
    };
    vi.stubGlobal('electronAPI', { agent });
    const call = pending('a', 'spawn');
    call.content.push(...pending('b', 'spawn').content);
    const show = (tail: ProjectedMessage[]) => {
      const [item] = foldTimeline(buildTimeline([call, ...tail], true), true, new Set());
      return act(async () =>
        root.render(
          <SubagentTabContext.Provider value={openTab}>
            <ChatSessionContext.Provider value="p">
              <TimelineRow item={item} delegationLive />
            </ChatSessionContext.Provider>
          </SubagentTabContext.Provider>
        )
      );
    };
    await show([]);
    await toggleInfo();
    expect(container.querySelectorAll('[data-branch]')).toHaveLength(2);
    expect(container.querySelectorAll('.delegation-card:disabled')).toHaveLength(2);
    expect(container.textContent?.match(/Stop waiting/g)).toHaveLength(2);
    expect(container.textContent?.match(/grep checking refs/g)).toHaveLength(2);
    expect(container.textContent).toContain('Checking imports.');
    expect(container.textContent).toContain('Other task.');
    expect(agent.subagentProgress).toHaveBeenCalledWith('p');
    const view = Array.from(container.querySelectorAll('button')).filter((button) =>
      button.textContent?.includes('View process')
    );
    expect(view).toHaveLength(1);
    await act(async () => view[0].click());
    expect(openTab).toHaveBeenCalledWith('p', 'c');
    await show([dispatch('a')[1], dispatch('b')[1]]);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain('View process');
    expect(container.textContent).not.toContain('Stop waiting');
    expect(container.querySelector('[data-subagent-open="a"]')).not.toBeNull();
  });

  it('scopes a pending send to its agent and never queries local runs from a remote host', async () => {
    const agent = {
      backgroundTool: vi.fn(async () => ({ ok: true })),
      subagentProgress: vi.fn(async () => [
        progress,
        { ...progress, runId: 'run-b', agentId: 'b', text: 'Other task.' },
      ]),
      onSubagentProgress: vi.fn(() => () => {}),
    };
    vi.stubGlobal('electronAPI', { agent });
    const [item] = foldTimeline(buildTimeline([pending('s', 'send')], true), true, new Set());
    const show = (remote: boolean) =>
      act(async () =>
        root.render(
          <ChatHostContext.Provider
            value={remote ? { sessionId: 'remote', canRetry: false, canRewind: false } : null}
          >
            <ChatSessionContext.Provider value="side-panel">
              <TimelineRow item={item} />
            </ChatSessionContext.Provider>
          </ChatHostContext.Provider>
        )
      );
    await show(true);
    await toggleInfo();
    expect(agent.subagentProgress).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('Stop waiting');
    await show(false);
    expect(agent.subagentProgress).toHaveBeenCalledWith('side-panel');
    expect(container.textContent).toContain('Checking imports.');
    expect(container.textContent).not.toContain('Other task.');
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[title="Stop waiting"]')!.click()
    );
    expect(agent.backgroundTool).toHaveBeenCalledWith('side-panel', 's');
  });

  it('does not time a follow-up from a different Run on the same agent', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_001);
    const call = pending('a', 'send');
    const [item] = foldTimeline(buildTimeline([call, dispatch('a')[1]], true), true, new Set());
    await act(async () =>
      root.render(
        <ChatSessionContext.Provider value="p">
          <TimelineRow item={item} />
        </ChatSessionContext.Provider>
      )
    );
    expect(container.textContent).toContain('Follow-up');
    expect(container.textContent).not.toContain('30m');
    expect(container.textContent).not.toContain('Wrong run.');
  });

  it('advances from the last progress sample across remounts, resyncs and stops at settlement', async () => {
    vi.useFakeTimers();
    const { replace } = useSubagentRunsStore.getState();
    replace('p', [progress]);
    await render();
    expect(container.textContent).toContain('5s');
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(container.textContent).toContain('8s');
    await act(async () => root.render(null));
    await vi.advanceTimersByTimeAsync(2000);
    await render();
    expect(container.textContent).toContain('10s');
    await act(async () => replace('p', [{ ...progress, elapsedMs: 12500 }]));
    expect(container.textContent).toContain('12.5s');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(container.textContent).toContain('13.5s');
    await render([wait, finished]);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(container.textContent).toContain('2s');
    expect(container.textContent).not.toContain('15.5s');
  });

  it('only pops the check on an observed completion, not on cold mount or reopen', async () => {
    vi.useFakeTimers();
    await render([wait, finished]);
    expect(container.querySelector('.delegation-ring .lucide-check')).not.toBeNull();
    expect(container.querySelector('.delegation-check')).toBeNull();
    await render();
    await render([wait, finished]);
    expect(container.querySelector('.delegation-check')).not.toBeNull();
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    await act(async () => toggle.click());
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(container.querySelector('.delegation-ring')).toBeNull();
    await act(async () => toggle.click());
    expect(container.querySelector('.delegation-ring .lucide-check')).not.toBeNull();
    expect(container.querySelector('.delegation-check')).toBeNull();
  });

  it('uses only the matching settlement after progress disappears, even when the receipt is still running', async () => {
    const child = sessions.conversations.c;
    const previous = child.lastSubagentRun;
    try {
      child.lastSubagentRun = {
        runId: 'run-a',
        status: 'succeeded',
        startedAt: 1000,
        finishedAt: 7900,
      };
      await render();
      expect(container.textContent).toContain('6.9s');
      child.lastSubagentRun = { ...previous, runId: 'new-run' };
      await render();
      expect(container.textContent).toContain('6.9s');
    } finally {
      child.lastSubagentRun = previous;
    }
  });

  it('records both settlements when the entire batch is outside the virtual window', async () => {
    const [item] = foldTimeline(
      buildTimeline([...dispatch('a'), ...dispatch('b')], true),
      true,
      new Set()
    );
    function Window({ visible }: { visible: boolean }) {
      const memory = useDelegationMemory('p', true);
      return visible ? <TimelineRow item={item} delegationMemory={memory} delegationLive /> : null;
    }
    const show = (visible: boolean) =>
      act(async () =>
        root.render(
          <ChatSessionContext.Provider value="p">
            <Window visible={visible} />
          </ChatSessionContext.Provider>
        )
      );
    await show(false);
    const child = sessions.conversations.c;
    const original = child.messages;
    try {
      for (const runId of ['run-a', 'later']) {
        child.lastSubagentRun = { ...child.lastSubagentRun, runId };
        child.messages = [
          { role: 'assistant', content: [{ type: 'text', text: `Answer from ${runId}.` }] },
        ];
        for (const listener of listeners) listener(sessions);
      }
      await show(true);
      expect(container.textContent).toContain('1/2');
      expect(container.textContent).toContain('Answer from run-a.');
      expect(container.textContent).not.toContain('Answer from later.');
    } finally {
      child.messages = original;
    }
  });
  it('a later settlement cannot make a completed Run start over or change its answer', async () => {
    const c = sessions.conversations.c;
    const tail = dispatch('b');
    c.lastSubagentRun.runId = 'run-a';
    c.messages[0].content[0].text = 'First answer.';
    try {
      await render(tail, true);
      expect(container.textContent).toContain('First answer.');
      c.lastSubagentRun = { ...c.lastSubagentRun, runId: 'next' };
      c.messages[0].content[0].text = 'Next answer.';
      await render(tail, true);
      expect(container.textContent).toContain('1/2');
      expect(container.textContent).toContain('First answer.');
      expect(container.textContent).not.toContain('Next answer.');
    } finally {
      c.messages[0].content[0].text = 'Wrong run.';
    }
  });

  it('only enters once when a live row is virtualized away and remounted', async () => {
    const [item] = foldTimeline(buildTimeline(dispatch('a'), true), true, new Set());
    const memory = new Map();
    const show = (key: string) =>
      act(async () =>
        root.render(<TimelineRow key={key} item={item} delegationLive delegationMemory={memory} />)
      );
    await show('first');
    expect(container.querySelector('.delegation-enter')).not.toBeNull();
    await show('remount');
    expect(container.querySelector('.delegation-enter')).toBeNull();
  });

  it('keeps a steer on the same Run as one branch and preserves the hidden send receipt', async () => {
    await render([
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            name: 'subagent',
            id: 'send',
            arguments: { operation: 'send', agentId: 'a', message: 'Check again' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolName: 'subagent',
        toolCallId: 'send',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              agentId: 'a',
              runId: 'run-a',
              delivery: 'steer',
              status: 'running',
            }),
          },
        ],
      },
    ]);
    expect(container.querySelectorAll('[data-branch]')).toHaveLength(1);
    expect(container.textContent).toContain('Follow-up');
    expect(container.textContent).toContain('Check again');
    const info = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Run info')
    )!;
    await act(async () => info.click());
    expect(container.textContent).toContain('steer');
    expect(container.textContent).toContain('Test a');
  });

  it('uses a nested wait receipt and subsequent structured report, not earlier child output', async () => {
    const [call, result] = dispatch('a');
    const run = {
      agentId: 'a',
      runId: 'run-a',
      status: 'succeeded',
      startedAt: 100,
      finishedAt: 3100,
    };
    result.content = [
      {
        type: 'text',
        text: JSON.stringify({ ...run, status: 'running', report: { runs: [run] } }),
      },
    ];
    const rows = foldTimeline(
      buildTimeline(
        [
          call,
          result,
          {
            role: 'assistant',
            content: [
              {
                type: 'toolCall',
                name: 'subagent',
                id: 'report',
                arguments: { operation: 'report', runId: 'run-a' },
              },
            ],
          },
          {
            role: 'toolResult',
            toolName: 'subagent',
            toolCallId: 'report',
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  run: { agentId: 'a', runId: 'run-a', status: 'succeeded' },
                  value: { summary: 'Checks passed.' },
                  text: 'Fallback.',
                }),
              },
            ],
          },
        ],
        false
      ),
      false,
      new Set()
    );
    expect(rows).toHaveLength(1);
    await act(async () => root.render(<TimelineRow item={rows[0]} />));
    expect(container.textContent).toContain('Checks passed.');
    expect(container.textContent).toContain('3s');
  });

  it('can recover a cold conclusion and tool count from the exact completion notice only', async () => {
    const notification = (id: string): ProjectedMessage => ({
      role: 'user',
      content: [
        {
          type: 'text',
          text: [
            '<agent-notification>',
            `Subagent "Audit" (agentId a, runId ${id}) succeeded after 3.5s.`,
            '## Results',
            `Found **${id}**. More.`,
            '<usage>subagent_tokens: 1300\ntool_uses: 2\nduration_ms: 3500</usage>',
            `Use subagent report with runId ${id} for the full result.`,
            '</agent-notification>',
          ].join('\n'),
        },
      ],
    });
    await render([notification('run-a'), notification('other')]);
    expect(container.textContent).toContain('Found run-a.');
    expect(container.textContent).toContain('2 tool calls');
    expect(container.textContent).not.toContain('Found other.');
  });

  it('renders cold receipts without motion and keeps the disclosure closed when branches arrive', async () => {
    await render([wait, finished]);
    expect(
      container.querySelector('[data-delegation="settled"][data-motion="false"]')
    ).not.toBeNull();
    expect(container.textContent).toContain('2s');
    expect(container.textContent).not.toContain('Wrong run.');
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    await act(async () => toggle.click());
    await render(dispatch('b'));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('0/2');
  });

  it('tracks only the matching run, retains wait controls and opens the validated child', async () => {
    sessions.conversations.c.pendingApprovals = [{}];
    useSubagentRunsStore
      .getState()
      .replace('p', [{ runId: 'run-a', agentId: 'a', status: 'awaiting_input', elapsedMs: 3000 }]);
    await render([wait], true);
    expect(container.querySelector('[data-delegation="branches"]')).not.toBeNull();
    expect(container.textContent).toContain('Pending approval');
    expect(container.textContent).toContain('Stop waiting');
    expect(container.textContent).toContain('audit-model');
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-subagent-open="a"]')!.click()
    );
    expect(openTab).toHaveBeenCalledWith('p', 'c');
    expect(container.textContent).not.toContain('Wrong run.');
  });

  it('keeps active branch motion alive without replaying entrance on non-live mount', async () => {
    useSubagentRunsStore
      .getState()
      .replace('p', [{ runId: 'run-a', agentId: 'a', status: 'running', elapsedMs: 5000 }]);
    await render([], false);
    expect(
      container.querySelector('[data-delegation="branches"][data-motion="true"]')
    ).not.toBeNull();
    expect(container.querySelector('.delegation-enter')).toBeNull();
    expect(container.textContent).toContain('5s');
  });

  it('shortens raw routed model ids and omits redundant New dispatch label on spawn cards', async () => {
    const [call, result] = dispatch('a');
    result.content = [
      {
        type: 'text',
        text: JSON.stringify({
          agentId: 'a',
          runId: 'run-a',
          status: 'succeeded',
          selection: { model: 'm/auto/deepseek-v4.1-flash' },
        }),
      },
    ];
    const [item] = foldTimeline(buildTimeline([call, result], false), false, new Set());
    await act(async () =>
      root.render(
        <ChatSessionContext.Provider value="p">
          <TimelineRow item={item} />
        </ChatSessionContext.Provider>
      )
    );
    expect(container.textContent).toContain('deepseek-v4.1-flash');
    expect(container.textContent).not.toContain('m/auto/deepseek-v4.1-flash');
    expect(container.querySelector('[title="m/auto/deepseek-v4.1-flash"]')).not.toBeNull();
    expect(container.textContent).not.toContain('New dispatch');
  });

  it('renders piggybacked background-task notices inside the delegation block', async () => {
    const [call, result] = dispatch('a');
    result.content = [
      {
        type: 'text',
        text: `<background-task-update>\nBuild finished\n</background-task-update>\n\n${JSON.stringify(
          {
            agentId: 'a',
            runId: 'run-a',
            status: 'running',
          }
        )}`,
      },
    ];
    const [item] = foldTimeline(buildTimeline([call, result], false), false, new Set());
    await act(async () =>
      root.render(
        <ChatSessionContext.Provider value="p">
          <TimelineRow item={item} />
        </ChatSessionContext.Provider>
      )
    );
    expect(container.querySelector('[data-delegation]')).not.toBeNull();
    expect(container.textContent).toContain('Build finished');
  });

  it('settles without replay on prose, while retaining the actual receipt', async () => {
    await render([wait, finished], true);
    expect(container.querySelector('[data-delegation="synthesizing"]')).not.toBeNull();
    await render(
      [
        wait,
        finished,
        {
          role: 'assistant',
          stopReason: 'pending',
          content: [{ type: 'text', text: 'First word' }],
        },
      ],
      true
    );
    expect(
      container.querySelector('[data-delegation="settled"][data-motion="false"]')
    ).not.toBeNull();
    const info = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Run info')
    )!;
    await act(async () => info.click());
    expect(container.textContent).toContain('run-a');
    expect(container.textContent).toContain('2010');
  });
});
