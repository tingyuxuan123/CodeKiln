import type { SpawnModelConfig } from '@shared/types';
import type { AgentControlToolRequest, AgentControlToolResponse } from '@shared/types/agent';
import { describe, expect, it, vi } from 'vitest';
import { CoworkerIdleReminder, createUnifiedSubagentTool } from './subagent';

const model: SpawnModelConfig = {
  api: 'openai-completions',
  baseUrl: 'https://example.test/v1',
  apiKey: 'test',
  modelId: 'worker',
  settingsProviderId: 'provider',
};

describe('subagent unified control', () => {
  it('keeps exact model ids with thinking-like suffixes and applies the one-shot preference', async () => {
    const invoke = vi.fn(async (request: AgentControlToolRequest) => ({
      ok: true as const,
      value: request,
    }));
    const tool = createUnifiedSubagentTool({
      agentTypes: [
        {
          name: 'worker',
          tools: 'all',
          systemPrompt: '',
          description: 'work',
          allowModelOverride: true,
        },
      ],
      models: [{ name: 'P/model:high', config: model, strengths: ['design'] }],
      collaboration: { reuse: false },
      invoke,
    });
    await tool.execute(
      'a',
      { operation: 'spawn', prompt: 'p', description: 'd', strength: 'design' },
      undefined,
      undefined,
      {} as never
    );
    expect(invoke.mock.calls[0][0]).toMatchObject({ model: 'P/model:high', mode: 'task' });
    expect(invoke.mock.calls[0][0]).not.toHaveProperty('thinking');
    expect(tool.promptSnippet).not.toContain('reuse the same Agent');
    expect(tool.description).toContain('mode=task');
    const off = createUnifiedSubagentTool({
      agentTypes: [],
      models: [],
      collaboration: { mode: 'off' },
      invoke,
    });
    expect(off.description).not.toContain('spawn');
    expect(off.promptSnippet).not.toContain('spawn');
  });
  it('binds an unambiguous configured strength before schema validation and returns the real model choice', async () => {
    const invoke = vi.fn(async () => ({
      ok: true as const,
      value: { agentId: 'a', runId: 'r', status: 'running' },
    }));
    const tool = createUnifiedSubagentTool({
      agentTypes: [
        {
          name: 'worker',
          tools: 'all',
          systemPrompt: '',
          description: 'work',
          allowModelOverride: true,
        },
      ],
      models: [
        { name: 'P/build', config: model, strengths: ['implementation'] },
        { name: 'Q/audit', config: { ...model, modelId: 'audit' }, strengths: ['review'] },
      ],
      invoke,
    });
    const raw = {
      operation: 'spawn',
      description: 'review',
      prompt: 'inspect',
      strength: ' review ',
      model: '',
      modelReason: '  Independent review  ',
    };
    const normalized = tool.prepareArguments!(raw);
    expect(normalized).toMatchObject({
      model: 'Q/audit',
      strength: 'review',
      modelReason: 'Independent review',
    });
    expect(tool.prepareArguments!(normalized)).toEqual(normalized);
    expect(JSON.stringify(tool.parameters)).toContain('Q/audit: [review]');
    const response = await tool.execute('s', normalized, undefined, undefined, {} as never);
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ model: 'Q/audit' }), undefined);
    expect(response.details).toMatchObject({
      selection: { model: 'Q/audit', strength: 'review', reason: 'Independent review' },
    });
    expect(JSON.stringify(response.details)).not.toContain('example.test');
    expect(() => tool.prepareArguments!({ ...raw, model: 'P/build' })).toThrow(/strength/);
    expect(() => tool.prepareArguments!({ ...raw, strength: 'unknown' })).toThrow();
    expect(() => tool.prepareArguments!({ ...raw, modelReason: 'x'.repeat(161) })).toThrow();
  });

  it('ambiguous matches never guess a model, explicit selection and fixed bindings still win', () => {
    const tool = createUnifiedSubagentTool({
      agentTypes: [
        {
          name: 'worker',
          description: 'work',
          systemPrompt: '',
          tools: 'all',
          allowModelOverride: true,
        },
        {
          name: 'bound',
          description: 'bound',
          systemPrompt: '',
          tools: 'readonly',
          allowModelOverride: false,
        },
      ],
      models: ['a', 'b'].map((name) => ({ name, config: model, strengths: ['review'] })),
      invoke: vi.fn(),
    });
    const raw = { operation: 'spawn', description: 'd', prompt: 'p', strength: 'review' };
    expect(() => tool.prepareArguments!(raw)).toThrow(/model/);
    expect(tool.prepareArguments!({ ...raw, model: 'b' })).toMatchObject({ model: 'b' });
    expect(() => tool.prepareArguments!({ ...raw, agent_type: 'bound' })).toThrow();
    expect(
      tool.prepareArguments!({ ...raw, strength: '', modelReason: ' ', agent_type: 'bound' })
    ).not.toHaveProperty('model');
  });

  it('deep work asks for independent evidence without claiming diversity from one model; off keeps report access', async () => {
    const invoke = vi.fn(async () => ({ ok: true as const, value: {} }));
    const deps = { agentTypes: [], models: [], invoke };
    const deep = createUnifiedSubagentTool({
      ...deps,
      collaboration: { mode: 'deep', maxRevisions: 0, peerMessages: false },
    });
    const rules = deep.promptGuidelines?.join('\n') ?? '';
    expect(rules).toContain('independent');
    expect(rules).toContain('Do not claim cross-model');
    expect(rules).toContain('No automatic rework');
    const off = createUnifiedSubagentTool({ ...deps, collaboration: { mode: 'off' } });
    await expect(
      off.execute(
        'a',
        { operation: 'spawn', prompt: 'x', description: 'd' },
        undefined,
        undefined,
        {} as never
      )
    ).rejects.toThrow();
    await off.execute('b', { operation: 'report', runId: 'r' }, undefined, undefined, {} as never);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('等待完成明确提示 report 读取正文，不能重复 wait/list 猜结果', async () => {
    const invoke = vi.fn(async () => ({
      ok: true as const,
      value: { runs: [{ runId: 'r1', status: 'succeeded' }], timedOut: false, interrupted: false },
    }));
    const tool = createUnifiedSubagentTool({ agentTypes: [], models: [], invoke });
    const result = await tool.execute(
      'wait',
      { operation: 'wait', runId: 'r1' },
      undefined,
      undefined,
      {} as never
    );
    expect(result.details).toMatchObject({
      note: expect.stringMatching(/operation=report.*runId/),
    });
    expect(JSON.stringify(result.details)).toMatch(/even if.*closed/i);
    expect(tool.promptGuidelines?.join('\n')).toMatch(/wait.*status.*report/i);
  });
  it('normalizes model thinking before the typed Main invocation', async () => {
    const invoke = vi.fn(async (request) => ({ ok: true as const, value: request }));
    const tool = createUnifiedSubagentTool({
      agentTypes: [],
      models: [{ name: 'Provider/worker', config: model }],
      invoke,
    });
    await tool.execute(
      'call-1',
      {
        operation: 'spawn',
        description: 'implement',
        prompt: 'implement',
        model: 'Provider/worker:high',
      },
      undefined,
      undefined,
      {} as never
    );
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'Provider/worker', thinking: 'high', wait: false }),
      undefined
    );
  });

  it('后台 spawn / send 回执带知识边界 note；wait 拿到结果时不带', async () => {
    const invoke = vi.fn(async (request: AgentControlToolRequest) => ({
      ok: true as const,
      value:
        request.operation === 'spawn' && request.wait
          ? {
              agentId: 'a1',
              runId: 'r1',
              mode: 'task',
              status: 'running',
              report: { runs: [], timedOut: false, interrupted: false },
            }
          : { agentId: 'a1', runId: 'r1', mode: 'task', status: 'running' },
    }));
    const tool = createUnifiedSubagentTool({ agentTypes: [], models: [], invoke });
    const run = (params: Record<string, unknown>) =>
      tool.execute('call', params, undefined, undefined, {} as never);
    const spawned = await run({ operation: 'spawn', description: 'd', prompt: 'p' });
    expect(spawned.details).toMatchObject({
      agentId: 'a1',
      note: expect.stringContaining('You know nothing about its results'),
    });
    expect(JSON.stringify(spawned.content)).toContain('do not mention them to the user');
    const sent = await run({ operation: 'send', agentId: 'a1', message: 'more' });
    expect(sent.details).toMatchObject({
      note: expect.stringContaining('You know nothing about its results'),
    });
    const waited = await run({ operation: 'spawn', description: 'd', prompt: 'p', wait: true });
    expect(JSON.stringify(waited.details)).not.toContain('You know nothing');
  });

  it('工具指引写明不得编造结果、用户追问时报状态、不要重复委派的工作', () => {
    const tool = createUnifiedSubagentTool({ agentTypes: [], models: [], invoke: vi.fn() });
    const guidelines = (tool.promptGuidelines ?? []).join('\n');
    expect(guidelines).toMatch(/Never fabricate or predict/);
    expect(guidelines).toMatch(/still running/);
    expect(guidelines).toMatch(/Once you've delegated/);
    expect(guidelines).toMatch(/smart colleague/);
  });

  it('小任务优先本线程完成，不为一次简单检查扇出多个子代理', () => {
    const tool = createUnifiedSubagentTool({ agentTypes: [], models: [], invoke: vi.fn() });
    const guidelines = (tool.promptGuidelines ?? []).join('\n');
    expect(guidelines).toContain('Default to doing the work yourself in this thread');
    expect(guidelines).toContain('Do not fan out several subagents for one small task');
    expect(guidelines).toContain('one well-briefed subagent');
  });

  it('工具明确默认保留上下文，同一工作返工先 send 原代理，不因回复用户而解雇', () => {
    const tool = createUnifiedSubagentTool({ agentTypes: [], models: [], invoke: vi.fn() });
    expect(tool.description).toMatch(/default.*coworker/i);
    expect(tool.promptSnippet).toContain('Default spawn mode=coworker');
    const mode = (tool.parameters as { properties: { mode: { description: string } } }).properties
      .mode;
    expect(mode.description).toMatch(/default.*coworker/i);
    const guidelines = (tool.promptGuidelines ?? []).join('\n');
    expect(guidelines).toMatch(/revisions.*user feedback.*send.*same agentId/i);
    expect(guidelines).toMatch(/list.*before spawning a replacement/i);
    expect(guidelines).toMatch(/Do not dismiss.*Run ended.*replied to the user/i);
    expect(guidelines).toMatch(/explicit.*mode=task.*one-shot/i);
    expect(guidelines).not.toContain('for follow-ups spawn a new one');
  });
});

describe('CoworkerIdleReminder', () => {
  type Child = { name: string; running: boolean };
  const spawn = (mode: 'task' | 'coworker'): AgentControlToolRequest => ({
    operation: 'spawn',
    mode,
    description: 'review',
    prompt: 'look',
    wait: false,
  });
  const receipt = (agentId: string, runId: string): AgentControlToolResponse => ({
    ok: true,
    value: { agentId, runId, mode: 'coworker', status: 'running' },
  });
  /** worker 按 Main 下发的 runId 找子会话 */
  const byRun = (children: Map<string, Child>) => (runIds: ReadonlySet<string>) =>
    [...runIds].map((runId) => children.get(runId)).find(Boolean) ?? null;
  const takeTimes = (
    reminder: CoworkerIdleReminder,
    times: number,
    lookup: (runIds: ReadonlySet<string>) => Child | null
  ) => Array.from({ length: times }, () => reminder.take(lookup)).flat();

  it('只提醒主 agent 自己雇的 coworker；task 与失败的 spawn 不登记', () => {
    const reminder = new CoworkerIdleReminder(2);
    reminder.observe(spawn('task'), {
      ok: true,
      value: { agentId: 't1', runId: 'r1', mode: 'task', status: 'running' },
    });
    reminder.observe(spawn('coworker'), { ok: false, code: 'mode-disabled', error: 'off' });
    expect(takeTimes(reminder, 5, () => ({ name: 'x', running: false }))).toEqual([]);
  });

  it('闲置超过阈值才提醒，带上队员名和 agentId；正在跑的不算闲置', () => {
    const reminder = new CoworkerIdleReminder(2);
    const child = { name: 'reviewer-1a2b3c4d', running: true };
    const lookup = byRun(new Map([['r1', child]]));
    reminder.observe(spawn('coworker'), receipt('a1', 'r1'));
    expect(takeTimes(reminder, 5, lookup)).toEqual([]);
    child.running = false;
    expect(takeTimes(reminder, 2, lookup)).toEqual([]);
    const [text] = reminder.take(lookup);
    expect(text).toContain('reviewer-1a2b3c4d');
    expect(text).toContain('agentId a1');
    expect(text).toContain('3 tool calls');
    expect(text).toContain('operation=dismiss');
    expect(text).toContain('awaiting user feedback');
    expect(text).toContain('keep it for follow-up work');
  });

  it('发消息或读结果算使用并重新计数；提醒后又被使用，下次间隔翻倍', () => {
    const reminder = new CoworkerIdleReminder(2);
    const child = { name: 'reviewer-1a2b3c4d', running: false };
    const lookup = byRun(new Map([['r1', child]]));
    reminder.observe(spawn('coworker'), receipt('a1', 'r1'));
    takeTimes(reminder, 2, lookup);
    reminder.observe({ operation: 'report', runId: 'r1' }, { ok: true, value: {} });
    expect(takeTimes(reminder, 2, lookup)).toEqual([]);
    expect(reminder.take(lookup)).toHaveLength(1);
    reminder.observe(
      { operation: 'message', to: 'a1', text: 'next' },
      { ok: true, value: { agentId: 'a1', runId: 'r2', delivery: 'next', status: 'queued' } }
    );
    reminder.observe(
      { operation: 'wait', runIds: ['r2'], until: 'all' },
      { ok: true, value: { runs: [], timedOut: false, interrupted: false } }
    );
    expect(takeTimes(reminder, 6, lookup)).toEqual([]);
    expect(reminder.take(lookup)).toHaveLength(1);
  });

  it('解雇或子会话已不在后不再提醒；尚未对上子会话时先保留登记', () => {
    const reminder = new CoworkerIdleReminder(1);
    const children = new Map<string, Child>([
      ['r1', { name: 'a', running: false }],
      ['r2', { name: 'b', running: false }],
    ]);
    const lookup = byRun(children);
    reminder.observe(spawn('coworker'), receipt('a1', 'r1'));
    reminder.observe(spawn('coworker'), receipt('a2', 'r2'));
    reminder.observe(spawn('coworker'), receipt('a3', 'r3'));
    reminder.observe({ operation: 'dismiss', agentId: 'a1' }, { ok: true, value: {} });
    reminder.take(lookup);
    children.delete('r2');
    expect(takeTimes(reminder, 3, lookup)).toEqual([]);
    children.set('r3', { name: 'c', running: false });
    const texts = takeTimes(reminder, 2, lookup);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('agentId a3');
    expect(texts[0]).not.toMatch(/agentId a[12]/);
  });
});
