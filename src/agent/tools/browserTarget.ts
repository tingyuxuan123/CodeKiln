import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { type BrowserTarget, parseBrowserTarget } from '@shared/browser/target';
import { throwUnlessAllowed } from '../approval';
import type { BrowserInvoker } from './browser';

type ApprovalOutcome = Parameters<typeof throwUnlessAllowed>[0];

/** 只问一句「要不要切到你自己的浏览器」，返回审批门的判定。 */
export type BrowserTargetAsk = (summary: string, signal?: AbortSignal) => Promise<ApprovalOutcome>;

const SUMMARY: Record<Exclude<BrowserTarget, 'builtin'>, string> = {
  external:
    'Use your own browser instead of the built-in one. CodeKiln can then open, read, click and type in the tabs you put in the CodeKiln tab group — your signed-in sessions included. Your browser shows a debugging banner while it is attached.',
};

/**
 * 切到「用户自己的浏览器」。这是提高权限的一步，所以模型只能**提议**：
 * 先过会话审批门，批准后才把选择交给 Main。Main 仍会再校验扩展是否真的
 * 连上，连不上就原地报错，不静默落回内置。
 */
export function createBrowserTargetTool(
  invoker: Pick<BrowserInvoker, 'invoke'>,
  ask: BrowserTargetAsk
): ToolDefinition {
  return {
    name: 'browser_target',
    label: 'Browser target',
    description:
      'Choose which browser the browser_* tools drive for this conversation. Defaults to the ' +
      'built-in browser (CodeKiln owns it; it has its own sign-ins). Switch to "external" ONLY ' +
      'when the user asked for their own browser — it raises what the agent can reach, so the ' +
      'user is asked to confirm. It fails when the user’s browser is not connected yet; never ' +
      'retry silently, tell the user what is missing. Once switched, the choice holds for this ' +
      'conversation; switch back with "builtin" when the user is done.',
    promptSnippet:
      "browser_target: pick built-in vs the user's own browser for browser_* tools — propose " +
      '"external" only when the user asked for their browser; the user confirms',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: ['builtin', 'external'],
          description:
            "builtin: CodeKiln's own browser (default). external: the user's browser, reached " +
            'through the CodeKiln extension on the tabs in its tab group.',
        },
      },
      required: ['target'],
      additionalProperties: false,
    } as unknown as ToolDefinition['parameters'],
    async execute(_toolCallId, params, signal) {
      const raw = params as { target?: unknown };
      const target = parseBrowserTarget(raw.target);
      if (!target) throw new Error('target must be "builtin" or "external"');
      if (target === 'external') {
        // 阻断点在审批：模型不能单方面把用户自己的浏览器交给自己。
        throwUnlessAllowed(await ask(SUMMARY.external, signal));
      }
      const result = await invoker.invoke('target', { target }, signal);
      return {
        content: [{ type: 'text' as const, text: renderResult(result) }],
        details: undefined,
      };
    },
  };
}

function renderResult(result: unknown): string {
  const value =
    result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
  const target = typeof value?.target === 'string' ? value.target : 'builtin';
  if (target !== 'external')
    return 'Browser tools now drive the built-in browser for this conversation.';
  const browser = typeof value?.browser === 'string' ? value.browser : 'your browser';
  return `Browser tools now drive ${browser}. Only tabs in the CodeKiln tab group are reachable.`;
}
