import { type JsonObject, validateToolArguments } from '@earendil-works/pi-ai';
import type { JsonSchema } from '@shared/capabilities/types';
import { parseAgentCommand, parseAgentWorkerEvent } from '@shared/types/agent';
import { expect, it, vi } from 'vitest';
import { matchesJsonSchema } from '../../tooling/jsonSchemaMatch';

import * as mod from './memoryWrite';

const identity = {
  sessionId: 'cba46065-148c-42ca-9d27-3c4e31fb6553',
  generation: '7858d6a9-e5cd-4e93-a9a7-308d3c111566',
};
const requestId = '65e8c8ba-da20-4402-aa51-078e1f95af2a';
const request = {
  scope: 'project',
  op: 'create',
  entry: { kind: 'note', title: 'Title', body: 'Body', sources: [`s${identity.sessionId}/m00001`] },
};
const receipt = {
  state: 'created',
  id: 'n0001',
  ref: `project:${'a'.repeat(64)}:n0001`,
  content_hash: '4'.repeat(64),
};
it('模型只能选择作用域，字段说明区分创建与修改', () => {
  const tool = mod.createMemoryWriteTool(identity.sessionId, vi.fn());
  const schema = tool.parameters as unknown as JsonSchema;
  const fields = schema.properties!;
  expect(fields).not.toHaveProperty('project_id');
  expect(matchesJsonSchema(schema, { ...request, project_id: 'another' })).toBe(false);
  for (const object of [schema, fields.entry]) {
    for (const [name, field] of Object.entries(object.properties!)) {
      expect(field.description, name).toMatch(/\S/);
      if (field.type === 'string' && !object.required?.includes(name))
        expect(field.minLength, name).toBeUndefined();
    }
  }
  for (const field of [fields.id, fields.expected_hash]) {
    expect(field.description).toMatch(/omit.*create/i);
    expect(field.description).toMatch(/update.*invalidate/i);
  }
  expect(fields.id.description).toContain('n0001');
  expect(fields.expected_hash.description).toMatch(/read_context.*snapshot_revision/);
});
it('在 pi 校验前清除可选空白占位，不改变实际正文或来源', async () => {
  const write = vi.fn().mockResolvedValue(receipt);
  const tool = mod.createMemoryWriteTool(identity.sessionId, write);
  const entry = { ...request.entry, body: '  Body\n' };
  const prepared = tool.prepareArguments!({
    ...request,
    project_id: ' \t',
    id: ' ',
    expected_hash: '\n',
    reason: '　',
    entry: { ...entry, sources: ['m00001'], audience: ' ', quote: ' ', quote_ref: '\t' },
  });
  expect(prepared).toEqual({ ...request, entry });
  const args = validateToolArguments(tool, {
    type: 'toolCall',
    id: 'call',
    name: tool.name,
    arguments: prepared as JsonObject,
  });
  await tool.execute('call', args, undefined, undefined, undefined as never);
  expect(write).toHaveBeenCalledWith({ ...request, entry }, undefined);
});
it('不把显式项目或创建时自填的标识静默改写为当前项目的新记忆', async () => {
  const write = vi.fn().mockResolvedValue(receipt);
  const tool = mod.createMemoryWriteTool(identity.sessionId, write);
  for (const project_id of ['/workspace', '.', 'another', 'b'.repeat(64)]) {
    expect(() => tool.prepareArguments!({ ...request, project_id })).toThrow(/omit project_id/i);
  }
  await expect(
    tool.execute('call', { ...request, id: 'new' }, undefined, undefined, undefined as never)
  ).rejects.toThrow(/create.*omit id/i);
  expect(write).not.toHaveBeenCalled();
});
it('never echoes a secret field and never marks an invalid Main receipt as a successful write', async () => {
  const tool = mod.createMemoryWriteTool(identity.sessionId, async () => ({ provider: 'private' }));
  const raw = { ...request, entry: { ...request.entry, [`sk-${'a'.repeat(32)}`]: 'value' } };
  await expect(
    tool.execute('call', raw as never, undefined, undefined, undefined as never)
  ).rejects.toThrow(/^secret pattern detected/);
  await expect(
    tool.execute('call', request as never, undefined, undefined, undefined as never)
  ).rejects.toThrow(/receipt/);
  for (const id of ['n00001', 'n9007199254740992']) {
    await expect(
      tool.execute(
        'call',
        { scope: 'project', op: 'invalidate', id, expected_hash: 'a'.repeat(64) } as never,
        undefined,
        undefined,
        undefined as never
      )
    ).rejects.toThrow(/memory ID/);
  }
});
it('RPCs carry exact identities, reject unknown fields and unsafe operations', () => {
  const cancel = { type: 'context-remote-query', cancel: true, identity, requestId };
  expect(parseAgentWorkerEvent(cancel)).toEqual(cancel);
  for (const bad of [
    { cancel: false },
    { identity: { sessionId: identity.sessionId } },
    { requestId: '' },
    { args: {} },
    { tool: 'search_context' },
  ]) {
    expect(parseAgentWorkerEvent({ ...cancel, ...bad })).toBeNull();
  }
  for (const item of [
    { type: 'memory-write', request },
    { type: 'memory-resident' },
    { type: 'context-remote-query', tool: 'resolve-source', args: { ref: 'm00001' } },
    {
      type: 'context-remote-query',
      tool: 'search_context',
      args: { scope: 'memory', terms: ['a'] },
    },
  ]) {
    const event = { ...item, requestId, identity };
    expect(parseAgentWorkerEvent(event)).toEqual(event);
    for (const bad of [
      { path: 'a' },
      { requestId: '' },
      { identity: { sessionId: identity.sessionId } },
      { tool: 'arbitrary' },
    ])
      expect(parseAgentWorkerEvent({ ...event, ...bad })).toBeNull();
  }
  const command = {
    type: 'memory-rpc-result',
    identity,
    requestId,
    result: { ok: true, value: receipt },
  };
  expect(parseAgentCommand(command)).toEqual(command);
  for (const bad of [
    { path: 'x' },
    { result: { ok: false } },
    { result: { ok: true } },
    { identity: { generation: 2 } },
  ])
    expect(parseAgentCommand({ ...command, ...bad })).toBeNull();
});
it('normalizes before validation without letting nonempty illegal fields through and persists qualified sources', async () => {
  expect(mod).toBeDefined();
  const write = vi.fn().mockResolvedValue(receipt);
  const tool = mod.createMemoryWriteTool(identity.sessionId, write);
  const raw = {
    ...request,
    id: '',
    expected_hash: null,
    reason: '',
    project_id: null,
    entry: {
      ...request.entry,
      sources: ['m00001'],
      applies: '',
      audience: null,
      quote_ref: null,
      quote: '',
      backends: [],
      evidence: [],
      why_long_term: null,
    },
  };
  const args = tool.prepareArguments!(raw as never);
  expect(tool.prepareArguments!(args)).toEqual(args);
  expect(matchesJsonSchema(tool.parameters as unknown as JsonSchema, args)).toBe(true);
  const result = await tool.execute('call', args, undefined, undefined, undefined as never);
  expect(result.details).toEqual(receipt);
  expect(write).toHaveBeenCalledWith(request, undefined);
  for (const field of [
    { quote: 'not allowed' },
    { sources: ['../escape'] },
    { status: 'active' },
    { raw: 'provider' },
  ]) {
    await expect(
      tool.execute(
        'call',
        { ...raw, entry: { ...raw.entry, ...field } } as never,
        undefined,
        undefined,
        undefined as never
      )
    ).rejects.toThrow();
  }
  expect(write).toHaveBeenCalledTimes(1);
});
it('late or wrong-generation replies cannot resolve another request; abort revokes pending requests', async () => {
  expect(mod).toBeDefined();
  const emit = vi.fn();
  const rpc = new mod.MemoryClient(emit);
  const active = rpc.call(identity, { type: 'memory-resident' });
  const reply = {
    type: 'memory-rpc-result' as const,
    identity,
    requestId: emit.mock.calls[0][0].requestId,
    result: { ok: true as const, value: receipt },
  };
  expect(rpc.resolve({ ...reply, identity: { ...identity, generation: requestId } })).toBe(false);
  expect(rpc.resolve(reply)).toBe(true);
  expect(rpc.resolve(reply)).toBe(false);
  await expect(active).resolves.toEqual(receipt);
  const abort = new AbortController();
  const pending = rpc.call(identity, { type: 'memory-resident' }, abort.signal);
  abort.abort();
  await expect(pending).rejects.toThrow();
  expect(rpc.resolve({ ...reply, requestId: emit.mock.calls[1][0].requestId })).toBe(false);
});
it.each(['timeout', 'abort', 'release'])(
  '查询 %s 时通知 Main 停止同代请求，迟到回执无效',
  async (reason) => {
    vi.useFakeTimers();
    try {
      const emit = vi.fn();
      const client = new mod.MemoryClient(emit);
      const controller = new AbortController();
      const active = client.call(
        identity,
        {
          type: 'context-remote-query',
          tool: 'search_context',
          args: { scope: 'tasks', terms: ['test'] },
        },
        controller.signal
      );
      const { requestId } = emit.mock.calls[0][0];
      const rejected = expect(active).rejects.toThrow();
      if (reason === 'timeout') vi.advanceTimersByTime(30_000);
      if (reason === 'abort') controller.abort();
      if (reason === 'release') client.release(identity);
      await rejected;
      controller.abort();
      client.release(identity);
      expect(emit.mock.calls.slice(1)).toEqual([
        [{ type: 'context-remote-query', cancel: true, identity, requestId }],
      ]);
      expect(
        client.resolve({
          type: 'memory-rpc-result',
          identity,
          requestId,
          result: { ok: true, value: {} },
        })
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  }
);

it('rewind protects successful durable writes only from the selected turn forwards', () => {
  expect(mod).toBeDefined();
  const write = {
    type: 'message',
    message: { role: 'toolResult', toolName: 'memory_write', isError: false, details: receipt },
  };
  const u = { type: 'message', id: '1', message: { role: 'user' } };
  const next = { ...u, id: '2' };
  expect(mod.rewindIncludesMemoryWrite([u, write, next], '1')).toBe(true);
  expect(mod.rewindIncludesMemoryWrite([u, write, next], '2')).toBe(false);
  expect(
    mod.rewindIncludesMemoryWrite(
      [u, { ...write, message: { ...write.message, isError: true } }, next],
      '1'
    )
  ).toBe(false);
});
