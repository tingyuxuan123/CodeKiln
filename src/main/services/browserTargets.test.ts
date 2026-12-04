import { parseBrowserTarget } from '@shared/browser/target';
import { describe, expect, it } from 'vitest';
import { BrowserTargetRegistry, externalBrowserUnavailableReason } from './browserTargets';

describe('externalBrowserUnavailableReason', () => {
  it('lets the switch through only when a paired browser is there', () => {
    expect(externalBrowserUnavailableReason({ bridgeRunning: true, connected: true })).toBeNull();
  });

  it('refuses when the bridge never started, saying so', () => {
    expect(externalBrowserUnavailableReason({ bridgeRunning: false, connected: false })).toMatch(
      /Restart CodeKiln/
    );
  });

  it('refuses when no browser is paired, instead of falling back to the built-in one', () => {
    expect(externalBrowserUnavailableReason({ bridgeRunning: true, connected: false })).toMatch(
      /pairing token/
    );
  });
});

describe('parseBrowserTarget', () => {
  it('accepts the two targets this app has', () => {
    expect(parseBrowserTarget('builtin')).toBe('builtin');
    expect(parseBrowserTarget('external')).toBe('external');
  });

  it('refuses anything else rather than guessing', () => {
    for (const bad of ['', 'External', 'chrome', null, undefined, 1, {}, []])
      expect(parseBrowserTarget(bad)).toBeNull();
  });
});

describe('BrowserTargetRegistry', () => {
  it('defaults every session to the built-in browser', () => {
    const registry = new BrowserTargetRegistry();
    expect(registry.get('s1')).toBe('builtin');
    expect(registry.get('s2')).toBe('builtin');
  });

  it('keeps the choice per session, not globally', () => {
    const registry = new BrowserTargetRegistry();
    registry.set('s1', 'external');
    expect(registry.get('s1')).toBe('external');
    expect(registry.get('s2')).toBe('builtin');
  });

  it('forgets a session when it ends, so a new one starts built-in', () => {
    const registry = new BrowserTargetRegistry();
    registry.set('s1', 'external');
    registry.clear('s1');
    expect(registry.get('s1')).toBe('builtin');
  });

  it('reports which sessions are on the user browser', () => {
    const registry = new BrowserTargetRegistry();
    registry.set('s1', 'external');
    registry.set('s2', 'external');
    registry.set('s3', 'builtin');
    expect(registry.externalSessions()).toEqual(['s1', 's2']);
  });
});
