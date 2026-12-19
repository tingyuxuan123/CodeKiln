import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  type BudgetConfig,
  estimateLocalTokens,
  parseObjectRef,
  splitResultBudget,
} from '@shared/contextEngine';
import { Type } from 'typebox';
import type { SessionContextSnapshot } from '../contextEngine/ledger';
import {
  countUnansweredToolCalls,
  normalizeDeliveryArgs,
  normalizeOutlineArgs,
  normalizeReadArgs,
  normalizeSearchArgs,
  outlineContext,
  RESULT_LIMITS,
  type RemoteQueryBridge,
  type ResultLimits,
  readContext,
  readDelivery,
  resultTokenBudget,
  searchContext,
} from '../contextEngine/queryEngine';

export type { RemoteQueryBridge } from '../contextEngine/queryEngine';

export interface ContextQueryOptions {
  snapshot: () => SessionContextSnapshot;
  config: () => BudgetConfig;
  baseLocalTokens: () => number;
  restricted?: () => boolean;
  remote?: RemoteQueryBridge;
}

const SCOPES = ['session', 'project_sessions', 'tasks', 'memory'];
const VISIBILITIES = ['visible', 'covered', 'archived', 'omitted'];

const RANGE_SCHEMA = Type.Object(
  {
    start_ref: Type.String({ minLength: 1, maxLength: 64 }),
    end_ref: Type.String({ minLength: 1, maxLength: 64 }),
  },
  { additionalProperties: false }
);

const SEARCH_SCHEMA = Type.Object(
  {
    scope: Type.Optional(
      Type.String({
        enum: SCOPES,
        description: 'Query scope; default session. Other scopes must be enabled by the host.',
      })
    ),
    project_id: Type.Optional(Type.String({ maxLength: 128 })),
    terms: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 512 }), {
        minItems: 1,
        maxItems: 32,
        description: 'Literal terms; exactly one of terms or regex is required.',
      })
    ),
    match: Type.Optional(Type.String({ enum: ['all', 'any'] })),
    regex: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 4096,
        description:
          'Single safe regex up to 4 KiB; backreferences, lookarounds and quantified groups with alternation/nesting are rejected.',
      })
    ),
    filters: Type.Optional(
      Type.Object(
        {
          range: Type.Optional(RANGE_SCHEMA),
          record_types: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
              minItems: 1,
              maxItems: 32,
            })
          ),
          tool_names: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
              minItems: 1,
              maxItems: 32,
            })
          ),
          call_ids: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
              minItems: 1,
              maxItems: 32,
            })
          ),
          block_ids: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
              minItems: 1,
              maxItems: 32,
            })
          ),
          visibility: Type.Optional(
            Type.Array(Type.String({ enum: VISIBILITIES }), { minItems: 1, maxItems: 4 })
          ),
          origins: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
              minItems: 1,
              maxItems: 32,
            })
          ),
          time_from: Type.Optional(
            Type.Integer({ minimum: 0, description: 'Epoch ms inclusive.' })
          ),
          time_to: Type.Optional(Type.Integer({ minimum: 0, description: 'Epoch ms inclusive.' })),
        },
        { additionalProperties: false }
      )
    ),
    case_sensitive: Type.Optional(Type.Boolean()),
    sort: Type.Optional(Type.String({ enum: ['relevance', 'oldest', 'newest'] })),
    cursor: Type.Optional(Type.String({ maxLength: 4096 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  { additionalProperties: false }
);

const OUTLINE_SCHEMA = Type.Object(
  {
    scope: Type.Optional(Type.String({ enum: SCOPES })),
    project_id: Type.Optional(Type.String({ maxLength: 128 })),
    selector: Type.Optional(
      Type.Object(
        {
          range: Type.Optional(RANGE_SCHEMA),
          block_id: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
          user_turn_id: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
        },
        { additionalProperties: false }
      )
    ),
    group_by: Type.Optional(Type.String({ enum: ['none', 'user_turn'] })),
    cursor: Type.Optional(Type.String({ maxLength: 4096 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  { additionalProperties: false }
);

const READ_SCHEMA = Type.Object(
  {
    scope: Type.Optional(Type.String({ enum: SCOPES })),
    project_id: Type.Optional(Type.String({ maxLength: 128 })),
    target: Type.Object(
      {
        kind: Type.String({ enum: ['message', 'object', 'range', 'block', 'call_pair'] }),
        ref: Type.Optional(Type.String({ maxLength: 512 })),
        start_ref: Type.Optional(Type.String({ maxLength: 512 })),
        end_ref: Type.Optional(Type.String({ maxLength: 512 })),
        block_id: Type.Optional(Type.String({ maxLength: 64 })),
        call_id: Type.Optional(Type.String({ maxLength: 256 })),
      },
      { additionalProperties: false }
    ),
    view: Type.Optional(Type.String({ enum: ['text', 'raw'] })),
    part: Type.Optional(Type.Integer({ minimum: 0 })),
    pointer: Type.Optional(
      Type.String({ maxLength: 1024, description: 'RFC6901 pointer into the selected part JSON.' })
    ),
    lines: Type.Optional(
      Type.Object(
        {
          start: Type.Optional(Type.Integer({ minimum: 1 })),
          count: Type.Optional(Type.Integer({ minimum: 1 })),
        },
        { additionalProperties: false }
      )
    ),
    cursor: Type.Optional(Type.String({ maxLength: 4096 })),
  },
  { additionalProperties: false }
);

const DELIVERY_SCHEMA = Type.Object(
  {
    task_id: Type.String({ minLength: 1, maxLength: 128 }),
    project_id: Type.Optional(Type.String({ maxLength: 128 })),
    field: Type.Optional(Type.String({ enum: ['summary', 'final_message', 'delivery'] })),
    cursor: Type.Optional(Type.String({ maxLength: 4096 })),
  },
  { additionalProperties: false }
);

function limitsFor(
  options: ContextQueryOptions,
  snapshot: SessionContextSnapshot,
  hard: ResultLimits
): ResultLimits {
  const tokens = resultTokenBudget(
    snapshot,
    options.config(),
    options.baseLocalTokens(),
    hard.tokens
  );
  if (!(tokens > 0)) throw new Error('BudgetExceeded: no result budget remaining');
  return { bytes: hard.bytes, tokens };
}

function checkResultLimits(value: unknown, limits: ResultLimits): void {
  const json = JSON.stringify(value);
  const bytes = new TextEncoder().encode(json ?? 'null').length;
  if (estimateLocalTokens(value) > limits.tokens || bytes > limits.bytes) {
    throw new Error('BudgetExceeded: result exceeds remaining tool result budget');
  }
}

async function remoteResult(
  options: ContextQueryOptions,
  tool: string,
  args: Record<string, unknown>,
  hard: ResultLimits
): Promise<unknown> {
  if (!options.remote) {
    throw new Error(
      `Unsupported: scope=${String(args.scope ?? 'remote')} requires remote query bridge`
    );
  }
  const limits = limitsFor(options, options.snapshot(), hard);
  const result = await options.remote(tool, args);
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('Remote query returned an invalid result');
  }
  checkResultLimits(result, limits);
  return result;
}

function output(value: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    details: value,
  };
}

const READ_ONLY = {
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  executionMode: 'parallel' as const,
};

export function createContextQueryTools(options: ContextQueryOptions): ToolDefinition[] {
  const outlineTool: ToolDefinition = {
    ...READ_ONLY,
    name: 'context_outline',
    label: 'Context outline',
    description:
      'List context record identities and previews with optional range, block_id or user_turn_id cropping, group_by user_turn, cursor pagination and budget limits. Query-tool outputs are not echoed.',
    promptSnippet:
      'context_outline: list refs, types, visibility and previews; crop by range/block_id/user_turn_id',
    parameters: OUTLINE_SCHEMA as unknown as ToolDefinition['parameters'],
    prepareArguments: ((args: unknown) =>
      normalizeOutlineArgs(args)) as unknown as ToolDefinition['prepareArguments'],
    async execute(_toolCallId, rawParams) {
      const args = normalizeOutlineArgs(rawParams);
      if (options.restricted?.()) {
        if (args.scope && args.scope !== 'session')
          throw new Error('Restricted: only session outline is available');
        const snapshot = options.snapshot();
        const tokens = splitResultBudget(1024, countUnansweredToolCalls(snapshot));
        return output(outlineContext(snapshot, args, { tokens, bytes: 4096 }));
      }
      if (args.scope && args.scope !== 'session') {
        return output(
          await remoteResult(
            options,
            'context_outline',
            { ...args, scope: args.scope },
            RESULT_LIMITS.outline
          )
        );
      }
      const snapshot = options.snapshot();
      return output(
        outlineContext(snapshot, args, limitsFor(options, snapshot, RESULT_LIMITS.outline))
      );
    },
  };

  const searchTool: ToolDefinition = {
    ...READ_ONLY,
    name: 'search_context',
    label: 'Search context',
    description:
      'Search session context with nonempty terms XOR regex (at most 4 KiB, safe regex only), all/any matching, record/tool/call/block/visibility/origin/time filters, relevance/oldest/newest sort and revision-bound cursors. Query-tool results are excluded.',
    promptSnippet:
      'search_context: search terms or safe regex with filters, sort and cursor; read exact matches with read_context',
    parameters: SEARCH_SCHEMA as unknown as ToolDefinition['parameters'],
    prepareArguments: ((args: unknown) =>
      normalizeSearchArgs(args)) as unknown as ToolDefinition['prepareArguments'],
    async execute(_toolCallId, rawParams) {
      const args = normalizeSearchArgs(rawParams);
      if (args.scope && args.scope !== 'session') {
        return output(
          await remoteResult(
            options,
            'search_context',
            { ...args, scope: args.scope },
            RESULT_LIMITS.search
          )
        );
      }
      const snapshot = options.snapshot();
      return output(
        searchContext(snapshot, args, limitsFor(options, snapshot, RESULT_LIMITS.search))
      );
    },
  };

  const readTool: ToolDefinition = {
    ...READ_ONLY,
    name: 'read_context',
    label: 'Read context',
    description:
      'Read a message, object, message range, compression block or tool call pair in text or raw sanitized view, with zero-based part, RFC6901 pointer, 1-based line window and cursor pagination. Never returns provider private or secret fields.',
    promptSnippet:
      'read_context: exact read by message/range/block/call_pair with part, pointer, lines, text/raw and cursor',
    parameters: READ_SCHEMA as unknown as ToolDefinition['parameters'],
    prepareArguments: ((args: unknown) =>
      normalizeReadArgs(args)) as unknown as ToolDefinition['prepareArguments'],
    async execute(_toolCallId, rawParams) {
      const args = normalizeReadArgs(rawParams);
      let scope = args.scope;
      if ((!scope || scope === 'session') && args.target.kind === 'object') {
        try {
          const ref = parseObjectRef(args.target.ref);
          if (ref.kind !== 'message') {
            scope = ref.kind === 'memory' || ref.kind === 'wiki' ? 'memory' : 'tasks';
          } else if (ref.sessionId) {
            scope = 'project_sessions';
          }
        } catch {
          // Let the session reader report the invalid reference.
        }
      }
      if (scope && scope !== 'session') {
        return output(
          await remoteResult(options, 'read_context', { ...args, scope }, RESULT_LIMITS.read)
        );
      }
      const snapshot = options.snapshot();
      return output(readContext(snapshot, args, limitsFor(options, snapshot, RESULT_LIMITS.read)));
    },
  };

  const deliveryTool: ToolDefinition = {
    ...READ_ONLY,
    name: 'read_delivery',
    label: 'Read delivery',
    description:
      'Read a saved task delivery field (summary, final_message or delivery) by task_id, with cursor pagination under its larger result budget. Uses the session record or the remote task bridge.',
    promptSnippet:
      'read_delivery: read saved task summary/final_message/delivery by task_id with cursor',
    parameters: DELIVERY_SCHEMA as unknown as ToolDefinition['parameters'],
    prepareArguments: ((args: unknown) =>
      normalizeDeliveryArgs(args)) as unknown as ToolDefinition['prepareArguments'],
    async execute(_toolCallId, rawParams) {
      const args = normalizeDeliveryArgs(rawParams);
      if (args.project_id) {
        return output(
          await remoteResult(
            options,
            'read_delivery',
            { ...args, scope: 'tasks' },
            RESULT_LIMITS.delivery
          )
        );
      }
      const snapshot = options.snapshot();
      const limits = limitsFor(options, snapshot, RESULT_LIMITS.delivery);
      try {
        return output(readDelivery(snapshot, args, limits));
      } catch (error) {
        if (options.remote && error instanceof Error && error.message.startsWith('UnknownRef:')) {
          return output(
            await remoteResult(
              options,
              'read_delivery',
              { ...args, scope: 'tasks' },
              RESULT_LIMITS.delivery
            )
          );
        }
        throw error;
      }
    },
  };

  return [outlineTool, searchTool, readTool, deliveryTool];
}
