import { randomUUID } from 'node:crypto';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { SessionIdentity } from '@shared/builtinAgents';
import { parseObjectRef } from '@shared/contextEngine';
import type { MemoryAction, MemoryRequest, MemoryResult } from '@shared/memory/rpc';
import { assertNoSecrets } from '@shared/memory/secretScan';
import type { MemoryWriteRequest } from '@shared/memory/types';
import { isMemoryReceipt, parseMemoryWriteRequest } from '@shared/memory/validate';
import { Type } from 'typebox';

const isSameGeneration = (a: SessionIdentity, b: SessionIdentity) =>
  a.sessionId === b.sessionId && a.generation === b.generation;
export class MemoryClient {
  private readonly pending = new Map<
    string,
    { identity: SessionIdentity; finish: (result: MemoryResult['result']) => void }
  >();
  constructor(private readonly emit: (event: MemoryRequest) => void) {}
  call(identity: SessionIdentity, action: MemoryAction, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(new Error('Memory request cancelled'));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (result: MemoryResult['result']) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.pending.delete(requestId);
        if (result.ok) resolve(result.value);
        else
          reject(
            new Error([result.code, result.error, result.read_with].filter(Boolean).join(': '))
          );
      };
      const abort = () => finish({ ok: false, error: 'Memory request cancelled' });
      const timer = setTimeout(
        () => finish({ ok: false, error: 'Memory request timed out' }),
        30000
      );
      this.pending.set(requestId, { identity, finish });
      signal?.addEventListener('abort', abort, { once: true });
      try {
        this.emit({ ...action, identity, requestId });
      } catch {
        finish({ ok: false, error: 'Memory transport unavailable' });
      }
    });
  }
  resolve(reply: MemoryResult) {
    const pending = this.pending.get(reply.requestId);
    if (!pending || !isSameGeneration(pending.identity, reply.identity)) return false;
    pending.finish(reply.result);
    return true;
  }
  release(identity: SessionIdentity) {
    for (const request of this.pending.values())
      if (isSameGeneration(identity, request.identity))
        request.finish({ ok: false, error: 'Session released' });
  }
}

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
export function rewindIncludesMemoryWrite(branch: readonly unknown[], target: string) {
  const index = branch.findIndex((e) => object(e) && e.id === target);
  return (
    index >= 0 &&
    branch.slice(index + 1).some((e) => {
      if (!object(e)) return false;
      if (e.type === 'custom' && e.customType === 'enso.memory-written') return true;
      return (
        e.type === 'message' &&
        object(e.message) &&
        e.message.role === 'toolResult' &&
        e.message.toolName === 'memory_write' &&
        e.message.isError !== true &&
        object(e.message.details) &&
        typeof e.message.details.content_hash === 'string'
      );
    })
  );
}
const optional = () => Type.Optional(Type.String({ minLength: 1 }));
const strings = () => Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 128 }));
const schema = Type.Object(
  {
    scope: Type.String({ enum: ['project', 'global'] }),
    project_id: optional(),
    op: Type.String({ enum: ['create', 'update', 'invalidate'] }),
    id: optional(),
    expected_hash: optional(),
    reason: optional(),
    entry: Type.Optional(
      Type.Object(
        {
          kind: Type.String({ enum: ['note', 'user_rule', 'proposal'] }),
          title: Type.String({ minLength: 1, maxLength: 80 }),
          body: Type.String({ maxLength: 65536 }),
          sources: strings(),
          quote: optional(),
          quote_ref: optional(),
          why_long_term: optional(),
          applies: optional(),
          audience: Type.Optional(Type.String({ enum: ['main', 'worker', 'both'] })),
          backends: strings(),
          evidence: strings(),
        },
        { additionalProperties: false }
      )
    ),
  },
  { additionalProperties: false }
);
function clean(record: Record<string, unknown>, keys: string[]) {
  const result = { ...record };
  for (const key of keys) {
    const value = result[key];
    if (
      value === null ||
      value === '' ||
      value === undefined ||
      (Array.isArray(value) &&
        value.length === 0 &&
        ['sources', 'backends', 'evidence'].includes(key))
    )
      delete result[key];
  }
  return result;
}
export function createMemoryWriteTool(
  conversationId: string,
  write: (request: MemoryWriteRequest, signal?: AbortSignal) => Promise<unknown>
): ToolDefinition {
  function qualify(value: unknown) {
    const ref = parseObjectRef(value);
    return ref.kind === 'message' && !ref.sessionId ? `s${conversationId}/${ref.ref}` : value;
  }
  function prepare(raw: unknown) {
    if (!object(raw)) return raw;
    assertNoSecrets(JSON.stringify(raw));
    const args = clean(raw, ['project_id', 'id', 'expected_hash', 'entry', 'reason']);
    if (object(args.entry)) {
      const draft = clean(args.entry, [
        'sources',
        'quote',
        'quote_ref',
        'why_long_term',
        'applies',
        'audience',
        'backends',
        'evidence',
      ]);
      if (draft.quote_ref !== undefined) draft.quote_ref = qualify(draft.quote_ref);
      for (const key of ['sources', 'evidence'])
        if (Array.isArray(draft[key])) draft[key] = draft[key].map(qualify);
      args.entry = draft;
    }
    return args;
  }
  return {
    name: 'memory_write',
    label: 'Write memory',
    executionMode: 'sequential',
    parameters: schema,
    description:
      'Persist a project note (title/body/optional sources), an exact long-term user rule (quote, quote_ref, why_long_term, audience, sources and reason) or a proposed lesson (audience, backends, evidence, sources and reason) for human review. Only users can accept lessons or revoke rules. Supply the last content_hash as expected_hash on updates and invalidations. Never store credentials. Omit project_id for the current project.',
    promptSnippet:
      'Record durable notes, explicitly quoted user rules or proposals; never credentials.',
    prepareArguments: prepare as ToolDefinition['prepareArguments'],
    async execute(_id, raw, signal) {
      const request = parseMemoryWriteRequest(prepare(raw));
      const receipt = await write(request, signal);
      if (!isMemoryReceipt(receipt)) throw new Error('Invalid memory receipt');
      return { content: [{ type: 'text', text: JSON.stringify(receipt) }], details: receipt };
    },
  };
}
