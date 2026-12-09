import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { rootCandidates } from './config';
import { type HostRequest, RemoteRpcError } from './host';
import { createTaskTools, type Target } from './tasks';

const taskInput: Tool['inputSchema'] = {
  type: 'object',
  additionalProperties: false,
  required: ['taskId'],
  properties: {
    taskId: { type: 'string', description: 'Task ID returned by codekiln_run_tests.' },
  },
};

const tools: Tool[] = [
  {
    name: 'codekiln_list_projects',
    description:
      'List the locally paired, authorized CodeKiln projects (projectId, name, and optional alias; no disk paths) available to codekiln_run_tests.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'codekiln_list_models',
    description:
      'List enabled CodeKiln subagent model presets (presetId, name, description and reasoning overrides). Read this before dispatch; select the preset whose description fits the task. The same model may have multiple presets.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'codekiln_run_tests',
    description:
      'Run tests in a new CodeKiln session and wait in this same call for the final report. Choose modelPresetId using codekiln_list_models. Optionally pass an authorized project name/ID; otherwise resolve it from workspace roots. Only use wait=false for intentionally asynchronous work. Never retry to check a running task.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['modelPresetId'],
      properties: {
        modelPresetId: {
          type: 'string',
          description: 'A presetId returned by codekiln_list_models, chosen by its description.',
        },
        project: {
          type: 'string',
          description:
            'Optional authorized CodeKiln project name, alias, or projectId matching the current workspace.',
        },
        wait: { type: 'boolean', description: 'Default true: return the result in this call.' },
      },
    },
    annotations: { idempotentHint: false },
  },
  {
    name: 'codekiln_task_status',
    description:
      'Read the CodeKiln test task status and the final model summary when available. finished means the session answered, not that its tests passed. waiting-for-user means ask the user to check CodeKiln.',
    inputSchema: taskInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'codekiln_cancel_task',
    description:
      'Request cancellation for the current test task created by this adapter. If cancellation is requested, use codekiln_task_status to confirm the outcome.',
    inputSchema: taskInput,
    annotations: { idempotentHint: true, openWorldHint: false },
  },
];

function explain(error: unknown): string {
  if (error instanceof RemoteRpcError) {
    if (error.code === 'FORBIDDEN')
      return 'CodeKiln 未授权这项操作。请在 CodeKiln 检查本适配器的配对权限。';
    if (error.code === 'NOT_CONNECTED')
      return '无法连接本机 CodeKiln。请确认应用在运行且直连端口没有变化。';
    if (error.code === 'INVALID_PARAMS')
      return 'CodeKiln 不再允许当前项目或模型预设。请刷新项目和 codekiln_list_models 的结果。';
    if (error.code === 'METHOD_NOT_FOUND')
      return '运行中的 CodeKiln 不支持派发模型列表，请启动包含本次更新的 CodeKiln。';
    if (error.code === 'OUTCOME_UNKNOWN')
      return 'CodeKiln 未能确认请求结果。请查看本机应用，不要直接重发。';
    return 'CodeKiln 未能完成该请求，请在本机应用中检查。';
  }
  return error instanceof Error ? error.message : 'CodeKiln 请求失败。';
}

export function createCodeKilnMcp(target: Target, request: HostRequest): Server {
  const server = new Server(
    { name: 'codekiln-mcp', version: '0.2.0' },
    {
      capabilities: { tools: {} },
      instructions:
        'For a CodeKiln test request, call codekiln_list_models first and choose a preset by its description, then call codekiln_run_tests with that modelPresetId. Let the same call return the final report; do not set wait=false unless requested. If the wait expires, use the existing taskId with codekiln_task_status; do not start the task again.',
    }
  );
  const getRoots = async (): Promise<string[]> => {
    if (!server.getClientCapabilities()?.roots) return [];
    try {
      const { roots } = await server.listRoots(undefined, { timeout: 3_000 });
      return rootCandidates(roots);
    } catch {
      return [];
    }
  };
  const invoke = createTaskTools(target, request, getRoots);
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, context) => {
    try {
      const progressToken = context._meta?.progressToken;
      let progress = 0;
      const result = await invoke(params.name, params.arguments, {
        signal: context.signal,
        ...(progressToken !== undefined
          ? {
              onProgress: ({ taskId, status }) => {
                void context
                  .sendNotification({
                    method: 'notifications/progress',
                    params: {
                      progressToken,
                      progress: ++progress,
                      message: `CodeKiln ${taskId}: ${status}`,
                    },
                  })
                  .catch(() => {});
              },
            }
          : {}),
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: { ...result },
      };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: explain(error) }] };
    }
  });
  return server;
}
