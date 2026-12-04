import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildTimeline, foldTimeline, type TimelineItem } from '@/stores/sessions/timeline';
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
