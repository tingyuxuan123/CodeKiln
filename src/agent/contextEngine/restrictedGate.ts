import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export const RESTRICTED_REQUEST_NOTICE =
  'This is a restricted request: the context cannot fit a full normal request, so only compress_context and context_outline are available. Choose complete ranges that are settled and of low marginal value to the current task and compress them; the original goal and constraints are unchanged.';

const RESTRICTED_TOOL_NAMES = ['compress_context', 'context_outline'] as const;
const RESTRICTED_TOOL_SET = new Set<string>(RESTRICTED_TOOL_NAMES);

type ToolControls = Pick<ExtensionAPI, 'getActiveTools' | 'setActiveTools'>;

export class RestrictedGate {
  private originalTools: string[] | null = null;
  private committedSinceRestriction = false;

  get restricted(): boolean {
    return this.originalTools !== null;
  }

  update(pi: ToolControls, allowed: boolean): void {
    if (!allowed) {
      if (this.originalTools !== null) return;
      this.originalTools = [...pi.getActiveTools()];
      this.committedSinceRestriction = false;
      pi.setActiveTools([...RESTRICTED_TOOL_NAMES]);
      return;
    }
    if (this.originalTools === null || !this.committedSinceRestriction) return;
    this.reset(pi);
  }

  committed(): void {
    if (this.originalTools !== null) this.committedSinceRestriction = true;
  }

  reset(pi: ToolControls): void {
    this.committedSinceRestriction = false;
    if (this.originalTools === null) return;
    const restore = [...this.originalTools];
    // Pi retains the relative order of still-active tools. Remove the two temporary
    // declarations first if they weren't the original prefix (prompt-cache stability).
    if (pi.getActiveTools().some((name, index) => restore[index] !== name)) pi.setActiveTools([]);
    pi.setActiveTools(restore);
    this.originalTools = null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isRestrictedTool(value: unknown): boolean {
  const record = asRecord(value);
  return typeof record?.name === 'string' && RESTRICTED_TOOL_SET.has(record.name);
}

/**
 * Pi 1.10 declares tools through system messages (`toolsAdded` / `toolsRemoved`).
 * Keep the leading and later tool declarations aligned with the restricted active set.
 */
export function restrictSystemTools(messages: AgentMessage[]): AgentMessage[] {
  let changed = false;
  const output = messages.map((message) => {
    const record = asRecord(message);
    if (record?.role !== 'system') return message;
    const hasAdded = Array.isArray(record.toolsAdded);
    const hasRemoved = Array.isArray(record.toolsRemoved);
    if (!hasAdded && !hasRemoved) return message;

    const next: Record<string, unknown> = { ...record };
    let localChanged = false;
    if (hasAdded) {
      const added = (record.toolsAdded as unknown[]).filter(isRestrictedTool);
      if (added.length !== (record.toolsAdded as unknown[]).length) localChanged = true;
      if (added.length > 0) next.toolsAdded = added;
      else delete next.toolsAdded;
    }
    if (hasRemoved) {
      const removed = (record.toolsRemoved as unknown[]).filter(isRestrictedTool);
      if (removed.length !== (record.toolsRemoved as unknown[]).length) localChanged = true;
      if (removed.length > 0) next.toolsRemoved = removed;
      else delete next.toolsRemoved;
    }
    if (!localChanged) return message;
    changed = true;
    return next as unknown as AgentMessage;
  });
  return changed ? output : messages;
}
