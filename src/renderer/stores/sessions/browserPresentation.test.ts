import { describe, expect, it } from 'vitest';
import { browserPresentation, recordBrowserRefs } from './browserPresentation';

describe('browser step presentation', () => {
  it.each([-1, 3, 0.5])('never clamps an invalid completion count (%s) into proof', (completed) => {
    const args = {
      steps: [
        { action: 'click', target: 'Save' },
        { action: 'click', target: 'Back' },
      ],
    };
    const view = browserPresentation('browser_act', args, JSON.stringify({ completed }), 'ok');
    expect(view?.attention).toBe('verify');
    expect(view?.steps.map((step) => step.status)).toEqual(['unknown', 'unknown']);
  });

  it('marks only the missing suffix as uncertain for a truncated success receipt', () => {
    const args = {
      steps: [
        { action: 'click', target: 'Save' },
        { action: 'click', target: 'Back' },
      ],
    };
    const view = browserPresentation('browser_act', args, '{"completed":1}', 'ok');
    expect(view?.attention).toBe('verify');
    expect(view?.steps.map((step) => step.status)).toEqual(['completed', 'unknown']);
  });

  it('does not claim a manual stop or missing progress is a failed input', () => {
    const args = {
      steps: [
        { action: 'click', target: 'Save' },
        { action: 'click', target: 'Back' },
      ],
    };
    const manual = browserPresentation(
      'browser_act',
      args,
      JSON.stringify({
        kind: 'browser_act_interrupted',
        completed: 1,
        step: { ordinal: 2, delivery: 'not-dispatched' },
        error: 'User changed the page during browser_act; refresh before continuing.',
      }),
      'error'
    );
    expect(manual).toMatchObject({ count: 1, attention: 'interrupted' });
    const missing = browserPresentation('browser_act', args, '{}', 'ok');
    expect(missing?.attention).toBe('verify');
    expect(missing?.steps.map((step) => step.status)).toEqual(['unknown', 'unknown']);
  });

  it('does not count planned steps or a cancellation before the first input as actions', () => {
    const args = {
      steps: [
        { action: 'click', target: 'Save' },
        { action: 'click', target: 'Back' },
      ],
    };
    for (const state of ['running', 'reviewing'] as const) {
      const pending = browserPresentation('browser_act', args, null, state);
      expect(pending?.count).toBe(0);
      expect(pending?.steps.map((step) => step.status)).toEqual(['pending', 'pending']);
    }
    const cancelled = browserPresentation(
      'browser_act',
      args,
      JSON.stringify({
        kind: 'browser_act_interrupted',
        completed: 0,
        step: null,
        error: 'Browser action cancelled',
      }),
      'error'
    );
    expect(cancelled).toMatchObject({ count: 0, attention: 'cancelled' });
    const stopped = browserPresentation(
      'browser_act',
      args,
      JSON.stringify({
        kind: 'browser_act_interrupted',
        completed: 1,
        step: { ordinal: 2, delivery: 'not-dispatched' },
        error: 'Target not found: Back',
      }),
      'error'
    );
    expect(stopped?.count).toBe(1);
    expect(stopped?.attention).toBeUndefined();
  });

  it('only links to a concrete built-in tab from a receipt, never the requested or inferred tab', () => {
    const project = (data: object) =>
      browserPresentation('browser_click', { tabId: 'requested' }, JSON.stringify(data), 'ok');
    expect(project({ browserTarget: 'builtin', tabId: 'actual' })?.tabId).toBe('actual');
    expect(project({ browserTarget: 'external', tabId: 'other' })?.tabId).toBeUndefined();
    expect(project({ tabId: 'legacy' })?.tabId).toBeUndefined();
    expect(project({ browserTarget: 'builtin' })?.tabId).toBeUndefined();
    expect(project({ browserTarget: 'builtin', tabId: '  actual ' })?.tabId).toBeUndefined();
  });

  it('does not leak a typed value through another step or the batch title', () => {
    const view = browserPresentation(
      'browser_act',
      {
        description: 'Sign in as secret-id',
        steps: [
          { action: 'fill', target: 'User', text: 'secret-id' },
          { action: 'click', target: 'secret-id', description: 'Confirm secret-id' },
        ],
      },
      '{"completed":2}',
      'ok'
    );
    expect(JSON.stringify(view)).not.toContain('secret-id');
  });

  it.each([null, 'Browser action aborted', 'Browser action act timed out after 60000ms'])(
    'does not claim unconfirmed steps were never executed after interruption: %s',
    (output) => {
      const view = browserPresentation(
        'browser_act',
        {
          steps: [
            { action: 'click', target: 'Start' },
            { action: 'fill', target: 'Query', text: 'value' },
            { action: 'click', target: 'Submit' },
          ],
        },
        output,
        'error'
      );
      expect(view?.steps.map((step) => step.status)).toEqual(['unknown', 'unknown', 'unknown']);
      expect(view?.count).toBe(1);
    }
  );
  it('prefers a short user-facing description, never raw JSON, ref IDs or typed secrets', () => {
    expect(
      browserPresentation(
        'browser_read',
        { description: '核对登录状态', kind: 'text', scope: 'viewport' },
        '{}',
        'ok'
      )?.label
    ).toEqual({ text: '核对登录状态' });
    const fill = browserPresentation(
      'browser_fill',
      { ref: 'e1', value: 'secret-pass', description: '填写密码 secret-pass' },
      '{}',
      'ok'
    );
    expect(JSON.stringify(fill)).not.toContain('secret-pass');
    expect(JSON.stringify(fill)).not.toContain('e1');
    expect(
      browserPresentation(
        'browser_read',
        {},
        '{"tabId":"tab-x","snapshotId":"internal","text":"private page"}',
        'ok'
      )?.label
    ).toEqual({ key: 'Read page content' });
  });

  it('does not echo nested batch passwords through a model-written overall description', () => {
    const view = browserPresentation(
      'browser_act',
      {
        description: '登录 secret-pass',
        steps: [{ action: 'fill', target: '密码', text: 'secret-pass' }],
      },
      '{"completed":1}',
      'ok'
    );
    expect(JSON.stringify(view)).not.toContain('secret-pass');
  });

  it('uses previously observed control names without exposing values', () => {
    const refs = new Map<string, string>();
    recordBrowserRefs(
      refs,
      JSON.stringify({
        observation:
          'Appeared: - textbox "账号" [ref=e1] [kind=fill]\nAppeared: - textbox "密码" [ref=e2] [kind=fill]',
      })
    );
    expect(
      browserPresentation('browser_fill', { ref: 'e2', value: 'secret' }, '{}', 'ok', refs)?.label
    ).toEqual({ key: 'Fill {{target}}', target: '密码' });
    recordBrowserRefs(
      refs,
      JSON.stringify({ entries: [{ ref: 'e3', name: '同意协议', value: 'checked' }] })
    );
    expect(
      browserPresentation(
        'browser_interact',
        { action: 'set_checked', ref: 'e3', checked: true },
        '{}',
        'ok',
        refs
      )?.label
    ).toEqual({ key: 'Check {{target}}', target: '同意协议' });
  });

  it('keeps real failures and observation warnings distinct from successful actions', () => {
    expect(
      browserPresentation('browser_click', {}, 'CDP is unavailable while DevTools is open', 'error')
        ?.error
    ).toContain('DevTools');
    const warning = browserPresentation(
      'browser_click',
      {},
      JSON.stringify({
        actionCompleted: true,
        observationError: 'Page changed; read before retrying',
      }),
      'ok'
    );
    expect(warning?.warning).toContain('Page changed');
    expect(warning?.error).toBeUndefined();
  });

  it('projects each batch step, marks only confirmed completions, and does not pretend later steps ran', () => {
    const args = {
      steps: [
        { action: 'click', target: '进入登录页' },
        { action: 'fill', target: '密码', text: 'hidden' },
        { action: 'click', target: '提交登录' },
      ],
    };
    const view = browserPresentation(
      'browser_act',
      args,
      'browser_act step 2 stopped (1 completed). Target is covered',
      'error'
    );
    expect(view?.steps.map((s) => s.status)).toEqual(['completed', 'failed', 'pending']);
    expect(view?.count).toBe(2);
    expect(JSON.stringify(view)).not.toContain('hidden');
    const success = browserPresentation('browser_act', args, '{"completed":3}', 'ok');
    expect(success?.count).toBe(3);
    expect(success?.steps.every((s) => s.status === 'completed')).toBe(true);
  });

  it('uses a safe page name rather than URL credentials, query or fragment', () => {
    const view = browserPresentation(
      'browser_navigate',
      { url: 'https://account:password@example.com/login?token=secret#private' },
      '{}',
      'ok'
    );
    expect(view?.label).toEqual({ key: 'Open {{target}}', target: 'example.com/login' });
    expect(JSON.stringify(view)).not.toMatch(/password|secret|private/);
    expect(browserPresentation('read', {}, '', 'ok')).toBeUndefined();
  });

  it('shows which browser ran the action only when the result receipt says so', () => {
    expect(
      browserPresentation('browser_click', { ref: 'e1' }, '{"browserTarget":"external"}', 'ok')
        ?.target
    ).toBe('external');
    expect(
      browserPresentation('browser_click', { ref: 'e1' }, '{"browserTarget":"builtin"}', 'ok')
        ?.target
    ).toBe('builtin');
    // 旧记录没有回执：不猜内置，也不看模型的描述。
    expect(
      browserPresentation('browser_click', { ref: 'e1' }, '{"tabId":"tab-1"}', 'ok')?.target
    ).toBeUndefined();
    expect(
      browserPresentation(
        'browser_click',
        { ref: 'e1', description: 'in your browser' },
        '{"browserTarget":"chrome"}',
        'ok'
      )?.target
    ).toBeUndefined();
  });

  it('carries the receipt target through a stopped batch', () => {
    const view = browserPresentation(
      'browser_act',
      { steps: [{ action: 'click', target: 'Start' }] },
      '{"kind":"browser_act_interrupted","completed":0,"step":{"ordinal":1,"delivery":"possibly-dispatched"},"error":"Browser action aborted","browserTarget":"external"}',
      'error'
    );
    expect(view?.target).toBe('external');
    expect(view?.steps.map((step) => step.status)).toEqual(['unknown']);
  });
});
