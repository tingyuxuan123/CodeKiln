import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { getCurrentSystemPrompt, getCurrentTools, type Tool } from '@earendil-works/pi-ai';
import type {
  AgentSession,
  InlineExtension,
  SessionManager,
} from '@earendil-works/pi-coding-agent';
import {
  type BudgetConfig,
  type BudgetReport,
  estimateLocalTokens,
  evaluateBudget,
  modelConfigIdentity,
} from '@shared/contextEngine';
import type { RequestManifest } from '@shared/contextEngine/requestManifest';
import type { MemoryResident } from '@shared/memory/types';
import { sanitizeAgentMessages } from '../imageContext';
import { isLegacyMemoryReviewMessage } from '../legacyMemoryReviewHistory';
import { type MicrocompactOptions, previewMicrocompact } from '../microcompact';
import { guardThresholdCompaction } from '../sessionAdapter';
import { createCompressContextTool } from '../tools/compressContext';
import { createContextQueryTools } from '../tools/contextQuery';
import { createContextStatusTool } from '../tools/contextStatus';
import { createWorkingStateUpdateTool } from '../tools/workingStateUpdate';
import { ContextLedger, type SessionContextSnapshot } from './ledger';
import {
  budgetBlocked,
  formatBudgetBlockedMessage,
  maintenanceResponse,
} from './maintenanceStream';
import { committedMemory, type MemoryRequestCandidate, memoryCandidate } from './memoryPrefix';
import { budgetBodyTokens } from './messageBudget';
import { type ProjectContextResult, projectContextMessages } from './projector';
import { CONTEXT_ENGINE_PROMPT } from './prompt';
import { maintenanceTool, RestrictedGate, restrictSystemTools } from './restrictedGate';

interface Options {
  cwd: string;
  manager: SessionManager;
  microcompact: MicrocompactOptions;
  resident?: () => Promise<MemoryResident>;
  config: () => BudgetConfig;
  remote?: Parameters<typeof createContextQueryTools>[0]['remote'];
}

function manifest(
  revision: string,
  measured: ProjectContextResult,
  restricted: boolean
): RequestManifest {
  return {
    revision,
    budget: measured.report,
    largest: measured.top,
    partitions: measured.partitions,
    restricted,
  };
}

function costs(prompt: string, tools: Pick<Tool, 'name' | 'parameters' | 'description'>[]) {
  return {
    overhead: estimateLocalTokens({ prompt, tools }),
    toolTokens: tools.length ? estimateLocalTokens(tools) : 0,
  };
}

function loadoutCosts(
  prompt: string,
  names: string[],
  definitions: ReturnType<AgentSession['getAllTools']>
) {
  const active = new Set(names);
  const tools = definitions
    .filter((tool) => active.has(tool.name))
    .map(({ name, description, parameters }) => ({ name, description, parameters }));
  return {
    full: costs(prompt, tools),
    limited: costs(
      prompt,
      tools.filter((tool) => maintenanceTool(tool.name))
    ),
  };
}

/** One engine per parent generation. No provider payloads or global tool state are retained. */
export function contextEngineInlineExtension(options: Options) {
  const ledger = new ContextLedger(options.manager);
  const gate = new RestrictedGate();
  const snapshot = () => ledger.snapshot();
  let measured: Pick<ReturnType<typeof projectContextMessages>, 'report' | 'top'> | undefined;
  let measuredConfigId: string | undefined;
  let normalBudget: BudgetReport | undefined;
  let sampleConfig: BudgetConfig | undefined;
  let cacheReadRatio: number | undefined;
  let lastLoadout: ReturnType<typeof loadoutCosts> | undefined;
  let prepared: RequestManifest | undefined;
  let compactedPreview:
    | { state: SessionContextSnapshot; configId: string; next: RequestManifest }
    | undefined;
  let dispatched: RequestManifest | undefined;
  let failed = false;
  let candidate: MemoryRequestCandidate | undefined;
  const preview = (
    current: SessionContextSnapshot,
    loadout = lastLoadout,
    pending: AgentMessage[] = []
  ): RequestManifest | undefined => {
    if (!loadout || failed) return undefined;
    // Mirror the worker's pre-projection hooks without committing their edits or notices.
    const projection = options.manager.buildSessionProjection();
    const cleaned = previewMicrocompact(
      projection.messages.concat(pending).filter((message) => message.role !== 'system'),
      () => projection.entries,
      options.microcompact
    );
    const messages = sanitizeAgentMessages(
      cleaned.messages.filter((m) => !isLegacyMemoryReviewMessage(m))
    );
    const config = options.config();
    const memory = options.resident ? committedMemory(options.manager, current) : undefined;
    const build = (restricted: boolean) =>
      projectContextMessages(messages, current, {
        config,
        cwd: options.cwd,
        restricted,
        ...(restricted ? loadout.limited : loadout.full),
        memory,
      });
    const normal = build(false);
    const restricted = gate.requiresMaintenance(normal.report.allowed);
    return manifest(current.revision, restricted ? build(true) : normal, restricted);
  };
  // Only called on a Pi threshold hit. Edits can invalidate nextPreview, and a resumed
  // session may not have sent anything yet. Never write refs or trust the last request here.
  const needsFallbackCompaction = (
    session: AgentSession,
    pending: AgentMessage[] = []
  ): boolean => {
    try {
      const state = new ContextLedger(options.manager, true).snapshot();
      const loadout = loadoutCosts(
        session.systemPrompt,
        session.getActiveToolNames(),
        session.getAllTools()
      );
      return preview(state, loadout, pending)?.budget.allowed === false;
    } catch {
      // Unknown is not overflow. The context hook and dispatch gate still fail closed.
      return false;
    }
  };
  const refreshCompactedPreview = (state: SessionContextSnapshot, configId: string) => {
    const next = preview(state);
    compactedPreview = next && { state, configId, next };
    return next;
  };
  const currentPreview = (state: SessionContextSnapshot) => {
    const configId = modelConfigIdentity(options.config());
    if (compactedPreview) {
      // The ledger snapshot tracks the exact branch leaf, unlike the search-cursor revision.
      return compactedPreview.state === state && compactedPreview.configId === configId
        ? compactedPreview.next
        : refreshCompactedPreview(state, configId);
    }
    return measuredConfigId !== configId ? preview(state) : state.nextPreview;
  };
  const status = () => {
    if (!measured) throw new Error('No context projection for this session yet');
    const current = snapshot();
    const nextPreview = currentPreview(current) ?? preview(current);
    return {
      report: nextPreview?.budget ?? measured.report,
      top: nextPreview?.largest ?? measured.top,
      restricted: nextPreview?.restricted ?? gate.restricted,
      cacheReadRatio,
      lastSent: dispatched ?? current.lastSent,
      nextPreview,
    };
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
      baseLocalTokens: () => measured?.report.localEstimate ?? 0,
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
        compactedPreview = undefined;
        candidate = undefined;
        prepared = undefined;
        dispatched = undefined;
        failed = false;
        try {
          const state = snapshot();
          const memory = options.resident
            ? await memoryCandidate(options.manager, state, options.resident)
            : undefined;
          const config = options.config();
          const loadout = loadoutCosts(
            ctx.getSystemPrompt(),
            pi.getActiveTools(),
            pi.getAllTools()
          );
          lastLoadout = loadout;
          const project = (restricted: boolean) =>
            projectContextMessages(event.messages, state, {
              config,
              cwd: options.cwd,
              restricted,
              ...(restricted ? loadout.limited : loadout.full),
              memory,
              memoryErrors: memory?.warnings,
            });
          const normal = project(false);
          normalBudget = normal.report;
          gate.update(normal.report.allowed);
          const selected = gate.restricted ? project(true) : normal;
          const { messages, report, top } = selected;
          prepared = manifest(state.revision, selected, gate.restricted);
          measured = { report, top };
          measuredConfigId = modelConfigIdentity(config);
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
        if (gate.restricted) return { messages: restrictSystemTools(messages) };
      });
      const sent = () => {
        if (!prepared || dispatched) return;
        dispatched = prepared;
        cacheReadRatio = undefined;
        candidate?.commit(gate.restricted);
        candidate = undefined;
      };
      // Creating a lazy provider stream does not imply dispatch: authentication
      // can still fail locally. Use response evidence, including SDK adapters
      // which emit only a completed assistant message.
      pi.on('after_provider_response', sent);
      pi.on('provider_stream_event', sent);
      pi.on('message_end', ({ message }) => {
        if (message.role !== 'assistant') return;
        const { input, cacheRead, cacheWrite } = message.usage;
        const actualInput = input + cacheRead + cacheWrite;
        if (actualInput > 0 || (message.stopReason !== 'error' && message.stopReason !== 'aborted'))
          sent();
        if (!dispatched) return;
        if (actualInput > 0) {
          cacheReadRatio = cacheRead / actualInput;
          dispatched = { ...dispatched, actualInput, cachedRead: cacheRead, cacheWrite };
        }
      });
      pi.on('tool_call', (event) => {
        sent();
        if (gate.restricted && !maintenanceTool(event.toolName))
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
        if (!dispatched || message.role !== 'assistant') return;
        if (
          sampleConfig &&
          dispatched.actualInput &&
          message.stopReason !== 'error' &&
          message.stopReason !== 'aborted'
        ) {
          ledger.record(sampleConfig, {
            actual: dispatched.actualInput,
            local: dispatched.budget.localEstimate,
            estimatedBeforeSend: dispatched.budget.estimate,
          });
        }
        sampleConfig = undefined;
        const nextPreview = preview(snapshot());
        if (nextPreview) measuredConfigId = modelConfigIdentity(options.config());
        ledger.recordRequest({
          version: 1,
          lastSent: dispatched,
          ...(nextPreview ? { nextPreview } : {}),
        });
        dispatched = undefined;
      });
      const restore = () => {
        candidate = undefined;
        dispatched = undefined;
        prepared = undefined;
        normalBudget = undefined;
        gate.reset();
        sampleConfig = undefined;
      };
      pi.on('agent_settled', restore);
      pi.on('session_shutdown', restore);
      pi.on('session_start', restore);
      // Pi has committed the summary and kept tail before session_compact, then publishes
      // compaction_end. Refresh once, not on every streamed message or tool result.
      pi.on('session_compact', () => {
        if (measured && !failed)
          refreshCompactedPreview(snapshot(), modelConfigIdentity(options.config()));
      });
    },
  };
  return {
    needsFallbackCompaction,
    bind(session: AgentSession) {
      guardThresholdCompaction(session, (pending) => needsFallbackCompaction(session, pending));
      const stream = session.agent.streamFunction;
      if (!stream) return;
      session.agent.streamFunction = async (model, context, optionsForRequest) => {
        // Summaries and compactions have their own routing id and budget.
        if (session.isCompacting || optionsForRequest?.sessionId !== session.sessionId) {
          return stream.call(session.agent, model, context, optionsForRequest);
        }
        if (failed) return budgetBlocked(model, 'Context projection failed; request cancelled.');
        if (gate.restricted) {
          const state = snapshot();
          const config = options.config();
          // The first real user is protected. Failed/aborted attempts remain
          // in the ledger even after retry removes them from the projection;
          // their budget is already zero, so summarizing them cannot help.
          if (
            state.messages[0]?.realUser &&
            state.messages.every(
              ({ message }, i) =>
                i === 0 ||
                (message.role === 'assistant' &&
                  (message.stopReason === 'error' || message.stopReason === 'aborted'))
            )
          ) {
            candidate = undefined;
            return budgetBlocked(
              model,
              formatBudgetBlockedMessage('no-history', config, normalBudget ?? prepared?.budget)
            );
          }
          const tools = getCurrentTools(context.messages);
          const { overhead } = costs(getCurrentSystemPrompt(context.messages), tools);
          const body = budgetBodyTokens(context.messages, config);
          const finalReport = evaluateBudget(state.budget, config, overhead + body, true);
          if (
            !prepared?.budget.allowed ||
            !tools.some((t) => t.name === 'compress_context') ||
            tools.some((t) => !maintenanceTool(t.name)) ||
            !finalReport.allowed
          ) {
            candidate = undefined;
            const blockingReport = !finalReport.allowed
              ? finalReport
              : !prepared?.budget.allowed
                ? prepared?.budget
                : undefined;
            return budgetBlocked(
              model,
              formatBudgetBlockedMessage('maintenance-overflow', config, blockingReport)
            );
          }
        }
        const response = await stream.call(session.agent, model, context, optionsForRequest);
        return gate.restricted ? maintenanceResponse(response) : response;
      };
    },
    extension,
    tools,
    ledger,
    status,
    occupancy: () => {
      if (!measured || failed) return undefined;
      const state = snapshot();
      const current = currentPreview(state) ?? prepared;
      return {
        report: current?.budget ?? measured.report,
        restricted: current?.restricted ?? gate.restricted,
        snapshot: state,
      };
    },
  };
}
