import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import { withCoordinatorGate, withVerifierCommandGate } from './coordinatorGate';

function stubTool(name: string): ToolDefinition {
  return {
    name,
    label: name,
    description: name,
    parameters: {} as ToolDefinition['parameters'],
    execute: vi.fn(async () => ({
      content: [{ type: 'text' as const, text: 'ok' }],
      details: undefined,
    })),
  };
}

describe('withCoordinatorGate', () => {
  it('passes everything through when swarm coordinator read-only mode is inactive', async () => {
    const write = stubTool('write');
    const gated = withCoordinatorGate(write, { active: () => false });
    await expect(
      gated.execute('1', { path: 'a.ts', content: 'x' }, undefined, undefined, {} as never)
    ).resolves.toMatchObject({ content: [{ text: 'ok' }] });
  });

  it('blocks write tools, subagent, plugins, MCP, and mutating bash while allowing read-only tools & bash', async () => {
    const host = { active: () => true };

    for (const blocked of [
      'write',
      'edit',
      'apply_patch',
      'memory_write',
      'subagent',
      'plugin_demo_act',
      'mcp__github__create_issue',
      'tool_search',
      'computer',
    ]) {
      const gated = withCoordinatorGate(stubTool(blocked), host);
      await expect(gated.execute('1', {}, undefined, undefined, {} as never)).rejects.toThrow(
        /Swarm coordinator/i
      );
    }

    // Read-only tools and swarm tools stay allowed.
    for (const allowed of [
      'read',
      'grep',
      'find',
      'ls',
      'swarm_spawn',
      'swarm_land',
      'board_post',
    ]) {
      const gated = withCoordinatorGate(stubTool(allowed), host);
      await expect(
        gated.execute('1', {}, undefined, undefined, {} as never)
      ).resolves.toBeDefined();
    }

    // Bash allows read-only commands and denies mutating ones.
    const bash = withCoordinatorGate(stubTool('bash'), host);
    await expect(
      bash.execute('1', { command: 'git status && git diff' }, undefined, undefined, {} as never)
    ).resolves.toBeDefined();
    await expect(
      bash.execute('2', { command: 'echo bad > file.txt' }, undefined, undefined, {} as never)
    ).rejects.toThrow(/read-only/i);
  });
});

describe('withVerifierCommandGate', () => {
  it('allows arbitrary test commands inside a worker copy and restricts elsewhere to read-only', async () => {
    const bash = withVerifierCommandGate(stubTool('bash'), {
      allowedCopyPaths: () => ['/tmp/copies/wc-1/repo'],
    });
    await expect(
      bash.execute(
        '1',
        { command: 'cd /tmp/copies/wc-1/repo && pnpm test' },
        undefined,
        undefined,
        {} as never
      )
    ).resolves.toBeDefined();
    await expect(
      bash.execute('2', { command: 'git status' }, undefined, undefined, {} as never)
    ).resolves.toBeDefined();
    await expect(
      bash.execute('3', { command: 'pnpm test' }, undefined, undefined, {} as never)
    ).rejects.toThrow(/working copy|read-only/i);
  });
});
