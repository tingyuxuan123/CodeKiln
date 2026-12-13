import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { updateBrowserProgress } from '@/stores/browserProgress';
import { buildTimeline, foldTimeline, type TimelineItem } from '@/stores/sessions/timeline';
import { ChatSessionContext } from './chatHost';
import { TimelineRow } from './TimelineRow';

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? '')),
  }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (s: object) => unknown) =>
    select({ compactReadOnlyTools: true, expandLiveEdits: false, expandLiveReasoning: false }),
}));
vi.mock('@/stores/sessions', () => ({ useSessionsStore: () => null }));
vi.mock('./Markdown', () => ({ Markdown: () => null }));
vi.mock('./EditDiff', () => ({ EditDiff: () => null }));
vi.mock('./ReadFileView', () => ({ ReadFileView: () => null }));
vi.mock('./ApprovalReviewBar', () => ({
  ApprovalReviewBar: () =>
    createElement('span', { 'data-approval-review-preserved': '' }, 'Review retained'),
}));

function row(
  name = 'browser_read',
  args: Record<string, unknown> = {},
  output = '{}',
  error = false
) {
  return buildTimeline(
    [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'a', name, arguments: args }] },
      {
        role: 'toolResult',
        toolName: name,
        toolCallId: 'a',
        isError: error,
        content: [{ type: 'text', text: output }],
      },
    ],
    false
  )[0];
}
const render = (item: TimelineItem) => renderToStaticMarkup(createElement(TimelineRow, { item }));

describe('browser steps are not debugging output', () => {
  it('keeps a retried miss inspectable instead of displaying another red error block', () => {
    const item = row(
      'browser_act',
      { steps: [{ action: 'click', target: 'Rankings' }] },
      JSON.stringify({
        kind: 'browser_act_interrupted',
        step: { ordinal: 1, delivery: 'not-dispatched' },
        completed: 0,
        error: 'Target not found: Rankings',
      }),
      true
    );
    if (item.kind !== 'tool' || !item.browser) throw new Error('missing tool');
    item.browser.retried = true;
    const html = render(item);
    expect(html).toContain('Retried');
    expect(html).toContain('<details');
    expect(html).toContain('The page control could not be found.');
    expect(html).not.toContain('text-destructive');
  });
  const batch = {
    description: '保存项目设置',
    steps: [
      { action: 'fill', target: 'Name', text: 'my-value' },
      { action: 'click', target: 'Save' },
      { action: 'click', target: 'Back' },
    ],
  };
  const head = (item: TimelineItem, running = false) =>
    render(foldTimeline([item], running, new Set())[0]);
  it('renders the visible count once, without adding a new action or losing the tab', () => {
    const tools = ['1', '2', '3'].map((key) => ({
      ...row('browser_scroll', { direction: 'down' }, '{"browserTarget":"builtin","tabId":"t"}'),
      key,
    }));
    const expanded = foldTimeline(tools, false, new Set(['browser-1']));
    expect(expanded.map(render).join('')).toContain('×3');
    expect(expanded).toHaveLength(2);
    expect(expanded[0]).toMatchObject({ browser: { count: 3, tabId: 't' } });
  });

  it('correlates live steps by owner and call, never overriding a final receipt', () => {
    const [live] = buildTimeline(
      [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'batch-42', name: 'browser_act', arguments: batch }],
        },
      ],
      true
    );
    const group = foldTimeline([live], true, new Set())[0];
    const local = (item: TimelineItem) =>
      renderToStaticMarkup(
        createElement(
          ChatSessionContext.Provider,
          { value: 's1' },
          createElement(TimelineRow, { item })
        )
      );
    const state = {
      phase: 'running' as const,
      completed: 1,
      total: 3,
      action: 'click' as const,
      toolCallId: 'batch-42',
    };
    try {
      updateBrowserProgress('other', 't2', state);
      updateBrowserProgress('s1', 't1', { ...state, toolCallId: 'other' });
      expect(local(group)).not.toContain('2/3');
      updateBrowserProgress('s1', 't1', state);
      expect(local(group)).toContain('2/3');
      expect(local(group)).toContain('Click Save');
      expect(local(group)).toContain('View browser tab');
      expect(local(live)).toMatch(
        /data-step-state="completed".*data-step-state="running".*data-step-state="pending"/
      );
      expect(local(row('browser_act', batch, '{"completed":3}'))).not.toContain(
        'data-step-state="running"'
      );
      updateBrowserProgress('s1', 't1', { ...state, completed: 3, action: undefined });
      expect(local(group)).toContain('Checking the page');
      expect(local(group)).not.toContain('4/3');
      updateBrowserProgress('s1', 't1', undefined);
      expect(local(group)).not.toContain('Checking the page');
    } finally {
      updateBrowserProgress('other', 't2', undefined);
      updateBrowserProgress('s1', 't1', undefined);
    }
  });

  it('identifies a single live action without depending on motion or marking approval as running', () => {
    const [live] = buildTimeline(
      [
        {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              id: 'one',
              name: 'browser_act',
              arguments: { steps: [{ action: 'click', target: 'Save' }] },
            },
          ],
        },
      ],
      true
    );
    if (live.kind !== 'tool') throw new Error('missing tool');
    expect(render(live)).toContain('In progress');
    const reviewing = render({ ...live, state: 'reviewing' });
    expect(reviewing).toContain('Pending approval');
    expect(reviewing).not.toContain('In progress');
  });

  it('keeps the shared tab shortcut in the heading, but separate tabs on the corresponding actions', () => {
    const group = (tabId: string) => {
      const tools = ['tab-a', tabId].map((id, i) => ({
        ...row('browser_read', {}, JSON.stringify({ browserTarget: 'builtin', tabId: id })),
        key: `step-${i}`,
      }));
      const expanded = foldTimeline(tools, false, new Set(['browser-step-0']));
      return expanded.map((item) =>
        renderToStaticMarkup(
          createElement(
            ChatSessionContext.Provider,
            { value: 'parent' },
            createElement(TimelineRow, { item })
          )
        ).includes('View browser tab')
      );
    };
    expect(group('tab-a')).toEqual([true, false, false]);
    expect(group('tab-b')).toEqual([false, true, true]);
  });

  it('only offers the tab shortcut for local, identified built-in receipts', () => {
    const local = (output: string) =>
      renderToStaticMarkup(
        createElement(
          ChatSessionContext.Provider,
          { value: 'parent' },
          createElement(TimelineRow, { item: row('browser_read', {}, output) })
        )
      );
    const receipt = '{"tabId":"private-id","browserTarget":"builtin"}';
    expect(local(receipt)).toContain('View browser tab');
    expect(local(receipt)).not.toContain('private-id');
    expect(render(row('browser_read', {}, receipt))).not.toContain('View browser tab');
    expect(local('{"tabId":"private-id","browserTarget":"external"}')).not.toContain(
      'View browser tab'
    );
  });

  it('shows the planned size and intent while running, not a guessed first action or a success', () => {
    const [live] = buildTimeline(
      [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'live', name: 'browser_act', arguments: batch }],
        },
      ],
      true
    );
    const html = head(live, true);
    expect(html).toContain('保存项目设置');
    expect(html).toContain('3 steps');
    expect(html).not.toMatch(/1 action|Completed|my-value|Built-in browser/);
    if (live.kind !== 'tool') throw new Error('missing live tool');
    expect(head({ ...live, state: 'reviewing' }, true)).toContain('Pending approval');
  });

  it('distinguishes zero input, uncertain delivery and successful completion while collapsed', () => {
    const partial = head(row('browser_act', batch, '{"completed":0}'));
    expect(partial).toContain('1 to verify');
    expect(partial).not.toContain('Not executed');
    const stopped = {
      kind: 'browser_act_interrupted',
      completed: 0,
      step: null,
      error: 'Browser action cancelled',
    };
    const cancelled = head(row('browser_act', batch, JSON.stringify(stopped), true));
    expect(cancelled).toContain('Cancelled');
    expect(cancelled).toContain('Not executed');
    expect(cancelled).not.toMatch(/failed|1 time|1 action/);
    const interrupted = row(
      'browser_act',
      batch,
      JSON.stringify({
        ...stopped,
        completed: 1,
        step: { ordinal: 2, delivery: 'possibly-dispatched' },
        error: 'User changed the page during browser_act; refresh before continuing.',
      }),
      true
    );
    const uncertain = head(interrupted);
    expect(uncertain).toContain('Step 2 needs verification');
    expect(uncertain).toContain('1 completed');
    expect(uncertain).not.toContain('failed');
    expect(render(interrupted)).not.toContain('browser_act');
    const done = head(row('browser_act', batch, '{"completed":3,"browserTarget":"builtin"}'));
    expect(done).toContain('保存项目设置');
    expect(done).toContain('3 actions');
    expect(done).not.toContain('my-value');
  });

  it('turns a technical observation failure into a verification prompt, without exposing internals', () => {
    const html = render(
      row(
        'browser_click',
        { description: '点击保存' },
        JSON.stringify({
          actionCompleted: true,
          observationError:
            'Script error. Action was already delivered; do not retry it blindly. Read browser_snapshot to verify.',
        })
      )
    );
    expect(html).toContain('Needs verification');
    expect(html).not.toMatch(/browser_snapshot|Script error|Failed/);
  });

  it('a collapsed group names the browser only when every call receipt agrees', () => {
    const group = (outputs: string[]) => {
      const calls = outputs.map((_, i) => ({
        type: 'toolCall' as const,
        id: `g${i}`,
        name: 'browser_click',
        arguments: { ref: 'e1' },
      }));
      const results = outputs.map((text, i) => ({
        role: 'toolResult' as const,
        toolName: 'browser_click',
        toolCallId: `g${i}`,
        isError: false,
        content: [{ type: 'text' as const, text }],
      }));
      const rows = buildTimeline([{ role: 'assistant', content: calls }, ...results], false);
      return foldTimeline(rows, false, new Set())[0];
    };
    const external = render(
      group(['{"browserTarget":"external"}', '{"browserTarget":"external"}'])
    );
    expect(external).toContain('Used browser 2 times');
    expect(external).toContain('Your browser');
    const mixed = render(group(['{"browserTarget":"external"}', '{"browserTarget":"builtin"}']));
    expect(mixed).toContain('Used browser 2 times');
    expect(mixed).not.toContain('Your browser');
    expect(mixed).not.toContain('Built-in browser');
  });

  it('names the browser from the receipt and stays silent when there is none', () => {
    const external = render(
      row('browser_click', { ref: 'e1' }, JSON.stringify({ browserTarget: 'external' }))
    );
    expect(external).toContain('Your browser');
    expect(external).not.toContain('Built-in browser');
    const builtin = render(
      row('browser_click', { ref: 'e1' }, JSON.stringify({ browserTarget: 'builtin' }))
    );
    expect(builtin).toContain('Built-in browser');
    expect(builtin).not.toContain('Your browser');
    const legacy = render(row('browser_click', { ref: 'e1' }, '{"tabId":"tab-1"}'));
    expect(legacy).not.toContain('Your browser');
    expect(legacy).not.toContain('Built-in browser');
  });

  it('marks interrupted batch outcomes as unknown, never as unexecuted without evidence', () => {
    const html = render(
      row(
        'browser_act',
        {
          steps: [
            { action: 'click', target: 'Start' },
            { action: 'click', target: 'Submit' },
          ],
        },
        'Browser action aborted',
        true
      )
    );
    expect(html).toContain('Needs verification');
    expect(html).not.toContain('Not executed');
    expect(html).toContain('Browser action aborted');
  });
  it('uses the receipt to distinguish a completed step, uncertain input and a later untouched step', () => {
    const html = render(
      row(
        'browser_act',
        {
          steps: [
            { action: 'click', target: 'Start' },
            { action: 'fill', target: 'Name', text: 'sample-input' },
            { action: 'click', target: 'Submit' },
          ],
        },
        JSON.stringify({
          kind: 'browser_act_interrupted',
          completed: 1,
          step: { ordinal: 2, delivery: 'possibly-dispatched' },
          error: 'Browser action cancelled: sample-input',
          observation: 'private page details',
        }),
        true
      )
    );
    expect(html).toMatch(
      /Click Start.*Completed.*Fill Name.*Needs verification.*Click Submit.*Not executed/
    );
    expect(html).toContain('Browser action cancelled');
    expect(html).not.toMatch(/private page details|sample-input|browser_act_interrupted/);
  });
  it('shows all steps as unexecuted when the batch was cancelled in the queue', () => {
    const html = render(
      row(
        'browser_act',
        { steps: [{ action: 'click', target: 'Start' }] },
        JSON.stringify({
          kind: 'browser_act_interrupted',
          completed: 0,
          step: null,
          error: 'Browser action cancelled',
        }),
        true
      )
    );
    expect(html).toContain('Not executed');
    expect(html).not.toContain('Needs verification');
  });
  it('explains that a rejected wait step prevented the entire batch from running', () => {
    const html = render(
      row(
        'browser_act',
        {
          steps: [
            { action: 'type', ref: 'e1', text: 'question', submit: true },
            { action: 'wait', timeoutMs: 8000 },
          ],
        },
        'Invalid browser_act step 2: Wait requires non-empty text. No steps were executed.',
        true
      )
    );
    expect(html).toContain('Step 2 is missing the text to wait for. No steps were executed.');
    expect(html.match(/Not executed/g)).toHaveLength(2);
    expect(html).not.toContain('Needs verification');
  });
  it('keeps an approval audit visible without restoring the raw JSON result card', () => {
    const item = row('browser_navigate', { description: '打开登录页' }, '{"tabId":"internal-tab"}');
    if (item.kind !== 'tool') throw new Error('missing tool');
    item.approvalReview = {
      verdict: 'allow',
      allow: 0.95,
      ask: 0.04,
      block: 0.01,
      model: 'reviewer',
      actionHash: 'a'.repeat(64),
    };
    const html = render(item);
    expect(html).toContain('data-approval-review-preserved');
    expect(html).not.toContain('internal-tab');
  });
  it('does not show a dangling separator or invented thinking time in a browser group', () => {
    const html = render({
      kind: 'tool-group',
      key: 'g',
      count: 2,
      expanded: false,
      stats: { commands: 0, reads: 0, searches: 0, others: 2 },
      exploring: false,
      children: [],
      browser: { count: 2, thinkingMs: null, failed: 0, warnings: 0 },
    });
    expect(html).toContain('Used browser 2 times');
    expect(html).not.toContain('>·</span>');
    expect(html).not.toContain('Thought for');
  });
  it('renders a readable action, not the tool name, JSON, internal refs or hidden output', () => {
    const html = render(
      row(
        'browser_read',
        { kind: 'text', scope: 'viewport', description: '核对登录状态' },
        '{"tabId":"internal-tab","snapshotId":"internal-snapshot","text":"private page"}'
      )
    );
    expect(html).toContain('核对登录状态');
    expect(html).toContain('lucide-globe');
    expect(html).not.toMatch(
      /browser_read|internal-tab|internal-snapshot|private page|viewport|tool-details/
    );
  });
  it('still shows real connection errors without expanding a JSON card', () => {
    const html = render(
      row('browser_navigate', { description: '进入登录页' }, 'ERR_CONNECTION_REFUSED', true)
    );
    expect(html).toContain('进入登录页');
    expect(html).toContain('ERR_CONNECTION_REFUSED');
    expect(html).toContain('text-destructive');
  });
  it('renders batch actions as a list of business steps and never the password value', () => {
    const html = render(
      row(
        'browser_act',
        {
          steps: [
            { action: 'click', target: '账号密码登录' },
            { action: 'fill', target: '密码', text: 'sensitive-password' },
          ],
        },
        '{"completed":2}'
      )
    );
    expect(html).toContain('账号密码登录');
    expect(html).toContain('密码');
    expect(html).not.toMatch(/sensitive-password|browser_act|completed|steps&quot;/);
  });
});
