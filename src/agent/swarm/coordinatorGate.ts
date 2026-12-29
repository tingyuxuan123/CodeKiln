import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { DEVICE_TOOL_NAMES } from '@shared/device-agent';
import { classifyReadOnlyCommand, isCommandInsideCopy } from '@shared/swarm/readOnlyCommand';
import { DESIGN_TOOL_NAMES } from '@shared/types/design';

const COORDINATOR_DENIED_TOOLS = new Set<string>([
  ...DEVICE_TOOL_NAMES,
  ...DESIGN_TOOL_NAMES,
  'write',
  'edit',
  'apply_patch',
  'memory_write',
  'publish_wiki',
  'subagent',
  'todo',
  'working_state_update',
  'generate_image',
  'edit_image',
  'computer',
  'tool_search',
]);

const COMMAND_TOOL_NAMES = new Set(['bash', 'powershell', 'shell']);

function isMcpOrPluginTool(name: string): boolean {
  return name.startsWith('plugin_') || name.startsWith('mcp__') || name.startsWith('mcp_');
}

function extractCommandText(params: unknown): string {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return '';
  const record = params as Record<string, unknown>;
  return typeof record.command === 'string' ? record.command : '';
}

/**
 * 蜂群运行期间的协调者严格只读闸门（选项 A）：
 * - 禁写文件工具、subagent、设备/设计/图像工具、插件工具与 MCP 工具；
 * - bash/powershell 仅放行只读命令白名单。
 * 首次 swarm_spawn 后在同一回合内立即生效。
 */
export function withCoordinatorGate<T extends ToolDefinition>(
  definition: T,
  deps: { readonly active: () => boolean }
): T {
  return {
    ...definition,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      if (!deps.active()) {
        return definition.execute(toolCallId, params, signal, onUpdate, ctx);
      }
      const name = definition.name;
      if (COORDINATOR_DENIED_TOOLS.has(name) || isMcpOrPluginTool(name)) {
        throw new Error(
          `Swarm coordinator is read-only while workers are active: "${name}" is disabled. Delegate changes or MCP calls to a swarm worker.`
        );
      }
      if (COMMAND_TOOL_NAMES.has(name)) {
        const command = extractCommandText(params);
        const verdict = classifyReadOnlyCommand(command);
        if (!verdict.allowed) {
          throw new Error(
            `Swarm coordinator shell is read-only while workers are active (${verdict.reason}). Delegate write commands to a worker.`
          );
        }
      }
      return definition.execute(toolCallId, params, signal, onUpdate, ctx);
    },
  } as T;
}

/**
 * 核实者（verifier）命令闸门：
 * 在某个工蜂的工作副本内（`cd <copyPath> && ...`）允许运行测试/构建等任意命令；
 * 其余位置仅放行只读命令白名单。
 */
export function withVerifierCommandGate<T extends ToolDefinition>(
  definition: T,
  deps: { readonly allowedCopyPaths: () => readonly string[] }
): T {
  if (!COMMAND_TOOL_NAMES.has(definition.name)) return definition;
  return {
    ...definition,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const command = extractCommandText(params);
      if (isCommandInsideCopy(command, deps.allowedCopyPaths())) {
        return definition.execute(toolCallId, params, signal, onUpdate, ctx);
      }
      const verdict = classifyReadOnlyCommand(command);
      if (!verdict.allowed) {
        throw new Error(
          `Verifier command outside a worker working copy must be read-only (${verdict.reason}). Prefix test commands with "cd <worker-copy-path> && ...".`
        );
      }
      return definition.execute(toolCallId, params, signal, onUpdate, ctx);
    },
  } as T;
}
