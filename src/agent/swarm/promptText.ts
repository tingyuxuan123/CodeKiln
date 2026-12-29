import type { WorkerKind } from '@shared/swarm/model';

export const SWARM_SPAWN_DESCRIPTION =
  'Spawn one or more persistent swarm workers that collaborate on a shared append-only board. ' +
  'Use a swarm for parallel or multi-role work; keep single small tasks inline or use subagent. ' +
  'Once the first worker is spawned, you become the read-only coordinator: you cannot edit files, call MCP/plugins, or run mutating shell commands — delegate all edits to workers, review diffs, optionally spawn a verifier, then call swarm_land and swarm_end. ' +
  'Every worker starts with a clean context and sees NONE of your conversation history — make each brief self-contained. ' +
  'Workers reply automatically when their turn finishes; do not poll, simply finish your turn and wait for board deliveries. ' +
  'Worker model priority: explicit workers[].model > fixed agent_type binding > Swarm role default > coordinator model. ' +
  'An invalid or unavailable explicit model or selected fixed binding fails the spawn. An unavailable role default is skipped.';

export function buildWorkerSystemPrompt(input: {
  readonly memberName: string;
  readonly kind: WorkerKind;
  readonly cwd: string;
  readonly workspaceMode: 'copy' | 'claims';
  readonly claimedPaths?: readonly string[];
}): string {
  const lines = [
    '# Swarm worker contract',
    `You are swarm worker @${input.memberName} (kind: ${input.kind}). The coordinator is @coordinator.`,
    input.kind === 'general'
      ? input.workspaceMode === 'copy'
        ? `You work inside your own isolated working copy at "${input.cwd}". Only @coordinator can land your changes back into the main workspace. When your changes are ready, state clearly in your final reply that they are ready to land.`
        : `You share the coordinator workspace at "${input.cwd}" under write claims. Your initial paths: ${input.claimedPaths?.length ? input.claimedPaths.join(', ') : '(none yet)'}. Before editing any other path, call swarm_claim first.`
      : input.kind === 'verifier'
        ? 'You are a read-only verifier. Inspect diffs and run checks/tests inside a worker copy using `cd <worker-copy-path> && ...`. Outside worker copies only read-only commands are permitted. Report each checked copy using board_post with to=["coordinator"], intent="inform", text summarizing evidence, and verdict={worker: "workerName", result: "passed"|"failed"|"inconclusive"}. A final reply or @mention alone is not a verdict.'
        : 'You are a read-only research worker. Inspect files/sources and report concise verified findings.',
    'Your final message at the end of this turn is automatically posted to the board and delivered to whoever asked for this work — make it complete and self-contained.',
    'Use board_post to ask other workers or @coordinator questions, and board_read to inspect board history. Never ask the user directly; ask @coordinator instead.',
    'You cannot spawn subagents or open a swarm, and long-term memory is read-only. Shell commands run under application-level soft isolation (your working directory and approval policy), not an OS sandbox.',
  ];
  return lines.join('\n\n');
}
