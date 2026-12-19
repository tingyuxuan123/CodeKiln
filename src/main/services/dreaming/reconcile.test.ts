import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDreamState, reconcileProjectDream, updateDreamState } from './reconcile';
import { dreamStateDir } from './workspace';

const tempDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'enso-dream-rec-'));
  tempDirs.push(dir);
  return dir;
}
const key = 'b'.repeat(64);

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('reconcileProjectDream', () => {
  it('marks committed in-flight run as published and restores cooldown for auto runs', async () => {
    const userData = makeTmp();
    const dir = dreamStateDir(userData, key);
    await updateDreamState(dir, (s) => {
      s.running = { run_id: 'run-1', manual: false };
    });
    const fixedNow = new Date('2026-12-19T12:00:00.000Z');
    const result = await reconcileProjectDream(
      {
        userData,
        liveRuns: new Map(),
        wikiRunCommitted: async () => ({
          version: 3,
          content_version: 'c'.repeat(64),
          origin: 'dream',
          run_id: 'run-1',
          manifest_revision: 0,
          summary: 'ok',
          published_at: fixedNow.toISOString(),
        }),
        now: () => fixedNow,
      },
      key
    );
    expect(result).toEqual({ changed: true, blocked: false });
    const state = await loadDreamState(dir);
    expect(state.running).toBeUndefined();
    expect(state.last_result).toEqual({ kind: 'published', version: 3 });
    expect(state.last_auto_finished).toBe(fixedNow.toISOString());
    expect(state.pending).toEqual({ manual: false, auto: false });
  });

  it('re-arms exact trigger bit when an interrupted run did not commit', async () => {
    const userData = makeTmp();
    const dir = dreamStateDir(userData, key);
    await updateDreamState(dir, (s) => {
      s.running = { run_id: 'run-manual', manual: true };
    });
    const result = await reconcileProjectDream(
      {
        userData,
        liveRuns: new Map(),
        wikiRunCommitted: async () => undefined,
      },
      key
    );
    expect(result).toEqual({ changed: true, blocked: false });
    const state = await loadDreamState(dir);
    expect(state.running).toBeUndefined();
    expect(state.pending).toEqual({ manual: true, auto: false });
    expect(state.last_result?.kind).toBe('no_publish');
  });

  it('fails closed when wiki chain is corrupt and leaves running untouched', async () => {
    const userData = makeTmp();
    const dir = dreamStateDir(userData, key);
    await updateDreamState(dir, (s) => {
      s.running = { run_id: 'run-corrupt', manual: false };
    });
    const result = await reconcileProjectDream(
      {
        userData,
        liveRuns: new Map(),
        wikiRunCommitted: async () => {
          throw new Error('corrupt chain');
        },
      },
      key
    );
    expect(result.blocked).toBe(true);
    expect(result.changed).toBe(false);
    expect((await loadDreamState(dir)).running?.run_id).toBe('run-corrupt');
  });

  it('never reconciles a live run owned by this process', async () => {
    const userData = makeTmp();
    const dir = dreamStateDir(userData, key);
    await updateDreamState(dir, (s) => {
      s.running = { run_id: 'run-live', manual: true };
    });
    const result = await reconcileProjectDream(
      {
        userData,
        liveRuns: new Map([[key, 'run-live']]),
        wikiRunCommitted: async () => {
          throw new Error('must not be called');
        },
      },
      key
    );
    expect(result).toEqual({ changed: false, blocked: false });
    expect((await loadDreamState(dir)).running?.run_id).toBe('run-live');
  });
});
