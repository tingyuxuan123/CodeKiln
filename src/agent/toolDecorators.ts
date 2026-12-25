import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { DEVICE_TOOL_NAMES } from '@shared/device-agent';
import { isNestedToolCallId } from '@shared/toolCallId';
import { type RunawayGuard, withRunawayGuard } from './runawayGuard';
import { withSourceReference } from './sourceReference';
import { type SystemReminderRegistry, withSystemReminders } from './systemReminder';
import { type ToolOutputBudget, withToolOutputBudget } from './toolOutputBudget';

/** 模型可直接调用，但不能被其他工具经 ctx.executeTool 嵌套调用的工具（编排/交互/收费/设备类） */
const MODEL_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'tool_search',
  'submit_plan',
  'wait',
  'subagent',
  'coworker',
  'message_coworker',
  'message_main_agent',
  'explore_mark',
  'explore_fold',
  'goal_complete',
  'goal_blocked',
  'goal_wait',
  'ask_user',
  'todo',
  'task_output',
  'task_stop',
  'computer',
  ...DEVICE_TOOL_NAMES,
  // Paid image calls need a direct tool result for the durable chat preview.
  'generate_image',
  'edit_image',
]);

/**
 * 模型可见结果的装饰（引用 / 输出外置 / runaway / system reminder）。
 * 嵌套调用的结果只进调用方工具，跳过装饰：否则提醒被调用方吞掉、输出被外置成文件路径。
 * 编排/交互类工具标为 model-only：模型可直接调用，但不进嵌套可调用集。
 */
export function decorateSessionTools(
  tools: ToolDefinition[],
  options: {
    reminders: SystemReminderRegistry;
    runaway: RunawayGuard;
    budget: ToolOutputBudget;
  }
): ToolDefinition[] {
  return tools.map((tool) => {
    const decorated = withSystemReminders(
      withRunawayGuard(
        withToolOutputBudget(withSourceReference(tool), options.budget),
        options.runaway
      ),
      options.reminders
    );
    return {
      ...decorated,
      ...(MODEL_ONLY_TOOLS.has(tool.name) ? { exposure: 'model-only' as const } : {}),
      execute: (toolCallId, params, signal, onUpdate, ctx) =>
        (isNestedToolCallId(toolCallId) ? tool : decorated).execute(
          toolCallId,
          params,
          signal,
          onUpdate,
          ctx
        ),
    };
  });
}
