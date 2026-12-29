import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { formatSubagentModelGuide } from '@shared/subagentModels';
import type { VerificationVerdict } from '@shared/swarm/model';
import type { SwarmToolRequest, SwarmToolResponse } from '@shared/swarm/protocol';
import type { AgentTypeSpawnConfig, SubagentModelOption } from '@shared/types/agent';
import { Type } from 'typebox';
import { SWARM_SPAWN_DESCRIPTION } from './promptText';

export interface SwarmToolsDeps {
  readonly role: 'coordinator' | 'worker';
  readonly isSwarmActive: () => boolean;
  readonly allowClaim?: boolean;
  readonly agentTypes?: readonly Pick<AgentTypeSpawnConfig, 'name' | 'description' | 'tools'>[];
  readonly subagentModels?: readonly SubagentModelOption[];
  readonly invoke: (request: SwarmToolRequest, signal?: AbortSignal) => Promise<SwarmToolResponse>;
}

function asResult(response: SwarmToolResponse) {
  if (!response.ok) throw new Error(response.error);
  return {
    content: [{ type: 'text' as const, text: response.text }],
    details: response.details,
  };
}

export function createSwarmTools(deps: SwarmToolsDeps): ToolDefinition[] {
  const boardPost: ToolDefinition = {
    name: 'board_post',
    label: 'Board post',
    description:
      'Post a message to the shared swarm board mentioning one or more recipients (worker name, "coordinator", or "all"). ' +
      'intent="question" opens work and wakes standby recipients; intent="inform" queues without waking. ' +
      'Verifiers: report a checked copy with intent="inform" and verdict={worker, result: "passed"|"failed"|"inconclusive"}. ' +
      'Do not use board_post just to deliver your final turn report — your final reply is automatically sent to the asker.',
    promptSnippet: 'board_post: post to the swarm board (to, intent: question|inform, text)',
    parameters: Type.Object({
      to: Type.Array(Type.String(), {
        minItems: 1,
        description: 'Recipient names, coordinator, or all',
      }),
      intent: Type.Union([Type.Literal('question'), Type.Literal('inform')]),
      text: Type.String({ minLength: 1 }),
      verdict: Type.Optional(
        Type.Object({
          worker: Type.String({ minLength: 1 }),
          result: Type.Union([
            Type.Literal('passed'),
            Type.Literal('failed'),
            Type.Literal('inconclusive'),
          ]),
        })
      ),
    }) as unknown as ToolDefinition['parameters'],
    async execute(_id, params, signal) {
      const p = params as {
        to: string[];
        intent: 'question' | 'inform';
        text: string;
        verdict?: VerificationVerdict;
      };
      return asResult(
        await deps.invoke(
          {
            op: 'board_post',
            to: p.to,
            intent: p.intent,
            text: p.text,
            ...(p.verdict ? { verdict: p.verdict } : {}),
          },
          signal
        )
      );
    },
  };

  const boardRead: ToolDefinition = {
    name: 'board_read',
    label: 'Board read',
    description:
      'Read full, unclipped posts from the shared swarm board filtered by author, mention, sequence, or keyword.',
    promptSnippet: 'board_read: query full posts from the swarm board',
    parameters: Type.Object({
      from: Type.Optional(Type.String()),
      mentions: Type.Optional(Type.String()),
      afterSeq: Type.Optional(Type.Integer({ minimum: 0 })),
      beforeSeq: Type.Optional(Type.Integer({ minimum: 1 })),
      query: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    }) as unknown as ToolDefinition['parameters'],
    async execute(_id, params, signal) {
      const p = (params ?? {}) as {
        from?: string;
        mentions?: string;
        afterSeq?: number;
        beforeSeq?: number;
        query?: string;
        limit?: number;
      };
      return asResult(await deps.invoke({ ...p, op: 'board_read' }, signal));
    },
  };

  if (deps.role === 'worker') {
    const tools: ToolDefinition[] = [boardPost, boardRead];
    if (deps.allowClaim) {
      tools.push({
        name: 'swarm_claim',
        label: 'Swarm claim',
        description:
          'Claim relative file or directory paths before editing them in shared-workspace or write-claims mode, or release paths you no longer need.',
        promptSnippet: 'swarm_claim: claim or release relative write paths in shared workspace',
        parameters: Type.Object({
          paths: Type.Array(Type.String(), { minItems: 1 }),
          release: Type.Optional(Type.Boolean()),
        }) as unknown as ToolDefinition['parameters'],
        async execute(_id, params, signal) {
          const p = params as { paths: string[]; release?: boolean };
          return asResult(
            await deps.invoke({ op: 'claim', paths: p.paths, release: p.release }, signal)
          );
        },
      });
    }
    return tools;
  }

  // 共享选型说明会略过无标签/说明的条目；另列所有精确名称，不暴露 config。
  const models = deps.subagentModels ?? [];
  const guide = formatSubagentModelGuide(models);
  const modelOptions =
    (models.length
      ? ` Available models: ${models.map(({ name }) => `"${name}"`).join(', ')}.`
      : '') + (guide ? ` Selection guide: ${guide}.` : '');
  const types = deps.agentTypes
    ?.map(
      ({ name, tools, description }) =>
        `${name} (${tools})${description.trim() ? `: ${description.trim()}` : ''}`
    )
    .join('; ');

  const swarmSpawn: ToolDefinition = {
    name: 'swarm_spawn',
    label: 'Swarm spawn',
    description: SWARM_SPAWN_DESCRIPTION + modelOptions,
    promptSnippet:
      'swarm_spawn: start or expand a swarm of workers on a shared board (goal, tasks, workspace, workers)',
    parameters: Type.Object({
      goal: Type.Optional(Type.String({ description: 'One-line swarm goal in the user language' })),
      workspace: Type.Optional(Type.Union([Type.Literal('copy'), Type.Literal('shared')])),
      tasks: Type.Optional(
        Type.Array(
          Type.Object({
            title: Type.String({ minLength: 1 }),
            worker: Type.Optional(Type.String()),
          })
        )
      ),
      workers: Type.Array(
        Type.Object({
          name: Type.String({ description: 'Unique slug ^[a-z][a-z0-9_-]{0,31}$' }),
          kind: Type.Union([
            Type.Literal('general'),
            Type.Literal('readonly'),
            Type.Literal('verifier'),
          ]),
          brief: Type.String({ minLength: 1, description: 'Self-contained task brief' }),
          title: Type.Optional(Type.String()),
          agent_type: Type.Optional(
            Type.String({
              description:
                'Optional CodeKiln agent type. Defaults: general -> worker, readonly -> scout, verifier -> reviewer.' +
                (types ? ` Available agent types: ${types}.` : ''),
            })
          ),
          model: Type.Optional(
            Type.String({
              description:
                'Exact pool name or providerId/modelId. Omit for automatic selection; never pass a blank value.' +
                modelOptions,
            })
          ),
          thinking: Type.Optional(Type.String()),
          paths: Type.Optional(Type.Array(Type.String())),
          todos: Type.Optional(Type.Array(Type.String())),
        }),
        { minItems: 1, maxItems: 8 }
      ),
    }) as unknown as ToolDefinition['parameters'],
    prepareArguments(raw) {
      if (raw && typeof raw === 'object' && 'workers' in raw && Array.isArray(raw.workers)) {
        for (const worker of raw.workers) {
          if (typeof worker?.model === 'string' && !worker.model.trim()) {
            throw new Error('workers[].model cannot be blank. Omit model for automatic selection.');
          }
        }
      }
      return raw;
    },
    async execute(toolCallId, params, signal) {
      const p = params as {
        goal?: string;
        workspace?: 'copy' | 'shared';
        tasks?: Array<{ title: string; worker?: string }>;
        workers: Array<{
          name: string;
          kind: 'general' | 'readonly' | 'verifier';
          brief: string;
          title?: string;
          agent_type?: string;
          model?: string;
          thinking?: string;
          paths?: string[];
          todos?: string[];
        }>;
      };
      return asResult(
        await deps.invoke(
          {
            op: 'spawn',
            toolCallId,
            ...(p.goal ? { goal: p.goal } : {}),
            ...(p.workspace ? { workspace: p.workspace } : {}),
            ...(p.tasks ? { tasks: p.tasks } : {}),
            workers: p.workers.map(({ agent_type, ...rest }) => ({
              ...rest,
              ...(agent_type ? { agentType: agent_type } : {}),
            })),
          },
          signal
        )
      );
    },
  };

  const swarmTasks: ToolDefinition = {
    name: 'swarm_tasks',
    label: 'Swarm tasks',
    description:
      'Add or update planned swarm tasks atomically. Mark a task done only after you accept the worker result.',
    promptSnippet: 'swarm_tasks: add or update swarm tasks (id?, title?, worker?, status?)',
    parameters: Type.Object({
      tasks: Type.Array(
        Type.Object({
          id: Type.Optional(Type.Integer({ minimum: 1 })),
          title: Type.Optional(Type.String()),
          worker: Type.Optional(Type.Union([Type.String(), Type.Null()])),
          status: Type.Optional(
            Type.Union([
              Type.Literal('pending'),
              Type.Literal('in_progress'),
              Type.Literal('done'),
              Type.Literal('cancelled'),
            ])
          ),
        }),
        { minItems: 1 }
      ),
    }) as unknown as ToolDefinition['parameters'],
    async execute(_id, params, signal) {
      if (!deps.isSwarmActive()) throw new Error('No active swarm.');
      const p = params as {
        tasks: Array<{
          id?: number;
          title?: string;
          worker?: string | null;
          status?: 'pending' | 'in_progress' | 'done' | 'cancelled';
        }>;
      };
      return asResult(await deps.invoke({ op: 'tasks', tasks: p.tasks }, signal));
    },
  };

  const swarmLand: ToolDefinition = {
    name: 'swarm_land',
    label: 'Swarm land',
    description:
      'Sync coordinator changes into a worker working copy and land its changes back to the coordinator directory cleanly (conflicts stay in the copy).',
    promptSnippet: 'swarm_land: sync and land a worker working copy into the main directory',
    parameters: Type.Object({
      worker: Type.String({ minLength: 1 }),
      accept_coordinator: Type.Optional(
        Type.Array(Type.String({ minLength: 1 }), {
          description:
            'Only after a whole-file conflict: exact reported relative paths for which to keep the coordinator version while landing other changes.',
        })
      ),
    }) as unknown as ToolDefinition['parameters'],
    async execute(_id, params, signal) {
      if (!deps.isSwarmActive()) throw new Error('No active swarm.');
      const p = params as { worker: string; accept_coordinator?: string[] };
      return asResult(
        await deps.invoke(
          {
            op: 'land',
            worker: p.worker,
            ...(p.accept_coordinator?.length ? { acceptCoordinator: p.accept_coordinator } : {}),
          },
          signal
        )
      );
    },
  };

  const swarmRemove: ToolDefinition = {
    name: 'swarm_remove',
    label: 'Swarm remove',
    description:
      'Retire a worker from the swarm. If it holds unlanded changes, specify changes="land" or changes="discard" (snapshotted before removal).',
    promptSnippet: 'swarm_remove: retire a worker (worker, changes?: land|discard)',
    parameters: Type.Object({
      worker: Type.String({ minLength: 1 }),
      changes: Type.Optional(Type.Union([Type.Literal('land'), Type.Literal('discard')])),
    }) as unknown as ToolDefinition['parameters'],
    async execute(_id, params, signal) {
      if (!deps.isSwarmActive()) throw new Error('No active swarm.');
      const p = params as { worker: string; changes?: 'land' | 'discard' };
      return asResult(
        await deps.invoke(
          { op: 'remove', worker: p.worker, ...(p.changes ? { changes: p.changes } : {}) },
          signal
        )
      );
    },
  };

  const swarmEnd: ToolDefinition = {
    name: 'swarm_end',
    label: 'Swarm end',
    description:
      'End the swarm with a concise user-facing summary. Open tasks not listed in unfinished are marked done. Unlanded changes prompt the user to land or discard.',
    promptSnippet: 'swarm_end: end the swarm with a summary (summary, unfinished?)',
    parameters: Type.Object({
      summary: Type.String({ minLength: 1 }),
      unfinished: Type.Optional(Type.Array(Type.Integer({ minimum: 1 }))),
    }) as unknown as ToolDefinition['parameters'],
    async execute(_id, params, signal) {
      if (!deps.isSwarmActive()) throw new Error('No active swarm.');
      const p = params as { summary: string; unfinished?: number[] };
      return asResult(
        await deps.invoke(
          { op: 'end', summary: p.summary, ...(p.unfinished ? { unfinished: p.unfinished } : {}) },
          signal
        )
      );
    },
  };

  return [swarmSpawn, swarmTasks, swarmLand, swarmRemove, swarmEnd, boardPost, boardRead];
}
