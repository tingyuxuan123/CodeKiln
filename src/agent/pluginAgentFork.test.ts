import { describe, expect, it } from 'vitest';
import { forkRunnable } from './pluginAgentFork';

const child = (active: string[]) =>
  ({
    agent: { state: { tools: active.map((name) => ({ name })) } },
  }) as unknown as Parameters<typeof forkRunnable>[0];

describe('readonly plugin fork allowlist', () => {
  it('only allows implemented read tools, never declarations alone', () => {
    expect([...forkRunnable(child(['read', 'grep', 'write']))]).toEqual(['read', 'grep']);
  });
  it('never allows codemode or other non-read tools even when declared', () => {
    const tools = ['read', 'grep', 'find', 'ls', 'codemode', 'explore_mark'];
    expect([...forkRunnable(child(tools))]).toEqual(['read', 'grep', 'find', 'ls']);
    expect(forkRunnable(child(['read', 'codemode'])).has('codemode')).toBe(false);
  });
});
