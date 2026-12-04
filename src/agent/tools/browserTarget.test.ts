import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import { createBrowserTargetTool } from './browserTarget';

const invoke = (tool: ToolDefinition, params: unknown, signal?: AbortSignal) =>
  tool.execute(
    'call-1',
    params as never,
    signal ?? new AbortController().signal,
    (() => {}) as never,
    {} as never
  );

const textOf = (result: unknown): string => {
  const content = (result as { content?: Array<{ text?: string }> }).content ?? [];
  return content.map((item) => item.text ?? '').join('');
};

describe('createBrowserTargetTool', () => {
  it('switching to the user browser waits for the user to allow it', async () => {
    const invoker = {
      invoke: vi.fn(async () => ({ target: 'external', browser: 'Google Chrome' })),
    };
    const ask = vi.fn(async (_summary: string) => 'allow' as const);
    const tool = createBrowserTargetTool(invoker, ask);
    const result = await invoke(tool, { target: 'external' });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]?.[0]).toMatch(/your own browser/i);
    expect(invoker.invoke).toHaveBeenCalledWith(
      'target',
      { target: 'external' },
      expect.anything()
    );
    expect(textOf(result)).toContain('Google Chrome');
  });

  it('a denied approval never reaches Main', async () => {
    const invoker = { invoke: vi.fn(async () => ({ target: 'external' })) };
    const tool = createBrowserTargetTool(invoker, async () => 'deny');
    await expect(invoke(tool, { target: 'external' })).rejects.toThrow(/denied/i);
    expect(invoker.invoke).not.toHaveBeenCalled();
  });

  it('switching back to the built-in browser asks nobody', async () => {
    const invoker = { invoke: vi.fn(async () => ({ target: 'builtin' })) };
    const ask = vi.fn(async (_summary: string) => 'allow' as const);
    const tool = createBrowserTargetTool(invoker, ask);
    const result = await invoke(tool, { target: 'builtin' });
    expect(ask).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('built-in browser');
  });

  it('refuses a target that is not one of the two', async () => {
    const invoker = { invoke: vi.fn(async () => ({})) };
    const tool = createBrowserTargetTool(invoker, async () => 'allow');
    await expect(invoke(tool, { target: 'chrome' })).rejects.toThrow(/builtin|external/);
    expect(invoker.invoke).not.toHaveBeenCalled();
  });
});
