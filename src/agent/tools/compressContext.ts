import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  type CompressionBlock,
  type RangeSpec,
  validateAndPlanRanges,
} from '@shared/contextEngine';
import { Type } from 'typebox';
import type { SessionContextSnapshot } from '../contextEngine/ledger';

const RANGE_PARAMETERS = Type.Object(
  {
    start_ref: Type.String({ description: 'First message ref of the settled range, e.g. m00001' }),
    end_ref: Type.String({ description: 'Last message ref of the settled range, inclusive' }),
    topic: Type.String({ description: 'Short label for what this range covered' }),
    state: Type.Array(Type.String(), {
      description: 'Facts and outcomes that hold now, one per item',
    }),
    decisions: Type.Optional(
      Type.Array(Type.String(), {
        description: 'Choices that still constrain later work, with their reasons',
      })
    ),
    constraints: Type.Optional(
      Type.Array(Type.String(), {
        description: 'User requirements still in force, each with its message ref',
      })
    ),
    refs: Type.Optional(
      Type.Array(Type.String(), {
        description: 'Anchors for recovery: files, refs, task ids',
      })
    ),
  },
  { additionalProperties: false }
);

const COMPRESS_PARAMETERS = Type.Object(
  {
    ranges: Type.Array(RANGE_PARAMETERS, {
      description: 'Settled ranges to compress in one transaction',
    }),
  },
  { additionalProperties: false }
);

const OPTIONAL_RANGE_ARRAYS = ['decisions', 'constraints', 'refs'] as const;
const OMITTED_MESSAGE =
  'InvalidArguments: {"input_omitted": true} is the placeholder history shows for already committed compress_context calls, not an argument format; pass ranges:[{start_ref,end_ref,topic,state:[...]}]';

function isOmittedPlaceholder(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const record = raw as Record<string, unknown>;
  return (
    Object.keys(record).length === 1 &&
    Object.hasOwn(record, 'input_omitted') &&
    record.input_omitted === true
  );
}

function normalizeRange(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const next: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const field of OPTIONAL_RANGE_ARRAYS) {
    if (!Object.hasOwn(next, field)) continue;
    const value = next[field];
    if (
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0)
    ) {
      delete next[field];
    }
  }
  return next;
}

function normalizeCompressArguments(raw: unknown): unknown {
  if (isOmittedPlaceholder(raw)) throw new Error(OMITTED_MESSAGE);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.ranges)) return { ...record };
  return { ...record, ranges: record.ranges.map(normalizeRange) };
}

function createMutex() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(task: () => T | Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
}

export function createCompressContextTool(options: {
  snapshot: () => SessionContextSnapshot;
  commit: (
    callId: string,
    plans: ReturnType<typeof validateAndPlanRanges>['plans']
  ) => CompressionBlock[];
}): ToolDefinition {
  const serialize = createMutex();
  return {
    name: 'compress_context',
    label: 'Compress context',
    description:
      'Compress one or more converged ranges of history in a single step. Each range must end before the current response, must not include the latest real user message, must not split tool call/result pairs or response groups, must fully cover any active summary it intersects, and ranges must not overlap. `state`: facts and outcomes that hold now, one per item. `decisions`: choices that still constrain later work, with reasons. `constraints`: user requirements still in force, with their m reference. `refs`: anchors for recovery (files, refs, task ids). Write next steps in working_state_update, never here. Valid ranges commit atomically; any failure changes nothing. Past successful calls appear in history as {"input_omitted": true}; that is a placeholder, never an argument. If validation fails, the error lists every invalid ranges[i] with its problem, plus a suggested start_ref/end_ref when the range can be completed safely.',
    promptSnippet:
      'compress_context: atomically summarize settled history ranges into b-refs; never pass the input_omitted placeholder',
    parameters: COMPRESS_PARAMETERS,
    executionMode: 'sequential',
    prepareArguments: normalizeCompressArguments as unknown as ToolDefinition['prepareArguments'],
    async execute(toolCallId, rawParams) {
      return serialize(async () => {
        const params = normalizeCompressArguments(rawParams) as { ranges?: unknown };
        const current = options.snapshot();
        const { errors, plans } = validateAndPlanRanges(current, params.ranges as RangeSpec[]);
        if (errors.length > 0) {
          throw new Error(`InvalidArguments: ${errors.join('; ')}`);
        }
        const blocks = options.commit(toolCallId, plans);
        const committed = blocks.map((block, index) => {
          const plan = plans[index];
          const archived =
            plan === undefined
              ? []
              : current.messages
                  .slice(plan.start, plan.end + 1)
                  .filter((message) => message.realUser ?? message.role === 'user')
                  .map((message) => message.ref);
          return {
            block_id: block.id,
            start_ref: block.start_ref,
            end_ref: block.end_ref,
            replaced: block.supersedes,
            archived_user_refs: archived,
          };
        });
        const receipt = { committed };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(receipt) }],
          details: receipt,
        };
      });
    },
  };
}
