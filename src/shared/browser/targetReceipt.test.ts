import { describe, expect, it } from 'vitest';
import { browserTargetOf, withBuiltinBrowserTarget } from './targetReceipt';

describe('browser target receipts', () => {
  it('marks an object result without touching the fields it already had', () => {
    expect(withBuiltinBrowserTarget({ tabId: 'tab-1', completed: 2 })).toEqual({
      tabId: 'tab-1',
      completed: 2,
      browserTarget: 'builtin',
    });
  });

  it('leaves a non-object result exactly as it was', () => {
    expect(withBuiltinBrowserTarget('plain text')).toBe('plain text');
    expect(withBuiltinBrowserTarget(['a'])).toEqual(['a']);
    expect(withBuiltinBrowserTarget(null)).toBeNull();
    expect(withBuiltinBrowserTarget(undefined)).toBeUndefined();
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
