// @vitest-environment happy-dom
import type { ProjectedMessage } from '@shared/types/agent';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentTabContext } from '@/hooks/useSubagentProcess';
import { buildTimeline, foldTimeline } from '@/stores/sessions/timeline';
import { useSubagentRunsStore } from '@/stores/subagentRuns';
import { ChatSessionContext } from './chatHost';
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
  vi.unstubAllGlobals();
  openTab.mockReset();
  sessions.conversations.c.pendingApprovals = [];
  sessions.conversations.c.lastSubagentRun.runId = 'other';
  useSubagentRunsStore.getState().replace('p', []);
});

describe('delegation timeline', () => {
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
