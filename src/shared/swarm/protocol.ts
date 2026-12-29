import type { AgentControlThinkingLevel } from '../types/agent';
import { MODEL_THINKING_LEVEL_OVERRIDES } from '../types/llm';
import type { DeliveryIntent } from './deliveryIntent';
import {
  isVerificationVerdict,
  type SwarmLimits,
  type SwarmTaskStatus,
  type SwarmWorkspace,
  type VerificationVerdict,
  type WorkerKind,
} from './model';
import type { SwarmPostSnapshot, SwarmViewSnapshot } from './projection';

/** 按工蜂角色设置 providerId/modelId；null 明确表示跟随协调者。 */
export type SwarmRoleDefaultModels = Readonly<Record<WorkerKind, string | null>>;

/** 角色思考档与模型引用分别保存：null 不覆盖原有继承链，off 明确关闭。 */
export function parseSwarmThinking(value: unknown): AgentControlThinkingLevel | null {
  return value === 'off'
    ? value
    : (MODEL_THINKING_LEVEL_OVERRIDES.find((level) => level === value) ?? null);
}

/** 设置页中的 Swarm 全局配置（落盘进 settings.json，不含任何正文或路径）。 */
export interface SwarmSettings {
  readonly enabled: boolean;
  readonly maxActiveWorkers: number;
  readonly maxWorkersPerSwarm: number;
  /** @deprecated 仅用于迁移旧设置，归一化后始终为 null。 */
  readonly workerDefaultModel: string | null;
  readonly roleDefaultModels: SwarmRoleDefaultModels;
  readonly roleDefaultThinking: Readonly<Record<WorkerKind, AgentControlThinkingLevel | null>>;
}

export const DEFAULT_SWARM_SETTINGS: SwarmSettings = {
  enabled: true,
  maxActiveWorkers: 5,
  maxWorkersPerSwarm: 16,
  workerDefaultModel: null,
  roleDefaultModels: { general: null, readonly: null, verifier: null },
  roleDefaultThinking: { general: null, readonly: null, verifier: null },
};

export function resolveSwarmRoleDefaultModel(
  settings: SwarmSettings,
  kind: WorkerKind
): string | null {
  return settings.roleDefaultModels[kind];
}

export function normalizeSwarmSettings(record: unknown): SwarmSettings {
  if (!isObj(record)) return DEFAULT_SWARM_SETTINGS;
  const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.trunc(value)))
      : fallback;
  // 只有完全缺少新字段的旧配置才迁移。混合配置中缺项或坏值也不能复活旧模型。
  const legacy = !Object.hasOwn(record, 'roleDefaultModels');
  const roles: Record<string, unknown> = isObj(record.roleDefaultModels)
    ? record.roleDefaultModels
    : {};
  const modelFor = (kind: WorkerKind) => {
    const value = legacy ? record.workerDefaultModel : roles[kind];
    return typeof value === 'string' ? value.trim() || null : null;
  };
  const thinking = isObj(record.roleDefaultThinking) ? record.roleDefaultThinking : {};
  return {
    enabled: typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_SWARM_SETTINGS.enabled,
    maxActiveWorkers: clamp(record.maxActiveWorkers, 1, 8, DEFAULT_SWARM_SETTINGS.maxActiveWorkers),
    maxWorkersPerSwarm: clamp(
      record.maxWorkersPerSwarm,
      1,
      64,
      DEFAULT_SWARM_SETTINGS.maxWorkersPerSwarm
    ),
    workerDefaultModel: null,
    roleDefaultModels: {
      general: modelFor('general'),
      readonly: modelFor('readonly'),
      verifier: modelFor('verifier'),
    },
    roleDefaultThinking: {
      general: parseSwarmThinking(thinking.general),
      readonly: parseSwarmThinking(thinking.readonly),
      verifier: parseSwarmThinking(thinking.verifier),
    },
  };
}

export function swarmLimitsFromSettings(settings: SwarmSettings): SwarmLimits {
  return {
    maxActiveWorkers: settings.maxActiveWorkers,
    maxWorkersPerSwarm: settings.maxWorkersPerSwarm,
  };
}

/** 传给 Worker spawn-child 的 Swarm 角色元数据。 */
export interface SwarmChildConfig {
  readonly swarmId: string;
  readonly memberName: string;
  readonly kind: WorkerKind;
  /** 仅 shared / use-claims 模式传入，实时驱动 withWriteScope。 */
  readonly writeClaims?: readonly string[];
  /** 仅 verifier 模式传入，实时驱动 withVerifierCommandGate。 */
  readonly allowedCopyPaths?: readonly string[];
}

export interface SwarmSpawnToolWorker {
  readonly name: string;
  readonly kind: WorkerKind;
  readonly brief: string;
  readonly title?: string;
  readonly agentType?: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly paths?: readonly string[];
  readonly todos?: readonly string[];
}

export interface SwarmTaskChangeParam {
  readonly id?: number;
  readonly title?: string;
  readonly worker?: string | null;
  readonly status?: SwarmTaskStatus;
}

/** Worker → Main 的 Swarm 工具 RPC 请求。 */
export type SwarmToolRequest =
  | {
      readonly op: 'spawn';
      readonly toolCallId?: string;
      readonly goal?: string;
      readonly tasks?: readonly { readonly title: string; readonly worker?: string }[];
      readonly workspace?: SwarmWorkspace;
      readonly workers: readonly SwarmSpawnToolWorker[];
    }
  | {
      readonly op: 'tasks';
      readonly tasks: readonly SwarmTaskChangeParam[];
    }
  | {
      readonly op: 'land';
      readonly worker: string;
      readonly acceptCoordinator?: readonly string[];
    }
  | {
      readonly op: 'remove';
      readonly worker: string;
      readonly changes?: 'land' | 'discard';
    }
  | {
      readonly op: 'end';
      readonly summary: string;
      readonly unfinished?: readonly number[];
    }
  | {
      readonly op: 'board_post';
      readonly to: readonly string[];
      readonly intent: DeliveryIntent;
      readonly text: string;
      readonly verdict?: VerificationVerdict;
    }
  | {
      readonly op: 'board_read';
      readonly from?: string;
      readonly mentions?: string;
      readonly afterSeq?: number;
      readonly beforeSeq?: number;
      readonly query?: string;
      readonly limit?: number;
    }
  | {
      readonly op: 'claim';
      readonly paths: readonly string[];
      readonly release?: boolean;
    };

/** Main → Worker 的 Swarm 工具 RPC 响应。 */
export type SwarmToolResponse =
  | { readonly ok: true; readonly text: string; readonly details?: unknown }
  | { readonly ok: false; readonly error: string };

/** Renderer 回传看板事件标识与选择序号，Main 从当前记录解析对应文件。 */
export interface SwarmConflictChoice {
  readonly swarmId: string;
  readonly seq: number;
  readonly indices: readonly number[];
}

/** Main → Renderer 实时推送的 Swarm 事件（按 conversationId 切片）。 */
export type SwarmRendererEvent =
  | {
      readonly type: 'swarm-view';
      readonly conversationId: string;
      readonly seq: number;
      readonly view: SwarmViewSnapshot | null;
    }
  | {
      readonly type: 'swarm-posts';
      readonly conversationId: string;
      readonly swarmId: string;
      readonly seq: number;
      readonly posts: readonly SwarmPostSnapshot[];
    }
  | {
      readonly type: 'swarm-worker-reply';
      readonly conversationId: string;
      readonly swarmId: string;
      readonly worker: string;
      readonly text: string;
      readonly at: number;
    };

export interface SwarmGetViewResult {
  readonly ok: boolean;
  readonly view: SwarmViewSnapshot | null;
  readonly error?: string;
}

export interface SwarmReadPostsResult {
  readonly ok: boolean;
  readonly posts: readonly SwarmPostSnapshot[];
  readonly hasMore: boolean;
  readonly error?: string;
}

export interface SwarmReadEarlierResult {
  readonly ok: boolean;
  readonly view: SwarmViewSnapshot | null;
  readonly posts: readonly SwarmPostSnapshot[];
  readonly error?: string;
}

export interface SwarmActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface SwarmLandingDiffResult {
  readonly ok: boolean;
  readonly diff?: {
    readonly before: string | null;
    readonly after: string | null;
    readonly binary: boolean;
  };
  readonly error?: string;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parseSwarmToolRequest(value: unknown): SwarmToolRequest | null {
  if (!isObj(value) || typeof value.op !== 'string') return null;
  switch (value.op) {
    case 'spawn':
      return Array.isArray(value.workers) ? (value as unknown as SwarmToolRequest) : null;
    case 'tasks':
      return Array.isArray(value.tasks) ? (value as unknown as SwarmToolRequest) : null;
    case 'land':
      if (
        value.acceptCoordinator !== undefined &&
        (!Array.isArray(value.acceptCoordinator) ||
          !value.acceptCoordinator.every((path) => typeof path === 'string' && path.length > 0))
      )
        return null;
      return typeof value.worker === 'string' && value.worker.trim()
        ? {
            op: 'land',
            worker: value.worker.trim(),
            ...(value.acceptCoordinator ? { acceptCoordinator: value.acceptCoordinator } : {}),
          }
        : null;
    case 'remove':
      return typeof value.worker === 'string' && value.worker.trim()
        ? {
            op: 'remove',
            worker: value.worker.trim(),
            ...(value.changes === 'land' || value.changes === 'discard'
              ? { changes: value.changes }
              : {}),
          }
        : null;
    case 'end':
      return typeof value.summary === 'string'
        ? {
            op: 'end',
            summary: value.summary,
            ...(Array.isArray(value.unfinished)
              ? {
                  unfinished: value.unfinished.filter(
                    (id): id is number => typeof id === 'number' && Number.isInteger(id)
                  ),
                }
              : {}),
          }
        : null;
    case 'board_post':
      if (value.verdict !== undefined && !isVerificationVerdict(value.verdict)) return null;
      return Array.isArray(value.to) &&
        (value.intent === 'question' || value.intent === 'inform') &&
        typeof value.text === 'string'
        ? {
            op: 'board_post',
            to: value.to.filter((item): item is string => typeof item === 'string'),
            intent: value.intent,
            text: value.text,
            ...(value.verdict ? { verdict: value.verdict } : {}),
          }
        : null;
    case 'board_read':
      return {
        op: 'board_read',
        ...(typeof value.from === 'string' ? { from: value.from } : {}),
        ...(typeof value.mentions === 'string' ? { mentions: value.mentions } : {}),
        ...(typeof value.afterSeq === 'number' ? { afterSeq: value.afterSeq } : {}),
        ...(typeof value.beforeSeq === 'number' ? { beforeSeq: value.beforeSeq } : {}),
        ...(typeof value.query === 'string' ? { query: value.query } : {}),
        ...(typeof value.limit === 'number' ? { limit: value.limit } : {}),
      };
    case 'claim':
      return Array.isArray(value.paths)
        ? {
            op: 'claim',
            paths: value.paths.filter((item): item is string => typeof item === 'string'),
            ...(typeof value.release === 'boolean' ? { release: value.release } : {}),
          }
        : null;
    default:
      return null;
  }
}
