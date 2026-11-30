import { describe, expect, it } from 'vitest';
import { failRunningWork, settledRunFields } from './settle';

describe('断连后收口的运行态字段', () => {
  const fields = settledRunFields();

  it('清掉会让界面假装还在跑的每一项', () => {
    expect(fields).toMatchObject({
      spawning: false,
      modelSwitchPending: undefined,
      pendingApprovals: [],
      pendingAsks: [],
      pendingCapabilityAsks: [],
      activeOauthAsk: undefined,
      runStartedAt: undefined,
      lastOutputAt: undefined,
      toolOutputs: {},
      toolStartedAt: {},
      toolDeadlineAt: {},
      designToolActivity: undefined,
      compaction: undefined,
      abortRequested: undefined,
      rewinding: undefined,
      restoringFiles: undefined,
    });
  });

  it('不碰会话身份、正文与草稿：这些由调用点按各自语义决定', () => {
    for (const key of [
      'status',
      'error',
      'messages',
      'draftText',
      'draftImages',
      'sessionFile',
      'backgroundTasks',
      'subagents',
      'goal',
      'activeMs',
    ]) {
      expect(fields).not.toHaveProperty(key);
    }
  });

  it('每次返回新的集合，调用点改它不会互相污染', () => {
    expect(fields).not.toBe(settledRunFields());
    expect(fields.toolOutputs).not.toBe(settledRunFields().toolOutputs);
  });
});

describe('把仍在跑的工作标记为失败', () => {
  it('running 的转 failed，其余原样，且不改入参', () => {
    const tasks = [
      { id: 'a', status: 'running' as const },
      { id: 'b', status: 'done' as const },
      { id: 'c', status: 'failed' as const },
    ];
    const next = failRunningWork(tasks);
    expect(next.map((task) => task.status)).toEqual(['failed', 'done', 'failed']);
    expect(tasks[0].status).toBe('running');
  });

  it('空数组返回空数组，不返回共享引用', () => {
    const empty: { status: 'running' | 'done' | 'failed' }[] = [];
    expect(failRunningWork(empty)).not.toBe(empty);
  });
});
