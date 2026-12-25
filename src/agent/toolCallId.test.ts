import { nestedToolCallParent } from '@shared/toolCallId';
import { describe, expect, it } from 'vitest';

describe('nestedToolCallParent', () => {
  it('只认 pi 的 <parent>/<n>', () => {
    expect(nestedToolCallParent('call_1/3')).toBe('call_1');
    expect(nestedToolCallParent('a/1/2')).toBe('a/1');
    expect(nestedToolCallParent('toolu_01')).toBeUndefined();
    expect(nestedToolCallParent('functions.read:0')).toBeUndefined();
    expect(nestedToolCallParent('/1')).toBeUndefined();
  });
});
