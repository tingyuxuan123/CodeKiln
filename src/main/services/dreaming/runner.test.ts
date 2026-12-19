import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProjectAuthority } from '@shared/types/agent';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryService } from '../memory/store';
import { DreamRunner } from './runner';

const tempDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'enso-dream-run-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('DreamRunner', () => {
  it('enforces a global single-run slot and queues the second manual trigger', async () => {
    const userData = makeTmp();
    const projA = makeTmp();
    const projB = makeTmp();
    const projects: ProjectAuthority[] = [
      {
        projectId: 'p-a',
        canonicalPath: projA,
        state: 'active',
        kind: 'local',
        version: 1,
      },
      {
        projectId: 'p-b',
        canonicalPath: projB,
        state: 'active',
        kind: 'local',
        version: 1,
      },
    ];
    const registry = {
      project: (id: string) => projects.find((p) => p.projectId === id),
      projection: () => ({ version: 1, projects, conversations: [] }),
      conversation: () => undefined,
    };
    const memory = new MemoryService(userData);
    const resolvers: Array<() => void> = [];
    const started: string[] = [];

    const runner = new DreamRunner({
      userData,
      memory,
      registry,
      executeSession: (req) => {
        started.push(req.projectId);
        req.bindSession(`dream-${req.projectId}`);
        expect(runner.getTargetForSession(`dream-${req.projectId}`)?.runId).toBe(req.runId);
        return new Promise((resolve) => {
          resolvers.push(() => resolve({ sessionId: `dream-${req.projectId}` }));
        });
      },
    });

    const first = await runner.runNow('p-a');
    expect(first.state).toBe('started');
    expect(started).toEqual(['p-a']);

    const second = await runner.runNow('p-b');
    expect(second.state).toBe('queued');
    expect(started).toEqual(['p-a']);

    // Finish first run -> queued second run starts automatically.
    resolvers.shift()!();
    for (let i = 0; i < 60 && started.length < 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(started).toEqual(['p-a', 'p-b']);

    resolvers.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 40));
    runner.stop();
  });

  it('manual runNow bypasses auto cooldown and failed fingerprint', async () => {
    const userData = makeTmp();
    const proj = makeTmp();
    const record: ProjectAuthority = {
      projectId: 'p-1',
      canonicalPath: proj,
      state: 'active',
      kind: 'local',
      version: 1,
    };
    const registry = {
      project: (id: string) => (id === 'p-1' ? record : undefined),
      projection: () => ({ version: 1, projects: [record], conversations: [] }),
      conversation: () => undefined,
    };
    const memory = new MemoryService(userData);
    let runs = 0;
    const runner = new DreamRunner({
      userData,
      memory,
      registry,
      executeSession: async (req) => {
        runs += 1;
        return { sessionId: `dream-${req.projectId}`, error: 'no publish' };
      },
    });

    await runner.configure('p-1', { strategy: 'notes' });
    await runner.runNow('p-1');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await runner.runNow('p-1');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runs).toBe(2);
    runner.stop();
  });
});
