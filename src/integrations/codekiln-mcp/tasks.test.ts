import { describe, expect, it } from 'vitest';
import { type HostRequest, RemoteRpcError } from './host';
import { createTaskTools } from './tasks';

const target = {
  projectIds: ['approved-project'] as string[] | 'all',
};
const createdTarget = {
  projectId: 'approved-project',
  modelPresetId: 'testing',
};
const start = { modelPresetId: 'testing', wait: false };
const taskId = 'session-created-for-tests';
const created = { accepted: true, sessionId: taskId, ...createdTarget };

function live(status: string, messages: object[] = [], pending = false) {
  return {
    ok: true,
    source: 'live',
    snapshot: {
      identity: { sessionId: taskId },
      status,
      messages,
      ...(pending ? { pendingApprovals: [{}] } : {}),
    },
  };
}

function fixture() {
  let body: unknown = live('idle');
  let promptError: Error | undefined;
  let creationError: Error | undefined;
  let abortError: Error | undefined;
  const calls: string[] = [];
  const request: HostRequest = async (method, params) => {
    calls.push(method);
    if (method === 'sessions.create') {
      expect(params).toEqual(createdTarget);
      if (creationError) throw creationError;
      return created;
    }
    expect(params.sessionId).toBe(taskId);
    if (method === 'sessions.prompt') {
      expect(params.text).toMatch(/测试/);
      if (promptError) throw promptError;
    }
    if (method === 'sessions.abort' && abortError) throw abortError;
    if (method === 'sessions.open') return body;
    return { accepted: true };
  };
  return {
    call: createTaskTools(target, request),
    calls,
    setBody: (next: unknown) => {
      body = next;
    },
    rejectPrompt: (error: Error = new Error('transport disconnected')) => {
      promptError = error;
    },
    rejectCreate: (error: Error | undefined) => {
      creationError = error;
    },
    rejectAbort: (error: Error | undefined) => {
      abortError = error;
    },
  };
}

describe('CodeKiln test-only MCP', () => {
  it('rejects workspace, command, and session overrides before touching the Host', async () => {
    const { call, calls } = fixture();
    await expect(call('codekiln_run_tests', { projectId: 'other' })).rejects.toThrow();
    await expect(call('codekiln_run_tests', { command: 'pnpm test' })).rejects.toThrow();
    await expect(
      call('codekiln_run_tests', { ...start, providerId: 'arbitrary' })
    ).rejects.toThrow();
    await expect(call('codekiln_run_tests')).rejects.toThrow(/codekiln_list_models/);
    await expect(call('codekiln_task_status', { taskId: 'foreign-session' })).rejects.toThrow();
    await expect(call('codekiln_cancel_task', { taskId: 'foreign-session' })).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('returns acceptance, then observes waits and completion without returning the transcript', async () => {
    const { call, calls, setBody } = fixture();
    expect(await call('codekiln_run_tests', start)).toEqual({ taskId, status: 'accepted' });
    expect(calls).toEqual(['sessions.create', 'sessions.prompt']);
    expect(await call('codekiln_task_status', { taskId: ` ${taskId} ` })).toEqual({
      taskId,
      status: 'accepted',
    });
    setBody(live('running', [], true));
    expect(await call('codekiln_task_status', { taskId })).toEqual({
      taskId,
      status: 'waiting-for-user',
    });
    setBody(
      live('idle', [
        { role: 'toolResult', content: [{ type: 'text', text: 'raw console output' }] },
        {
          role: 'assistant',
          stopReason: 'stop',
          content: [
            { type: 'thinking', text: 'private reasoning' },
            { type: 'text', text: '测试命令退出码为 1。' },
          ],
        },
      ])
    );
    expect(await call('codekiln_task_status', { taskId })).toEqual({
      taskId,
      status: 'finished',
      summary: '测试命令退出码为 1。',
    });
  });

  it('keeps one active session and distinguishes a stop request from observed cancellation', async () => {
    const { call, calls, setBody } = fixture();
    const first = call('codekiln_run_tests', start);
    await expect(call('codekiln_run_tests', start)).rejects.toThrow();
    await first;
    setBody(live('running'));
    expect(await call('codekiln_cancel_task', { taskId })).toEqual({
      taskId,
      status: 'cancel-requested',
    });
    expect(calls.filter((entry) => entry === 'sessions.abort')).toHaveLength(1);
    expect(await call('codekiln_task_status', { taskId })).toEqual({
      taskId,
      status: 'cancel-requested',
    });
    setBody(live('idle', [{ role: 'assistant', stopReason: 'aborted', content: [] }]));
    expect(await call('codekiln_task_status', { taskId })).toEqual({ taskId, status: 'cancelled' });
  });

  it('does not resend a prompt or replace a session whose delivery is unknown', async () => {
    const { call, calls, rejectPrompt } = fixture();
    rejectPrompt();
    expect(await call('codekiln_run_tests', start)).toEqual({ taskId, status: 'delivery-unknown' });
    await expect(call('codekiln_run_tests', start)).rejects.toThrow();
    expect(calls).toEqual(['sessions.create', 'sessions.prompt']);
  });

  it('distinguishes a Host denial from a lost creation receipt', async () => {
    const denied = fixture();
    denied.rejectCreate(new RemoteRpcError('FORBIDDEN'));
    await expect(denied.call('codekiln_run_tests', start)).rejects.toThrow();
    denied.rejectCreate(new RemoteRpcError('COMMAND_REJECTED'));
    await expect(denied.call('codekiln_run_tests', start)).rejects.toThrow();
    denied.rejectCreate(new RemoteRpcError('NOT_AVAILABLE'));
    await expect(denied.call('codekiln_run_tests', start)).rejects.toThrow();
    denied.rejectCreate(undefined);
    await expect(denied.call('codekiln_run_tests', start)).resolves.toEqual({
      taskId,
      status: 'accepted',
    });
    expect(denied.calls).toEqual([
      'sessions.create',
      'sessions.create',
      'sessions.create',
      'sessions.create',
      'sessions.prompt',
    ]);

    const uncertain = fixture();
    uncertain.rejectCreate(new RemoteRpcError('OUTCOME_UNKNOWN'));
    await expect(uncertain.call('codekiln_run_tests', start)).rejects.toThrow();
    await expect(uncertain.call('codekiln_run_tests', start)).rejects.toThrow();
    expect(uncertain.calls).toEqual(['sessions.create']);

    const disconnected = fixture();
    disconnected.rejectCreate(new Error('transport disconnected'));
    await expect(disconnected.call('codekiln_run_tests', start)).rejects.toThrow();
    await expect(disconnected.call('codekiln_run_tests', start)).rejects.toThrow();
    expect(disconnected.calls).toEqual(['sessions.create']);
  });

  it('treats confirmed prompt and abort rejections as definitive rather than unknown', async () => {
    const rejectedPrompt = fixture();
    rejectedPrompt.rejectPrompt(new RemoteRpcError('COMMAND_REJECTED'));
    await expect(rejectedPrompt.call('codekiln_run_tests', start)).resolves.toEqual({
      taskId,
      status: 'failed',
    });

    const unknownPrompt = fixture();
    unknownPrompt.rejectPrompt(new RemoteRpcError('OUTCOME_UNKNOWN'));
    await expect(unknownPrompt.call('codekiln_run_tests', start)).resolves.toEqual({
      taskId,
      status: 'delivery-unknown',
    });

    const rejectedAbort = fixture();
    await rejectedAbort.call('codekiln_run_tests', start);
    rejectedAbort.setBody(live('running'));
    rejectedAbort.rejectAbort(new RemoteRpcError('COMMAND_REJECTED'));
    await expect(rejectedAbort.call('codekiln_cancel_task', { taskId })).rejects.toMatchObject({
      code: 'COMMAND_REJECTED',
    });
    rejectedAbort.rejectAbort(undefined);
    await expect(rejectedAbort.call('codekiln_cancel_task', { taskId })).resolves.toEqual({
      taskId,
      status: 'cancel-requested',
    });
  });

  it('reaches terminal states for tail snapshots, empty assistant replies, trailing non-assistant entries, and interrupted tool loops', async () => {
    const coldCancel = fixture();
    await coldCancel.call('codekiln_run_tests', start);
    coldCancel.setBody(live('running'));
    await coldCancel.call('codekiln_cancel_task', { taskId });
    coldCancel.setBody({ ok: true, source: 'tail', messages: [{ role: 'user', content: [] }] });
    await expect(coldCancel.call('codekiln_task_status', { taskId })).resolves.toEqual({
      taskId,
      status: 'cancelled',
    });

    const emptyReply = fixture();
    await emptyReply.call('codekiln_run_tests', start);
    emptyReply.setBody(live('idle', [{ role: 'assistant', stopReason: 'stop', content: [] }]));
    await expect(emptyReply.call('codekiln_task_status', { taskId })).resolves.toEqual({
      taskId,
      status: 'finished',
    });

    const trailingNotice = fixture();
    await trailingNotice.call('codekiln_run_tests', start);
    trailingNotice.setBody(
      live('idle', [
        { role: 'user', content: [{ type: 'text', text: 'run tests' }] },
        {
          role: 'assistant',
          stopReason: 'stop',
          content: [{ type: 'text', text: '全部 12 项测试通过。' }],
        },
        { role: 'compactionSummary', summary: 'compacted' },
      ])
    );
    await expect(trailingNotice.call('codekiln_task_status', { taskId })).resolves.toEqual({
      taskId,
      status: 'finished',
      summary: '全部 12 项测试通过。',
    });

    const interruptedTool = fixture();
    await interruptedTool.call('codekiln_run_tests', start);
    interruptedTool.setBody(
      live('idle', [
        { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: 'running' }] },
        { role: 'toolResult', content: [{ type: 'text', text: 'output' }] },
      ])
    );
    await expect(interruptedTool.call('codekiln_task_status', { taskId })).resolves.toEqual({
      taskId,
      status: 'failed',
    });
  });

  it('lists authorized local projects and resolves project dynamically from roots or explicit project argument', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    let roots = ['EnsoCode'];
    const call = createTaskTools(
      { projectIds: 'all' },
      async (method, params) => {
        calls.push({ method, params });
        if (method === 'catalog.get') {
          return {
            projects: [
              { id: 'proj-enso', name: 'EnsoCode', alias: 'CodeKiln', path: '/secret/path' },
              { id: 'proj-app', name: 'xc-app-new', path: '/secret/app' },
              { id: 'proj-ssh', name: 'remote-box', kind: 'ssh' },
              { id: 'proj-arch', name: 'old', archived: true },
            ],
            providers: [],
          };
        }
        if (method === 'sessions.create') {
          return {
            accepted: true,
            sessionId: `session-${String(params.projectId)}`,
            projectId: params.projectId,
            modelPresetId: params.modelPresetId,
          };
        }
        if (method === 'sessions.open') {
          return {
            ok: true,
            source: 'live',
            snapshot: {
              identity: { sessionId: params.sessionId },
              status: 'idle',
              messages: [
                { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] },
              ],
            },
          };
        }
        return { accepted: true };
      },
      async () => roots
    );

    await expect(call('codekiln_list_projects')).resolves.toEqual({
      projects: [
        { projectId: 'proj-enso', name: 'EnsoCode', alias: 'CodeKiln' },
        { projectId: 'proj-app', name: 'xc-app-new' },
      ],
    });

    await expect(call('codekiln_run_tests', start)).resolves.toEqual({
      taskId: 'session-proj-enso',
      status: 'accepted',
    });
    expect(calls.find((c) => c.method === 'sessions.create')?.params).toEqual({
      projectId: 'proj-enso',
      modelPresetId: 'testing',
    });

    // Finish first task, then switch project via explicit argument without roots.
    await expect(
      call('codekiln_task_status', { taskId: 'session-proj-enso' })
    ).resolves.toMatchObject({ status: 'finished' });
    roots = [];
    await expect(call('codekiln_run_tests', start)).rejects.toThrow(/未能自动识别/);
    await expect(call('codekiln_run_tests', { ...start, project: 'xc-app-new' })).resolves.toEqual({
      taskId: 'session-proj-app',
      status: 'accepted',
    });
  });
});
