import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { describe, expect, it, vi } from 'vitest';
import { RESTRICTED_REQUEST_NOTICE, RestrictedGate, restrictSystemTools } from './restrictedGate';

function fakePi(initial: string[]) {
  let active = [...initial];
  const setActiveTools = vi.fn((names: string[]) => {
    active = [...names];
  });
  return {
    pi: {
      getActiveTools: () => active,
      setActiveTools,
    },
    setActiveTools,
    active: () => active,
  };
}

describe('RestrictedGate', () => {
  it('saves active tools, narrows to maintenance tools, and restores after a commit plus allowed budget', () => {
    const { pi, setActiveTools, active } = fakePi(['read', 'bash', 'compress_context']);
    const gate = new RestrictedGate();
    expect(gate.restricted).toBe(false);

    gate.update(pi, false);
    expect(gate.restricted).toBe(true);
    expect(setActiveTools).toHaveBeenCalledTimes(1);
    expect(active()).toEqual(['compress_context', 'context_outline']);

    gate.update(pi, false);
    expect(setActiveTools).toHaveBeenCalledTimes(1);

    gate.update(pi, true);
    expect(gate.restricted).toBe(true);
    expect(setActiveTools).toHaveBeenCalledTimes(1);

    gate.committed();
    gate.update(pi, true);
    expect(gate.restricted).toBe(false);
    expect(setActiveTools).toHaveBeenLastCalledWith(['read', 'bash', 'compress_context']);
    expect(active()).toEqual(['read', 'bash', 'compress_context']);

    gate.update(pi, false);
    expect(gate.restricted).toBe(true);
    expect(active()).toEqual(['compress_context', 'context_outline']);
  });

  it('stays restricted while the budget is still disallowed and restores later', () => {
    const { pi, active } = fakePi(['read']);
    const gate = new RestrictedGate();
    gate.update(pi, false);
    gate.committed();
    gate.update(pi, false);
    expect(gate.restricted).toBe(true);
    expect(active()).toEqual(['compress_context', 'context_outline']);
    gate.update(pi, true);
    expect(gate.restricted).toBe(false);
    expect(active()).toEqual(['read']);
  });

  it('reset restores tools on abort and is idempotent when not restricted', () => {
    const { pi, setActiveTools, active } = fakePi(['read', 'edit']);
    const gate = new RestrictedGate();
    gate.reset(pi);
    expect(setActiveTools).not.toHaveBeenCalled();

    gate.update(pi, false);
    gate.reset(pi);
    expect(gate.restricted).toBe(false);
    expect(active()).toEqual(['read', 'edit']);
    setActiveTools.mockClear();
    gate.reset(pi);
    expect(setActiveTools).not.toHaveBeenCalled();
  });

  it('does not save a live reference to the original tool list', () => {
    const original = ['read', 'bash'];
    let active = original;
    const setActiveTools = vi.fn((names: string[]) => {
      active = names;
    });
    const pi = {
      getActiveTools: () => active,
      setActiveTools,
    };
    const gate = new RestrictedGate();
    gate.update(pi, false);
    original.push('later-mutation');
    gate.committed();
    gate.update(pi, true);
    expect(active).toEqual(['read', 'bash']);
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
