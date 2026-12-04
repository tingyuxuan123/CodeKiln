import { describe, expect, it } from 'vitest';
import { browserTargetOf, withBrowserTarget } from './targetReceipt';

describe('browser target receipts', () => {
  it('marks an object result without touching the fields it already had', () => {
    expect(withBrowserTarget({ tabId: 'tab-1', completed: 2 }, 'external')).toEqual({
      tabId: 'tab-1',
      completed: 2,
      browserTarget: 'external',
    });
  });

  it('leaves a non-object result exactly as it was', () => {
    expect(withBrowserTarget('plain text', 'builtin')).toBe('plain text');
    expect(withBrowserTarget(['a'], 'builtin')).toEqual(['a']);
    expect(withBrowserTarget(null, 'builtin')).toBeNull();
    expect(withBrowserTarget(undefined, 'builtin')).toBeUndefined();
  });

  it('only trusts a receipt value the app itself could have written', () => {
    expect(browserTargetOf({ browserTarget: 'external' })).toBe('external');
    expect(browserTargetOf({ browserTarget: 'builtin' })).toBe('builtin');
    expect(browserTargetOf({ browserTarget: 'chrome' })).toBeUndefined();
    expect(browserTargetOf({ iframe: 'external' })).toBeUndefined();
    expect(browserTargetOf('external')).toBeUndefined();
    expect(browserTargetOf(['external'])).toBeUndefined();
    expect(browserTargetOf(null)).toBeUndefined();
  });
});
