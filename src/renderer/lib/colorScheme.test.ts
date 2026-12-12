import { describe, expect, it } from 'vitest';
import { resolveColorScheme } from './colorScheme';

describe('resolveColorScheme', () => {
  it('light / dark 跟随应用偏好，不看系统', () => {
    expect(resolveColorScheme('light', true)).toBe('light');
    expect(resolveColorScheme('dark', false)).toBe('dark');
  });

  it('system 跟随 prefers-color-scheme', () => {
    expect(resolveColorScheme('system', true)).toBe('dark');
    expect(resolveColorScheme('system', false)).toBe('light');
  });
});
