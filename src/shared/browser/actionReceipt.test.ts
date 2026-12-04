import { describe, expect, it } from 'vitest';
import { parseBrowserActInterruption } from './actionReceipt';

const stopped = {
  kind: 'browser_act_interrupted',
  completed: 1,
  step: { ordinal: 2, delivery: 'possibly-dispatched' },
  error: 'Browser action aborted',
};

describe('browser_act interruption receipts', () => {
  it('keeps which browser ran the batch so the timeline never has to guess', () => {
    expect(parseBrowserActInterruption({ ...stopped, browserTarget: 'external' }, 3)).toMatchObject(
      { completed: 1, browserTarget: 'external' }
    );
    expect(parseBrowserActInterruption({ ...stopped, browserTarget: 'builtin' }, 3)).toMatchObject({
      browserTarget: 'builtin',
    });
  });

  it('drops a browser target it does not recognize instead of passing it on', () => {
    expect(
      parseBrowserActInterruption({ ...stopped, browserTarget: 'chrome' }, 3)?.browserTarget
    ).toBeUndefined();
  });

  it('still parses an older receipt that has no browser target', () => {
    const receipt = parseBrowserActInterruption(stopped, 3);
    expect(receipt?.completed).toBe(1);
    expect(receipt && 'browserTarget' in receipt).toBe(false);
  });
});
