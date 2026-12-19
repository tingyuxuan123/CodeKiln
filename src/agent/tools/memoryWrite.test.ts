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
