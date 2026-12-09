import { setTimeout as wait } from 'node:timers/promises';
import {
  catalogChoices,
  filterAuthorizedProjects,
  type ProjectSelection,
  resolveAuthorizedProject,
} from './config';
import { type HostRequest, RemoteRpcError } from './host';
import { identifier, record } from './values';

export type Target = {
  projectIds: ProjectSelection;
  /** Legacy pairing fields are readable but never used as a model authorization. */
  providerId?: string;
  modelId?: string;
};

type Status =
  | 'accepted'
  | 'delivery-unknown'
  | 'running'
  | 'waiting-for-user'
  | 'finished'
  | 'failed'
  | 'cancel-requested'
  | 'cancel-unknown'
  | 'cancelled';

const TEST_PROMPT = [
  '这是从 Antigravity 委派的测试任务。只在当前已授权项目里运行已有测试。',
  '先按项目说明选标准测试命令；不要修改源码或配置、安装依赖、提交或推送。',
  '如果操作需要人工审批，请正常等待。在最终回复里只概括实际执行的命令、退出状态、通过或失败的测试，以及未运行的原因。不要包含密钥或大段日志。',
].join('\n');

const FINAL = new Set<Status>(['finished', 'failed', 'cancelled']);
const WAIT_MS = 8 * 60_000;
const POLL_MS = 2_000;

interface TaskResult {
  taskId: string;
  status: Status;
  summary?: string;
  waitTimedOut?: true;
}

interface ProjectListResult {
  projects: { projectId: string; name: string; alias?: string }[];
}

interface ModelListResult {
  models: {
    presetId: string;
    name: string;
    description?: string;
    reasoning?: string;
    thinkingLevel?: string;
  }[];
  note?: string;
}

export type ToolResult = TaskResult | ProjectListResult | ModelListResult;

interface CallContext {
  signal?: AbortSignal;
  onProgress?: (result: TaskResult) => void;
}

interface ActiveTask {
  result: TaskResult;
  delivery: 'accepted' | 'delivery-unknown';
  cancellation?: 'cancel-requested' | 'cancel-unknown';
  snapshot?: Promise<TaskResult>;
}

function noArguments(input: unknown): void {
  if (input === undefined) return;
  const args = record(input);
  if (!args || Object.keys(args).length) throw new Error('此工具不接受任何参数。');
}

function runArgsFrom(input: unknown) {
  const args = record(input);
  if (
    input !== undefined &&
    (!args || Object.keys(args).some((k) => !['project', 'modelPresetId', 'wait'].includes(k)))
  )
    throw new Error('跑测试只接受 modelPresetId、project 和 wait。');
  const modelPresetId =
    typeof args?.modelPresetId === 'string' ? args.modelPresetId.trim() : undefined;
  if (!identifier(modelPresetId))
    throw new Error('请先调用 codekiln_list_models，再传入返回的 modelPresetId。');
  const project = typeof args?.project === 'string' ? args.project.trim() : undefined;
  if (args?.project !== undefined && (!project || project.length > 512 || /\p{Cc}/u.test(project)))
    throw new Error('project 参数无效。');
  if (args?.wait !== undefined && typeof args.wait !== 'boolean')
    throw new Error('wait 必须是布尔值。');
  return { project, modelPresetId, waitForResult: args?.wait !== false };
}

function taskIdFrom(input: unknown): string {
  const args = record(input);
  const id = typeof args?.taskId === 'string' ? args.taskId.trim() : undefined;
  if (!args || Object.keys(args).length !== 1 || !identifier(id))
    throw new Error('只接受适配器返回的 taskId。');
  return id;
}

function confirmedRejection(error: unknown): boolean {
  return (
    error instanceof RemoteRpcError &&
    [
      'FORBIDDEN',
      'INVALID_PARAMS',
      'NOT_CONNECTED',
      'NOT_AVAILABLE',
      'NOT_FOUND',
      'COMMAND_REJECTED',
    ].includes(error.code)
  );
}

function lastAssistantAfterUser(messages: unknown[]): Record<string, unknown> | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = record(messages[i]);
    if (message?.role === 'user') return undefined;
    if (message?.role === 'assistant') return message;
  }
  return undefined;
}

function assistantSummary(message: Record<string, unknown> | undefined): string | undefined {
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) return;
  const text = message.content
    .map(record)
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part?.text)
    .join('\n')
    .trim();
  return text.slice(0, 4_000) || undefined;
}

function observed(task: ActiveTask, body: unknown): TaskResult {
  const taskId = task.result.taskId;
  const reply = record(body);
  const live = reply?.source === 'live' ? record(reply.snapshot) : undefined;
  if (
    reply?.ok !== true ||
    (reply.source !== 'tail' && (!live || record(live.identity)?.sessionId !== taskId))
  )
    throw new Error('未取得 CodeKiln 当前会话快照，请稍后再查。');

  const messages = live?.messages ?? reply.messages;
  if (!Array.isArray(messages)) throw new Error('CodeKiln 会话快照缺少正文。');
  const pending = (items: unknown) => Array.isArray(items) && items.length > 0;
  if (task.cancellation && live?.status === 'running') return { taskId, status: task.cancellation };
  if (pending(live?.pendingApprovals) || pending(live?.pendingAsks))
    return { taskId, status: 'waiting-for-user' };
  if (live?.status === 'running') return { taskId, status: 'running' };

  const assistant = lastAssistantAfterUser(messages);
  const stop = typeof assistant?.stopReason === 'string' ? assistant.stopReason : undefined;
  if (stop === 'aborted') return { taskId, status: 'cancelled' };
  if (live?.status === 'failed' || stop === 'error') return { taskId, status: 'failed' };
  if (assistant) {
    if (stop !== 'toolUse') {
      const summary = assistantSummary(assistant);
      return summary ? { taskId, status: 'finished', summary } : { taskId, status: 'finished' };
    }
    return {
      taskId,
      status:
        task.cancellation === 'cancel-requested' ? 'cancelled' : (task.cancellation ?? 'failed'),
    };
  }
  if (
    task.cancellation === 'cancel-requested' &&
    (live?.status === 'idle' || reply.source === 'tail')
  )
    return { taskId, status: 'cancelled' };
  return { taskId, status: task.cancellation ?? task.delivery };
}

export function createTaskTools(
  target: Target,
  request: HostRequest,
  getRoots?: () => Promise<string[]>
) {
  let active: ActiveTask | undefined;
  let submitting = false;
  let creationUnknown = false;

  async function listProjects(): Promise<ProjectListResult> {
    const { projects } = catalogChoices(await request('catalog.get', {}));
    return {
      projects: filterAuthorizedProjects(projects, target.projectIds).map((project) => ({
        projectId: project.id,
        name: project.name,
        ...(project.alias ? { alias: project.alias } : {}),
      })),
    };
  }

  async function listModels(): Promise<ModelListResult> {
    const reply = record(await request('subagents.models', {}));
    if (!Array.isArray(reply?.models)) throw new Error('CodeKiln 未返回有效的可派发模型。');
    const models: ModelListResult['models'] = [];
    for (const row of reply.models) {
      const model = record(row);
      if (!identifier(model?.presetId) || typeof model.name !== 'string') continue;
      models.push({
        presetId: model.presetId,
        name: model.name,
        ...(typeof model.description === 'string' ? { description: model.description } : {}),
        ...(typeof model.reasoning === 'string' ? { reasoning: model.reasoning } : {}),
        ...(typeof model.thinkingLevel === 'string' ? { thinkingLevel: model.thinkingLevel } : {}),
      });
    }
    return {
      models,
      ...(!models.length
        ? { note: '请在 CodeKiln 开启「允许子代理指定模型」，并启用一条可用模型配置。' }
        : {}),
    };
  }

  async function resolveProjectId(explicit: string | undefined): Promise<string> {
    if (Array.isArray(target.projectIds) && target.projectIds.length === 1 && !explicit) {
      return target.projectIds[0];
    }
    const { projects } = catalogChoices(await request('catalog.get', {}));
    const roots = explicit ? [] : ((await getRoots?.()) ?? []);
    return resolveAuthorizedProject(projects, target.projectIds, explicit, roots).id;
  }

  async function run(
    args: ReturnType<typeof runArgsFrom>,
    signal?: AbortSignal
  ): Promise<ActiveTask> {
    if (creationUnknown)
      throw new Error('上一次创建结果未知。请先在 CodeKiln 检查会话，再重启适配器。');
    if (submitting || (active && !FINAL.has(active.result.status)))
      throw new Error('已有测试任务，请先查结果或取消。');
    submitting = true;
    try {
      signal?.throwIfAborted();
      const projectId = await resolveProjectId(args.project);
      signal?.throwIfAborted();
      const sessionTarget = { projectId, modelPresetId: args.modelPresetId };
      let created: Record<string, unknown> | undefined;
      try {
        created = record(await request('sessions.create', sessionTarget));
        if (
          created?.accepted !== true ||
          !identifier(created.sessionId) ||
          created.projectId !== sessionTarget.projectId ||
          created.modelPresetId !== sessionTarget.modelPresetId
        )
          throw new Error('无有效会话回执。');
      } catch (error) {
        if (confirmedRejection(error)) throw error;
        creationUnknown = true;
        throw new Error('未确认会话是否创建，请在 CodeKiln 检查。不要直接再次派发。');
      }
      const taskId = created.sessionId;
      const task: ActiveTask = { result: { taskId, status: 'accepted' }, delivery: 'accepted' };
      active = task;
      if (signal?.aborted) {
        task.result = { taskId, status: 'cancelled' }; // prompt was not sent
        return task;
      }
      try {
        const reply = record(
          await request('sessions.prompt', { sessionId: taskId, text: TEST_PROMPT })
        );
        if (reply?.accepted !== true) throw new Error('无有效投递回执。');
      } catch (error) {
        if (confirmedRejection(error)) task.result = { taskId, status: 'failed' };
        else {
          task.delivery = 'delivery-unknown';
          task.result = { taskId, status: task.delivery };
        }
      }
      return task;
    } finally {
      submitting = false;
    }
  }

  async function status(task: ActiveTask): Promise<TaskResult> {
    if (FINAL.has(task.result.status)) return task.result;
    if (task.snapshot) return task.snapshot;
    const sessionId = task.result.taskId;
    task.snapshot = (async () => {
      const body = await request('sessions.open', { sessionId });
      void request('sessions.close', { sessionId }).catch(() => {});
      if (!FINAL.has(task.result.status)) task.result = observed(task, body);
      return task.result;
    })();
    try {
      return await task.snapshot;
    } finally {
      task.snapshot = undefined;
    }
  }

  async function waitForResult(task: ActiveTask, deadline: number, context: CallContext) {
    let notified: Status | undefined;
    let notifiedAt = 0;
    while (!FINAL.has(task.result.status) && Date.now() < deadline) {
      context.signal?.throwIfAborted();
      if (notified !== task.result.status || Date.now() - notifiedAt >= 15_000) {
        notified = task.result.status;
        notifiedAt = Date.now();
        context.onProgress?.(task.result);
      }
      try {
        await status(task);
      } catch (error) {
        if (error instanceof RemoteRpcError && ['FORBIDDEN', 'NOT_FOUND'].includes(error.code))
          throw error;
        // Reconnect for observation only. Never resend create or prompt to recover a lost read.
      }
      if (!FINAL.has(task.result.status)) {
        const remaining = deadline - Date.now();
        if (remaining > 0)
          await wait(Math.min(POLL_MS, remaining), undefined, { signal: context.signal });
      }
    }
    return FINAL.has(task.result.status)
      ? task.result
      : { ...task.result, waitTimedOut: true as const };
  }

  async function cancel(task: ActiveTask): Promise<TaskResult> {
    if (task.cancellation) return status(task);
    const current = await status(task);
    if (FINAL.has(current.status) || task.cancellation) return task.result;
    const taskId = task.result.taskId;
    task.cancellation = 'cancel-unknown';
    try {
      const reply = record(await request('sessions.abort', { sessionId: taskId }));
      if (reply?.accepted === true) task.cancellation = 'cancel-requested';
    } catch (error) {
      if (confirmedRejection(error)) {
        task.cancellation = undefined;
        throw error;
      }
    }
    if (!FINAL.has(task.result.status)) task.result = { taskId, status: task.cancellation };
    return task.result;
  }

  return async (name: string, args?: unknown, context: CallContext = {}): Promise<ToolResult> => {
    if (name === 'codekiln_list_projects') {
      noArguments(args);
      return listProjects();
    }
    if (name === 'codekiln_list_models') {
      noArguments(args);
      return listModels();
    }
    if (name === 'codekiln_run_tests') {
      const deadline = Date.now() + WAIT_MS;
      const selection = runArgsFrom(args);
      const task = await run(selection, context.signal);
      return selection.waitForResult ? waitForResult(task, deadline, context) : task.result;
    }
    if (name !== 'codekiln_task_status' && name !== 'codekiln_cancel_task')
      throw new Error('未知的 CodeKiln 工具。');
    const taskId = taskIdFrom(args);
    if (submitting || active?.result.taskId !== taskId)
      throw new Error('不是此适配器当前的测试任务。');
    return name === 'codekiln_task_status' ? status(active) : cancel(active);
  };
}
