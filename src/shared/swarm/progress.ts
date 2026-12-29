import type { Member, MemberTodo, SwarmContext, SwarmState, SwarmUsage } from './model';
import type { MemberName } from './names';
import { type SwarmDecision, SwarmTx } from './transaction';

export function todoProgressOf(todos: readonly MemberTodo[]): Member['todoProgress'] {
  return todos.length > 0
    ? { done: todos.filter(({ status }) => status === 'done').length, total: todos.length }
    : null;
}

export interface MemberProgress {
  readonly member: MemberName;
  readonly usage?: SwarmUsage;
  readonly todos?: readonly MemberTodo[];
  readonly session?: NonNullable<Member['session']>;
  readonly model?: string;
  readonly modelSource?: Member['modelSource'];
  readonly modelPreset?: Member['modelPreset'];
  readonly thinking?: Member['thinking'];
  readonly ranBackgroundCommand?: true;
  readonly claimedPaths?: readonly string[];
}

export function recordMemberProgress(
  state: SwarmState,
  progress: MemberProgress,
  ctx: SwarmContext
): SwarmDecision {
  const tx = new SwarmTx(state, ctx);
  if (!state.members.has(progress.member)) return tx.decision();
  const { claimedPaths } = progress;
  tx.updateMember(progress.member, (m) => ({
    ...(claimedPaths && m.kind === 'general' && m.workingCopy.kind === 'claims'
      ? { ...m, workingCopy: { ...m.workingCopy, paths: claimedPaths } }
      : m),
    usage: progress.usage ?? m.usage,
    ...(progress.todos
      ? { todos: progress.todos, todoProgress: todoProgressOf(progress.todos) }
      : {}),
    session: progress.session ?? m.session,
    ...(progress.model
      ? {
          model: progress.model,
          modelSource: progress.modelSource,
          modelPreset: progress.modelPreset,
          thinking: progress.thinking,
        }
      : {}),
    ranBackgroundCommand: m.ranBackgroundCommand || progress.ranBackgroundCommand === true,
  }));
  return tx.decision();
}
