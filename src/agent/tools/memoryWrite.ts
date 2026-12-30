import { randomUUID } from 'node:crypto';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { SessionIdentity } from '@shared/builtinAgents';
import { parseObjectRef } from '@shared/contextEngine';
import type {
  MemoryAction,
  MemoryQueryCancel,
  MemoryRequest,
  MemoryResult,
} from '@shared/memory/rpc';
import { assertNoSecrets } from '@shared/memory/secretScan';
import type { MemoryWriteRequest } from '@shared/memory/types';
import { isMemoryReceipt, parseMemoryWriteRequest } from '@shared/memory/validate';
import { Type } from 'typebox';

const isSameGeneration = (a: SessionIdentity, b: SessionIdentity) =>
  a.sessionId === b.sessionId && a.generation === b.generation;
export class MemoryClient {
  private readonly pending = new Map<
    string,
    {
      identity: SessionIdentity;
      finish: (result: MemoryResult['result'], cancel?: boolean) => void;
    }
  >();
  constructor(private readonly emit: (event: MemoryRequest | MemoryQueryCancel) => void) {}
  call(identity: SessionIdentity, action: MemoryAction, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(new Error('Memory request cancelled'));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (result: MemoryResult['result'], cancel = false) => {
        if (!this.pending.delete(requestId)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (cancel && action.type === 'context-remote-query') {
          try {
            this.emit({ type: 'context-remote-query', cancel: true, identity, requestId });
          } catch {
            // A closing transport cannot keep the original request pending.
          }
        }
        if (result.ok) resolve(result.value);
        else
          reject(
            new Error([result.code, result.error, result.read_with].filter(Boolean).join(': '))
          );
      };
      const abort = () => finish({ ok: false, error: 'Memory request cancelled' }, true);
      const timer = setTimeout(
        () => finish({ ok: false, error: 'Memory request timed out' }, true),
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
        request.finish({ ok: false, error: 'Session released' }, true);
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
const optional = (description: string) => Type.Optional(Type.String({ description }));
const strings = (description: string) =>
  Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description, maxItems: 128 }));
const schema = Type.Object(
  {
    scope: Type.String({
      enum: ['project', 'global'],
      description: 'project binds to the current session’s project. Notes require project scope.',
    }),
    op: Type.String({
      enum: ['create', 'update', 'invalidate'],
      description: 'Create a new entry, update its contents, or invalidate an existing entry.',
    }),
    id: optional(
      'Omit on create. For update or invalidate, use the existing short ID (e.g. n0001 or q0001), not a full ref.'
    ),
    expected_hash: optional(
      'Omit on create. For update or invalidate, read this entry with read_context and copy its snapshot_revision (the entry’s content_hash).'
    ),
    reason: optional('Why this write is needed. Required for user rules and proposals.'),
    entry: Type.Optional(
      Type.Object(
        {
          kind: Type.String({
            enum: ['note', 'user_rule', 'proposal'],
            description: 'Project note, explicit user rule (create only), or lesson for review.',
          }),
          title: Type.String({
            minLength: 1,
            maxLength: 80,
            description: 'Up to 80 characters for notes, 40 for rules or proposals.',
          }),
          body: Type.String({ maxLength: 65536, description: 'Full text of the memory.' }),
          sources: strings('Source refs (e.g. m00001). Optional for notes, required otherwise.'),
          quote: optional('User rule only: exact substring of the user’s message.'),
          quote_ref: optional('User rule only: quoted user message ref (e.g. m00001).'),
          why_long_term: optional('User rule only: why it should persist beyond this session.'),
          applies: optional('Optional applicability of a rule or proposal, up to 80 characters.'),
          audience: Type.Optional(
            Type.String({
              enum: ['main', 'worker', 'both'],
              description: 'Who should follow this rule or proposal. Required for both kinds.',
            })
          ),
          backends: strings(
            'Applicable backends (e.g. pi). Required for proposals, optional for rules.'
          ),
          evidence: strings('Proposal only: required refs supporting the proposed lesson.'),
        },
        {
          description: 'Full entry for create or update. Omit on invalidate.',
          additionalProperties: false,
        }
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
      (typeof value === 'string' && value.trim() === '') ||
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
    if (args.project_id !== undefined)
      throw new Error('Omit project_id. Project writes use the current session’s project.');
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
      'Persist a project note, an explicit long-term user rule or a proposed lesson for human review. For create, omit id and expected_hash. Only users can accept lessons or revoke rules. Never store credentials.',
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
