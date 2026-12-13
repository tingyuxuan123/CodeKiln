import { describe, expect, it } from 'vitest';
import { easeOutLayout } from '@/lib/motion';
import { shouldSkipSidePanelWidthAnim, sidePanelWidthTransition } from './sidePanelWidthAnim';

describe('shouldSkipSidePanelWidthAnim', () => {
  it('首次挂载不跳过', () => {
    expect(shouldSkipSidePanelWidthAnim({ resizing: false, conversationId: 'a' })).toBe(false);
  });

  it('拖拽改宽时跳过动画', () => {
    expect(shouldSkipSidePanelWidthAnim({ resizing: true, conversationId: 'a' })).toBe(true);
  });

  it('同一会话开关/全屏不跳过', () => {
    expect(
      shouldSkipSidePanelWidthAnim({
        resizing: false,
        conversationId: 'a',
        previousConversationId: 'a',
      })
    ).toBe(false);
  });

  it('换会话跳过：宽度立切，聊天区不被 spring 拖着重测', () => {
    expect(
      shouldSkipSidePanelWidthAnim({
        resizing: false,
        conversationId: 'b',
        previousConversationId: 'a',
      })
    ).toBe(true);
  });
});

describe('sidePanelWidthTransition', () => {
  it('跳过动画时立切', () => {
    expect(sidePanelWidthTransition({ skip: true, snap: true })).toEqual({
      duration: 0,
    });
  });

  it('按钮收展用 260ms 无过冲补间', () => {
    expect(sidePanelWidthTransition({ skip: false })).toEqual({
      type: 'tween',
      duration: 0.26,
      ease: [0.32, 0.72, 0, 1],
    });
  });

  it('全屏铺开/退出用 tween', () => {
    expect(sidePanelWidthTransition({ skip: false, cover: true })).toBe(easeOutLayout);
  });

  it('越过阈值收展用 220ms 而非普通调宽的立切', () => {
    expect(sidePanelWidthTransition({ skip: false, snap: true })).toEqual({
      type: 'tween',
      duration: 0.22,
      ease: [0.32, 0.72, 0, 1],
    });
  });
});
