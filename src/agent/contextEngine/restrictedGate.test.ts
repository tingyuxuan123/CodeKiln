import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import { RESTRICTED_REQUEST_NOTICE, RestrictedGate, restrictSystemTools } from './restrictedGate';

describe('RestrictedGate', () => {
  it('restores only after both a commit and an allowed normal budget', () => {
    const gate = new RestrictedGate();
    expect(gate.restricted).toBe(false);
    gate.update(false);
    gate.update(true);
    expect(gate.restricted).toBe(true);
    gate.committed();
    gate.update(true);
    expect(gate.restricted).toBe(false);
    gate.update(false);
    gate.update(true);
    expect(gate.restricted).toBe(true);
  });

  it('stays restricted while the budget is still disallowed and restores later', () => {
    const gate = new RestrictedGate();
    gate.update(false);
    gate.committed();
    gate.update(false);
    expect(gate.restricted).toBe(true);
    gate.update(true);
    expect(gate.restricted).toBe(false);
  });

  it('settlement clears restricted state and commit evidence', () => {
    const gate = new RestrictedGate();
    gate.update(false);
    gate.committed();
    gate.reset();
    gate.reset();
    expect(gate.restricted).toBe(false);
    gate.update(false);
    expect(gate.requiresMaintenance(true)).toBe(true);
  });
});

describe('restrictSystemTools', () => {
  it('narrows toolsAdded and toolsRemoved across system messages without mutating input', () => {
    const compress = { name: 'compress_context', description: 'compress', parameters: {} };
    const outline = { name: 'context_outline', description: 'outline', parameters: {} };
    const read = { name: 'read', description: 'read', parameters: {} };
    const system = {
      role: 'system',
      content: 'prompt',
      sections: { rules: 'keep me' },
      toolsAdded: [compress, read, outline],
      timestamp: 1,
    } as unknown as AgentMessage;
    const later = {
      role: 'system',
      content: '',
      toolsRemoved: [{ name: 'read' }, { name: 'compress_context' }],
      timestamp: 2,
    } as unknown as AgentMessage;
    const user = {
      role: 'user',
      content: 'hello',
      timestamp: 3,
    } as unknown as AgentMessage;
    const messages = [system, later, user];

    const restricted = restrictSystemTools(messages);
    const first = restricted[0] as unknown as {
      content: string;
      sections: Record<string, string>;
      toolsAdded: Array<{ name: string }>;
      timestamp: number;
    };
    expect(first.content).toBe('prompt');
    expect(first.sections).toEqual({ rules: 'keep me' });
    expect(first.timestamp).toBe(1);
    expect(first.toolsAdded).toEqual([compress, outline]);
    const second = restricted[1] as unknown as {
      toolsRemoved: Array<{ name: string }>;
      timestamp: number;
    };
    expect(second.toolsRemoved).toEqual([{ name: 'compress_context' }]);
    expect(second.timestamp).toBe(2);
    expect(restricted[2]).toBe(user);
    expect((system as unknown as { toolsAdded: unknown[] }).toolsAdded).toHaveLength(3);
  });

  it('omits emptied tool declarations and leaves other system messages untouched', () => {
    const system = {
      role: 'system',
      content: 'prompt',
      toolsAdded: [{ name: 'read' }],
      timestamp: 1,
    } as unknown as AgentMessage;
    const later = {
      role: 'system',
      content: 'rules',
      sections: { a: 'b' },
      timestamp: 2,
    } as unknown as AgentMessage;
    const messages = [system, later];
    const restricted = restrictSystemTools(messages);
    expect((restricted[0] as unknown as Record<string, unknown>).toolsAdded).toBeUndefined();
    expect((restricted[0] as unknown as Record<string, unknown>).content).toBe('prompt');
    expect(restricted[1]).toBe(later);

    const clean = [later];
    expect(restrictSystemTools(clean)).toBe(clean);
  });

  it('publishes the restricted request notice naming both maintenance tools', () => {
    expect(RESTRICTED_REQUEST_NOTICE).toContain('restricted request');
    expect(RESTRICTED_REQUEST_NOTICE).toContain('compress_context and context_outline');
  });
});
