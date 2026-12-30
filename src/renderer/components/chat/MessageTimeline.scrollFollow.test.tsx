// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageTimeline, type MessageTimelineHandle } from './MessageTimeline';

// Exercise the real component's follow lock, observers and animation loop. Only Virtuoso's
// geometry is emulated: happy-dom does not lay out content or clamp native scroll positions.
const harness = vi.hoisted(() => ({
  height: 1000,
  viewport: 400,
  top: 600,
  scroller: null as HTMLElement | null,
  atBottomStateChange: null as ((value: boolean) => void) | null,
  resizeCallbacks: new Set<() => void>(),
  frames: new Map<number, FrameRequestCallback>(),
  nextFrame: 1,
  time: 0,
}));

vi.mock('@/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'en' as const }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: object) => unknown) =>
    select({
      autoCollapseTurns: false,
      collapseCompletedActivity: false,
      compactReadOnlyTools: false,
    }),
}));
vi.mock('./NavRail', () => ({ NavRail: () => null }));
vi.mock('./WelcomeSuggestions', () => ({ WelcomeSuggestions: () => null }));
vi.mock('./TimelineRow', () => ({
  isNestedRow: () => false,
  ReplyHeader: () => null,
  RetryTurnButton: () => null,
  TimelineRow: () => null,
}));
vi.mock('react-virtuoso', async () => {
  const { createElement, useCallback } = await import('react');
  return {
    Virtuoso: ({
      scrollerRef,
      atBottomStateChange,
      className,
    }: {
      scrollerRef: (node: HTMLElement | null) => void;
      atBottomStateChange: (value: boolean) => void;
      className?: string;
    }) => {
      harness.atBottomStateChange = atBottomStateChange;
      const bind = useCallback(
        (node: HTMLDivElement | null) => {
          harness.scroller = node;
          if (node) {
            Object.defineProperties(node, {
              scrollHeight: { configurable: true, get: () => harness.height },
              clientHeight: { configurable: true, get: () => harness.viewport },
              scrollTop: {
                configurable: true,
                get: () => harness.top,
                set: (value: number) => {
                  harness.top = Math.max(0, Math.min(value, harness.height - harness.viewport));
                },
              },
            });
          }
          scrollerRef(node);
        },
        [scrollerRef]
      );
      return createElement(
        'div',
        { ref: bind, className },
        createElement('div', { 'data-testid': 'virtuoso-item-list' })
      );
    },
  };
});

let container: HTMLDivElement;
let root: Root;
let handle = createRef<MessageTimelineHandle>();

function timeline(text = 'initial') {
  return createElement(MessageTimeline, {
    ref: handle,
    items: [{ kind: 'user', key: 'u-1', text, images: [] }],
    busy: true,
    running: true,
    emptyTitle: 'CodeKiln',
  });
}

function bottomButton() {
  return [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Scroll to bottom'
  );
}

function scrollTo(top: number) {
  harness.top = top;
  harness.scroller?.dispatchEvent(new Event('scroll'));
}

async function growOutput() {
  await act(async () => {
    harness.height += 250;
    for (const callback of harness.resizeCallbacks) callback();
    harness.atBottomStateChange?.(false);
    root.render(timeline('new streaming output'));
  });
}

async function flushFrames() {
  await act(async () => {
    for (let frame = 0; harness.frames.size && frame < 100; frame += 1) {
      const callbacks = [...harness.frames.values()];
      harness.frames.clear();
      harness.time += 16;
      for (const callback of callbacks) callback(harness.time);
    }
  });
  expect(harness.frames.size).toBe(0);
}

beforeEach(async () => {
  Object.assign(harness, { height: 1000, viewport: 400, top: 600, nextFrame: 1, time: 0 });
  harness.resizeCallbacks.clear();
  harness.frames.clear();
  handle = createRef<MessageTimelineHandle>();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = harness.nextFrame++;
    harness.frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => harness.frames.delete(id));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {
        harness.resizeCallbacks.add(callback);
      }
      observe() {}
      disconnect() {
        harness.resizeCallbacks.delete(this.callback);
      }
    }
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(timeline()));
  expect(handle.current?.isAtBottom()).toBe(true);
  expect(bottomButton()).toBeUndefined();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('MessageTimeline scroll following', () => {
  it.each([0.8, 1.5, 2])(
    '物理贴底后剩余 %s px 时，重复测高和流式更新不重写滚动位置',
    async (gap) => {
      const physicalBottom = () => harness.height - harness.viewport - gap;
      harness.top = physicalBottom();
      const writeTop = vi.fn((value: number) => {
        harness.top = Math.max(0, Math.min(value, physicalBottom()));
      });
      Object.defineProperty(harness.scroller!, 'scrollTop', {
        configurable: true,
        get: () => harness.top,
        set: writeTop,
      });
      await act(async () => {
        for (let i = 0; i < 5; i++) {
          for (const callback of harness.resizeCallbacks) callback();
        }
        root.render(timeline('updated without changing height'));
        handle.current?.scrollToBottom();
      });
      expect(writeTop).not.toHaveBeenCalled();
      expect(harness.frames.size).toBe(0);
      expect(handle.current?.isAtBottom()).toBe(true);

      // 真正长高仍需同步跟随一次，不能靠关闭贴底来消除重复写入。
      await growOutput();
      expect(writeTop).toHaveBeenCalledOnce();
      expect(harness.top).toBe(physicalBottom());
      expect(handle.current?.isAtBottom()).toBe(true);
    }
  );

  it('平滑滚动到小数像素上限后停止请求帧，随后仍可上滑浏览', async () => {
    harness.top = 450;
    const physicalBottom = harness.height - harness.viewport - 1.5;
    Object.defineProperty(harness.scroller!, 'scrollTop', {
      configurable: true,
      get: () => harness.top,
      set: (value: number) => {
        harness.top = Math.max(0, Math.min(value, physicalBottom));
      },
    });
    await act(async () => handle.current?.scrollToBottom());
    expect(harness.frames.size).toBe(1);
    await flushFrames();
    expect(harness.top).toBe(physicalBottom);
    expect(handle.current?.isAtBottom()).toBe(true);

    await act(async () => {
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      scrollTo(450);
    });
    expect(handle.current?.isAtBottom()).toBe(false);
    expect(bottomButton()).toBeDefined();
  });

  it('keeps following when a layout shrink clamps scrollTop upward without user input', async () => {
    await act(async () => {
      // A folded tool/thinking block makes the browser clamp the old bottom from 600 to 300.
      // Virtuoso was and still is physically at bottom, so it need not emit another true.
      harness.height = 700;
      scrollTo(300);
    });
    expect(handle.current?.isAtBottom()).toBe(true);
    expect(bottomButton()).toBeUndefined();

    await growOutput();
    await flushFrames();
    expect(harness.top).toBe(550);
    expect(handle.current?.isAtBottom()).toBe(true);
    expect(bottomButton()).toBeUndefined();
  });

  it('keeps following after a virtualizer position correction away from bottom', async () => {
    await act(async () => scrollTo(500));
    await growOutput();
    await flushFrames();
    expect(harness.top).toBe(850);
    expect(bottomButton()).toBeUndefined();
  });

  it('pins synchronously on streaming growth and disables browser scroll-anchoring on Virtuoso', async () => {
    expect(harness.scroller?.classList.contains('scroll-stable')).toBe(true);
    expect(harness.scroller?.classList.contains('overflow-x-hidden')).toBe(true);
    expect(harness.scroller?.className).toContain('[overflow-anchor:none]');
    await growOutput();
    // Must pin before next paint (without waiting for rAF frames) to prevent downward-then-upward sawtooth jitter.
    expect(harness.top).toBe(850);
    expect(harness.frames.size).toBe(0);
    expect(handle.current?.isAtBottom()).toBe(true);
    expect(bottomButton()).toBeUndefined();
  });

  it('follows ordinary growth and ignores transient not-at-bottom measurements', async () => {
    await growOutput();
    expect(handle.current?.isAtBottom()).toBe(true);
    await flushFrames();
    expect(harness.top).toBe(850);
    expect(bottomButton()).toBeUndefined();
  });

  it.each([0.5, 1, 2])('每次只向上滚 %s px 时，流式输出不把正文拉回底部', async (step) => {
    await act(async () => {
      for (let i = 0; i < 5; i++) {
        harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: -step }));
        scrollTo(harness.top - step);
      }
    });
    await growOutput();
    await flushFrames();
    expect(harness.top).toBe(600 - 5 * step);
    expect(bottomButton()).toBeDefined();
  });

  it('刚贴底就慢速上滚时，首个滚动不会被之前的贴底写入吞掉', async () => {
    await growOutput();
    await act(async () => {
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
      scrollTo(849);
    });
    expect(handle.current?.isAtBottom()).toBe(false);
    expect(bottomButton()).toBeDefined();
  });

  it('回到底部后马上上滚，迟到的贴底通知不能恢复跟随', async () => {
    await act(async () => {
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      scrollTo(500);
      harness.atBottomStateChange?.(false);
      scrollTo(600);
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: -8 }));
      scrollTo(592);
      harness.atBottomStateChange?.(true);
    });
    await growOutput();
    expect(harness.top).toBe(592);
    expect(bottomButton()).toBeDefined();
  });

  it('上滚后惯性减速到亚像素或位置未变时，仍保持阅读位置', async () => {
    await act(async () => {
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: -10 }));
      scrollTo(590);
      scrollTo(589.5);
      scrollTo(589.5);
    });
    await growOutput();
    expect(harness.top).toBe(589.5);
  });

  it('上滚后向下滚回底部附近，继续跟随新内容', async () => {
    await act(async () => {
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      scrollTo(500);
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: 90 }));
      scrollTo(590);
    });
    await growOutput();
    expect(harness.top).toBe(850);
    expect(bottomButton()).toBeUndefined();
  });

  it.each([
    { top: 500, height: 800 },
    { top: 599, height: 400 },
  ])('上滚到 $top 后折叠内容，浏览器将位置限制到新底部时恢复跟随', async ({ top, height }) => {
    await act(async () => {
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: top - 600 }));
      scrollTo(top);
      if (top === 500) harness.atBottomStateChange?.(false);
    });
    await act(async () => {
      harness.height = height;
      scrollTo(height - harness.viewport);
      // 慢滚仍在 Virtuoso 的近底范围内，折叠时不会再通知一次 true。
      if (top === 500) harness.atBottomStateChange?.(true);
    });
    expect(bottomButton()).toBeUndefined();
    await growOutput();
    expect(harness.top).toBe(height - harness.viewport + 250);
  });

  it.each([
    ['upward wheel', () => new WheelEvent('wheel', { deltaY: -100 })],
    ['touch', () => new Event('touchstart')],
    ['scrollbar drag', () => new PointerEvent('pointerdown', { clientX: 995 })],
    ['ArrowUp', () => new KeyboardEvent('keydown', { key: 'ArrowUp' })],
    ['PageUp', () => new KeyboardEvent('keydown', { key: 'PageUp' })],
    ['Home', () => new KeyboardEvent('keydown', { key: 'Home' })],
    ['Shift+Space', () => new KeyboardEvent('keydown', { key: ' ', shiftKey: true })],
  ])('yields to %s and resumes when the bottom button is clicked', async (_name, input) => {
    vi.spyOn(harness.scroller!, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 1000, 400)
    );
    await act(async () => {
      harness.scroller?.dispatchEvent(input());
      scrollTo(500);
    });
    await growOutput();
    await flushFrames();
    expect(harness.top).toBe(500);
    expect(handle.current?.isAtBottom()).toBe(false);
    expect(bottomButton()).toBeDefined();

    await act(async () => bottomButton()?.click());
    await flushFrames();
    expect(harness.top).toBe(850);
    expect(handle.current?.isAtBottom()).toBe(true);
    expect(bottomButton()).toBeUndefined();
  });

  it.each(['input', 'textarea', 'select', 'div'])('ignores editing keys inside %s', async (tag) => {
    const editor = document.createElement(tag);
    if (tag === 'div') editor.setAttribute('contenteditable', 'true');
    harness.scroller?.appendChild(editor);
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      scrollTo(500);
    });
    await growOutput();
    await flushFrames();
    expect(harness.top).toBe(850);
    expect(bottomButton()).toBeUndefined();
  });

  it('yields to Shift+Space when a link inside the scroller has focus', async () => {
    const link = document.createElement('a');
    link.href = '#';
    harness.scroller?.appendChild(link);
    await act(async () => {
      link.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }));
      scrollTo(500);
    });
    await growOutput();
    await flushFrames();
    expect(harness.top).toBe(500);
    expect(bottomButton()).toBeDefined();
  });

  it('does not treat Shift+Space activating a button as a scroll request', async () => {
    const button = document.createElement('button');
    harness.scroller?.appendChild(button);
    await act(async () => {
      button.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true })
      );
      scrollTo(500);
    });
    await growOutput();
    await flushFrames();
    expect(harness.top).toBe(850);
    expect(bottomButton()).toBeUndefined();
  });

  it('does not mistake a layout correction after a downward wheel for scrolling up', async () => {
    await act(async () => {
      harness.scroller?.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
      harness.height = 700;
      scrollTo(300);
    });
    await growOutput();
    await flushFrames();
    expect(harness.top).toBe(550);
    expect(bottomButton()).toBeUndefined();
  });
});
