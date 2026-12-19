import { getCurrentTools, type Tool } from '@earendil-works/pi-ai';
import type { InlineExtension, SessionManager } from '@earendil-works/pi-coding-agent';
import { type BudgetConfig, estimateLocalTokens } from '@shared/contextEngine';
import type { MemoryResident } from '@shared/memory/types';
import { createCompressContextTool } from '../tools/compressContext';
import { createContextQueryTools } from '../tools/contextQuery';
import { createContextStatusTool } from '../tools/contextStatus';
import { createWorkingStateUpdateTool } from '../tools/workingStateUpdate';
import { ContextLedger } from './ledger';
import { type MemoryRequestCandidate, memoryCandidate } from './memoryPrefix';
import { projectContextMessages } from './projector';
import { CONTEXT_ENGINE_PROMPT } from './prompt';
import { RestrictedGate, restrictSystemTools } from './restrictedGate';

interface Options {
  cwd: string;
  manager: SessionManager;
  resident?: () => Promise<MemoryResident>;
  config: () => BudgetConfig;
  remote?: Parameters<typeof createContextQueryTools>[0]['remote'];
}

/** One engine per parent generation. No provider payloads or global tool state are retained. */
export function contextEngineInlineExtension(options: Options) {
  const ledger = new ContextLedger(options.manager);
  const gate = new RestrictedGate();
  const snapshot = () => ledger.snapshot();
  let measured: Pick<ReturnType<typeof projectContextMessages>, 'report' | 'top'> | undefined;
  let sampleConfig: BudgetConfig | undefined;
  let cacheReadRatio: number | undefined;
  let fullOverhead = 0;
  let normalTools: Tool[] | undefined;
  let failed = false;
  let candidate: MemoryRequestCandidate | undefined;
  const status = () => {
    if (!measured) throw new Error('No context projection for this session yet');
    return { ...measured, restricted: gate.restricted, cacheReadRatio };
  };
  const tools = [
    createCompressContextTool({
      snapshot,
      commit: (id, plans) => {
        const blocks = ledger.commit(id, plans);
        gate.committed();
        return blocks;
      },
    }),
    createWorkingStateUpdateTool({ snapshot, save: (state) => ledger.save(state) }),
    createContextStatusTool({ snapshot, status }),
    ...createContextQueryTools({
      snapshot,
      config: options.config,
      baseLocalTokens: () => status().report.localEstimate,
      restricted: () => gate.restricted,
      remote: options.remote,
    }),
  ];
  const extension: InlineExtension = {
    name: 'enso-context-engine',
    hidden: true,
    factory(pi) {
      pi.on('before_agent_start', (event) => {
        event.systemPromptOptions.sections.context_engine = CONTEXT_ENGINE_PROMPT;
      });
      pi.on('context', async (event, ctx) => {
        candidate = undefined;
        failed = false;
        try {
          const state = snapshot();
          const memory = options.resident
            ? await memoryCandidate(options.manager, state, options.resident)
            : undefined;
          const config = options.config();
          if (!gate.restricted) {
            const active = new Set(pi.getActiveTools());
            fullOverhead = estimateLocalTokens({
              prompt: ctx.getSystemPrompt(),
              tools: pi
                .getAllTools()
                .filter((t) => active.has(t.name))
                .map(({ name, description, parameters }) => ({ name, description, parameters })),
            });
          }
          const project = (restricted: boolean) =>
            projectContextMessages(event.messages, state, {
              config,
              cwd: options.cwd,
              restricted,
              overhead: fullOverhead,
              memory,
              memoryErrors: memory?.warnings,
            });
          const normal = project(false);
          gate.update(pi, normal.report.allowed);
          const { messages, report, top } = gate.restricted ? project(true) : normal;
          measured = { report, top };
          candidate = memory;
          // Restricted declarations are smaller than the baseline cost used to decide
          // when to restore them. Never calibrate normal requests with that sample.
          sampleConfig = gate.restricted ? undefined : config;
          return { messages };
        } catch {
          // Pi catches exceptions from extension hooks and keeps the original history.
          // Abort AND drop the unprojected content even for adapters ignoring cancellation.
          failed = true;
          sampleConfig = undefined;
          ctx.abort();
          return { messages: [] };
        }
      });
      // Pi restores its system/tool patches after `context`, including the original tools of
      // the current turn. Filter that restored view too, never the persisted system messages.
      pi.on('context_with_system', ({ messages }) => {
        if (failed)
          return {
            messages: [
              {
                role: 'system',
                content: 'Context projection failed; request cancelled.',
                timestamp: Date.now(),
              },
            ],
          };
        if (gate.restricted) {
          normalTools ??= getCurrentTools(messages);
          return { messages: restrictSystemTools(messages) };
        }
        if (!normalTools) return;
        const active = new Set(pi.getActiveTools());
        const declared = new Set(getCurrentTools(messages).map((t) => t.name));
        const missing = normalTools.filter((t) => active.has(t.name) && !declared.has(t.name));
        normalTools = undefined;
        if (!missing.length) return;
        // This request was built before setActiveTools; replay a final tool delta in
        // the last system entry, leaving transcript order and prompt content intact.
        const index = messages.findLastIndex((m) => m.role === 'system');
        const system = messages[index];
        if (system?.role !== 'system') return;
        const restored = messages.slice();
        restored[index] = {
          ...system,
          toolsRemoved: system.toolsRemoved?.filter((t) => !active.has(t.name)),
          toolsAdded: [...(system.toolsAdded ?? []), ...missing],
        };
        return { messages: restored };
      });
      const sent = () => {
        candidate?.commit(gate.restricted);
        candidate = undefined;
      };
      pi.on('before_provider_request', sent);
      pi.on('provider_stream_event', sent);
      pi.on('tool_call', (event) => {
        sent();
        if (
          gate.restricted &&
          event.toolName !== 'compress_context' &&
          event.toolName !== 'context_outline'
        )
          return {
            block: true,
            reason: 'Context limit: only compress_context and context_outline are available.',
          };
      });
      pi.on('turn_end', (event) => {
        const message = event.message;
        if (
          message.role === 'assistant' &&
          message.stopReason !== 'aborted' &&
          message.stopReason !== 'error'
        )
          sent();
        if (
          !measured ||
          !sampleConfig ||
          message.role !== 'assistant' ||
          message.stopReason === 'error' ||
          message.stopReason === 'aborted'
        )
          return;
        const { input, cacheRead, cacheWrite } = message.usage;
        const actual = input + cacheRead + cacheWrite;
        if (actual > 0) {
          cacheReadRatio = cacheRead / actual;
          ledger.record(sampleConfig, {
            actual,
            local: measured.report.localEstimate,
            estimatedBeforeSend: measured.report.estimate,
          });
        }
        sampleConfig = undefined;
      });
      const restore = () => {
        candidate = undefined;
        gate.reset(pi);
        normalTools = undefined;
        sampleConfig = undefined;
      };
      pi.on('agent_settled', restore);
      pi.on('session_shutdown', restore);
      pi.on('session_start', restore);
    },
  };
  return {
    extension,
    tools,
    ledger,
    status,
    occupancy: () => (measured ? { ...status(), snapshot: snapshot() } : undefined),
  };
}
