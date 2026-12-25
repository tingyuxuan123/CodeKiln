import { describe, expect, it } from 'vitest';
import * as receipts from './subagentReceipt';
import * as dock from './taskDock';

describe('delegationConclusion', () => {
  it('prefers a structured result over the reply', () => {
    expect(receipts.delegationConclusion).toBeTypeOf('function');
    expect(receipts.delegationConclusion({ summary: '索引已重建。', text: '旧回复。' })).toBe(
      '索引已重建。'
    );
  });

  it('skips boilerplate, headings and fenced code, not the actual finding', () => {
    expect(receipts.delegationConclusion).toBeTypeOf('function');
    expect(
      receipts.delegationConclusion({
        text: '## 结果\n好的，我已完成检查。\n```ts\nthrow new Error()\n```\n- **根因**是 `cache.ts` 的键冲突。下一步修复。',
      })
    ).toBe('根因是 cache.ts 的键冲突。');
    expect(
      receipts.delegationConclusion({
        text: 'Sure, I have completed the review.\n- [Build](https://example.test) failed on v1.2. Details follow.',
      })
    ).toBe('Build failed on v1.2.');
    expect(receipts.delegationConclusion({ text: '好的，我已完成：修复了两个错误。' })).toBe(
      '修复了两个错误。'
    );
  });

  it('ignores empty values, caps long lines without splitting Unicode', () => {
    expect(receipts.delegationConclusion).toBeTypeOf('function');
    expect(receipts.delegationConclusion({})).toBe('');
    expect(receipts.delegationConclusion({ summary: ' ', text: '```js\n1 + 1\n```' })).toBe('');
    const result = receipts.delegationConclusion({ text: '🪵'.repeat(100_000) });
    expect([...result]).toHaveLength(120);
    expect(result.endsWith('🪵…')).toBe(true);
  });
});

describe('delegationState', () => {
  const live = { live: true, turnRunning: true, hasFollowingText: false };
  it('keeps branch order and never treats stopped, idle or failed as success', () => {
    expect(dock.delegationState).toBeTypeOf('function');
    expect(
      dock.delegationState(
        ['running', 'completed', 'waiting', 'attention', 'failed', 'stopped', 'idle'],
        live
      )
    ).toEqual({
      segments: ['active', 'done', 'attention', 'attention', 'error', 'pending', 'pending'],
      phase: 'branches',
      animate: true,
    });
    expect(dock.delegationState(['completed', 'failed'], live).phase).toBe('branches');
    expect(dock.delegationState([], live).phase).toBe('branches');
  });

  it('only bridges a live, successful batch until prose or turn end', () => {
    expect(dock.delegationState).toBeTypeOf('function');
    const done = ['completed', 'completed'] as const;
    expect(dock.delegationState(done, live)).toMatchObject({
      phase: 'synthesizing',
      animate: true,
    });
    for (const change of [{ hasFollowingText: true }, { turnRunning: false }, { live: false }]) {
      expect(dock.delegationState(done, { ...live, ...change })).toMatchObject({
        phase: 'settled',
        animate: false,
      });
    }
    expect(dock.delegationState(['running'], { ...live, live: false }).animate).toBe(false);
    expect(dock.delegationState(['running'], { ...live, turnRunning: false }).animate).toBe(false);
  });
});
