import { describe, expect, it } from 'vitest';
import { updateSidePanelMountPool } from './sidePanelMountPool';

describe('侧栏按需挂载池', () => {
  it('关闭时浏览会话不入池；显式待展示才可挂载，空选择不清空池', () => {
    const ids = ['a'];
    expect(updateSidePanelMountPool(ids, { activeId: 'b', open: false })).toBe(ids);
    expect(updateSidePanelMountPool(ids, { activeId: null, open: true })).toBe(ids);
    expect(updateSidePanelMountPool(ids, { activeId: 'b', open: false, pending: true })).toEqual([
      'a',
      'b',
    ]);
  });

  it('最近使用置尾，超过默认五个只回收最久未用的 Dock', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const revisited = updateSidePanelMountPool(ids, { activeId: 'a', open: true });
    expect(revisited).toEqual(['b', 'c', 'd', 'e', 'a']);
    expect(updateSidePanelMountPool(revisited, { activeId: 'a', open: true })).toBe(revisited);
    expect(updateSidePanelMountPool(revisited, { activeId: 'f', open: true })).toEqual([
      'c',
      'd',
      'e',
      'a',
      'f',
    ]);
    expect(ids).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('当前会话和脏草稿均保留，全部受保护可临时超限，解除后立即收缩', () => {
    const pinnedIds = new Set(['a', 'c']);
    const ids = updateSidePanelMountPool(['a', 'b', 'c'], {
      activeId: 'd',
      open: true,
      limit: 2,
      pinnedIds,
    });
    expect(ids).toEqual(['a', 'c', 'd']);
    pinnedIds.delete('c');
    expect(
      updateSidePanelMountPool(ids, { activeId: 'd', open: false, limit: 2, pinnedIds })
    ).toEqual(['a', 'd']);
    expect(updateSidePanelMountPool(['d', 'a'], { activeId: 'd', open: false, limit: 1 })).toEqual([
      'd',
    ]);
  });
});
