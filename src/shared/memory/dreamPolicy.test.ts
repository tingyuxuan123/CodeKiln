import { describe, expect, it } from 'vitest';
import {
  computeDreamFingerprint,
  DREAM_COOLDOWN_MS,
  DREAM_SCAN_INTERVAL_MS,
  DREAM_TOC_CHAR_BUDGET,
  decideDreamTrigger,
  isValidBranchBinding,
  parseDreamConfig,
  parseDreamState,
  parseRunManifest,
} from './dreamPolicy';

describe('dreamPolicy constants', () => {
  it('defines ruagent-compatible intervals and TOC budget', () => {
    expect(DREAM_COOLDOWN_MS).toBe(4 * 60 * 60 * 1000);
    expect(DREAM_SCAN_INTERVAL_MS).toBe(30 * 60 * 1000);
    expect(DREAM_TOC_CHAR_BUDGET).toBe(4000);
  });
});

describe('isValidBranchBinding', () => {
  it('accepts normal local branch refs', () => {
    expect(isValidBranchBinding('refs/heads/main')).toBe(true);
    expect(isValidBranchBinding('refs/heads/feat/memory-wiki')).toBe(true);
    expect(isValidBranchBinding('refs/heads/release-1.0')).toBe(true);
  });

  it('rejects non-local, internal, empty, or unsafe refs', () => {
    for (const ref of [
      '',
      'main',
      'HEAD',
      'refs/heads/',
      'refs/remotes/origin/main',
      'refs/tags/v1.0',
      'refs/heads/enso/session-1',
      'refs/heads/enso',
      'refs/heads/ruagent/session-1',
      'refs/heads/ruagent',
      'refs/heads/a..b',
      'refs/heads/foo bar',
      'refs/heads/foo\nbar',
      'refs/heads/foo\0bar',
      'refs/heads/foo\\bar',
    ]) {
      expect(isValidBranchBinding(ref), `expected reject for ${JSON.stringify(ref)}`).toBe(false);
    }
  });
});

describe('decideDreamTrigger', () => {
  const base = {
    strategy: 'notes_and_branch' as const,
    notesMaterial: false,
    branchPresent: true,
    branchChanged: false,
    inCooldown: false,
    fingerprint: 'fp-1',
  };

  it('never triggers when strategy is off', () => {
    expect(
      decideDreamTrigger({ ...base, strategy: 'off', notesMaterial: true, branchChanged: true })
    ).toBe(false);
  });

  it('never triggers during cooldown or with matching failed fingerprint', () => {
    expect(decideDreamTrigger({ ...base, notesMaterial: true, inCooldown: true })).toBe(false);
    expect(decideDreamTrigger({ ...base, notesMaterial: true, failedFingerprint: 'fp-1' })).toBe(
      false
    );
    expect(decideDreamTrigger({ ...base, notesMaterial: true, failedFingerprint: 'fp-0' })).toBe(
      true
    );
  });

  it('triggers on notes in notes mode and ignores branch changes', () => {
    expect(decideDreamTrigger({ ...base, strategy: 'notes', branchChanged: true })).toBe(false);
    expect(decideDreamTrigger({ ...base, strategy: 'notes', notesMaterial: true })).toBe(true);
  });

  it('triggers on notes or present branch change in notes_and_branch mode', () => {
    expect(decideDreamTrigger({ ...base, branchChanged: true, branchPresent: true })).toBe(true);
    expect(decideDreamTrigger({ ...base, branchChanged: true, branchPresent: false })).toBe(false);
    expect(decideDreamTrigger({ ...base, notesMaterial: true, branchPresent: false })).toBe(true);
    expect(decideDreamTrigger({ ...base })).toBe(false);
  });
});

describe('computeDreamFingerprint', () => {
  it('is deterministic across key order and changes on firstBuild, notes, or head', async () => {
    const a = await computeDreamFingerprint({ n0002: 'b', n0001: 'a' }, false, {
      ref: 'refs/heads/main',
      oid: 'abc123',
    });
    const b = await computeDreamFingerprint({ n0001: 'a', n0002: 'b' }, false, {
      ref: 'refs/heads/main',
      oid: 'abc123',
    });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);

    const first = await computeDreamFingerprint({ n0001: 'a', n0002: 'b' }, true, {
      ref: 'refs/heads/main',
      oid: 'abc123',
    });
    const diffHead = await computeDreamFingerprint({ n0001: 'a', n0002: 'b' }, false, {
      ref: 'refs/heads/main',
      oid: 'def456',
    });
    const diffNote = await computeDreamFingerprint({ n0001: 'x', n0002: 'b' }, false, {
      ref: 'refs/heads/main',
      oid: 'abc123',
    });
    expect(new Set([a, first, diffHead, diffNote]).size).toBe(4);
  });
});

describe('strict parsers', () => {
  it('parses valid DreamConfig and rejects unknown keys or invalid branch', () => {
    expect(parseDreamConfig({ strategy: 'off' })).toEqual({ strategy: 'off' });
    expect(parseDreamConfig({ strategy: 'notes_and_branch', branch: 'refs/heads/main' })).toEqual({
      strategy: 'notes_and_branch',
      branch: 'refs/heads/main',
    });
    expect(() => parseDreamConfig({ strategy: 'auto' })).toThrow();
    expect(() => parseDreamConfig({ strategy: 'notes', extra: true })).toThrow();
    expect(() => parseDreamConfig({ strategy: 'notes_and_branch', branch: 'HEAD' })).toThrow();
  });

  it('parses valid DreamState and rejects malformed shapes', () => {
    const state = parseDreamState({
      session_id: 'dream-1',
      last_run_id: 'run-1',
      running: { run_id: 'run-1', manual: true },
      pending: { manual: false, auto: true },
      last_fingerprint: 'a'.repeat(64),
      failed_fingerprint: 'b'.repeat(64),
      last_result: { kind: 'published', version: 2 },
      last_auto_finished: '2026-12-19T00:00:00.000Z',
    });
    expect(state.last_result).toEqual({ kind: 'published', version: 2 });
    expect(parseDreamState({})).toEqual({ pending: { manual: false, auto: false } });
    expect(() => parseDreamState({ unknown: 1 })).toThrow();
    expect(() => parseDreamState({ last_result: { kind: 'published', version: 0 } })).toThrow();
    expect(() => parseDreamState({ running: { run_id: '', manual: false } })).toThrow();
  });

  it('parses valid RunManifest and rejects unknown keys or bad hashes', () => {
    const manifest = parseRunManifest({
      run_id: 'run-abc',
      base: 1,
      revision: 0,
      head: { ref: 'refs/heads/main', oid: 'a'.repeat(40) },
      consume: { n0001: 'b'.repeat(64) },
      deps: { n0002: 'c'.repeat(64) },
    });
    expect(manifest.revision).toBe(0);
    expect(() =>
      parseRunManifest({ run_id: 'run-abc', revision: -1, consume: {}, deps: {} })
    ).toThrow();
    expect(() =>
      parseRunManifest({
        run_id: 'run-abc',
        revision: 0,
        consume: { bad: 'b'.repeat(64) },
        deps: {},
      })
    ).toThrow();
    expect(() =>
      parseRunManifest({ run_id: 'run-abc', revision: 0, consume: {}, deps: {}, extra: 1 })
    ).toThrow();
  });
});
