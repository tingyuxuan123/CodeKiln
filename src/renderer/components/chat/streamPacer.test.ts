// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceStreamPacedLength, safeSliceEnd, usePacedStreamingText } from './streamPacer';

describe('safeSliceEnd', () => {
  it('avoids splitting UTF-16 surrogate pairs (emoji)', () => {
    const text = 'Hi 🚀 ok';
    // 'Hi ' is indices 0..2, '🚀' is indices 3..4 (high surrogate at 3, low at 4).
    expect(safeSliceEnd(text, 4)).toBe(5);
    expect(text.slice(0, safeSliceEnd(text, 4))).toBe('Hi 🚀');
    expect(safeSliceEnd(text, 3)).toBe(3);
    expect(safeSliceEnd(text, text.length)).toBe(text.length);
  });
});

describe('advanceStreamPacedLength', () => {
  it('advances smoothly across frames and settles cleanly without overshooting', () => {
    let displayed = 0;
    const target = 24;
    let frames = 0;
    while (displayed < target && frames < 60) {
      const next = advanceStreamPacedLength(displayed, target, 16);
      expect(next).toBeGreaterThan(displayed);
      expect(next).toBeLessThanOrEqual(target);
      displayed = next;
      frames += 1;
    }
    expect(displayed).toBe(target);
    expect(frames).toBeGreaterThan(2);
    expect(frames).toBeLessThan(20);
  });

  it('snaps immediately when target shrinks or equals displayed', () => {
    expect(advanceStreamPacedLength(20, 20, 16)).toBe(20);
    expect(advanceStreamPacedLength(20, 10, 16)).toBe(10);
  });

  it('accelerates smoothly on large bursts without stalling behind', () => {
    const step = advanceStreamPacedLength(0, 300, 16);
    expect(step).toBeGreaterThan(60);
    expect(step).toBeLessThan(300);
  });

  it('produces comparable pacing progress on 120Hz (2x8ms) and 60Hz (1x16ms)', () => {
    const one60 = advanceStreamPacedLength(0, 100, 16);
    const first120 = advanceStreamPacedLength(0, 100, 8);
    const second120 = advanceStreamPacedLength(first120, 100, 8);
    expect(Math.abs(second120 - one60)).toBeLessThanOrEqual(3);
  });
});

describe('usePacedStreamingText', () => {
  let container: HTMLDivElement;
  let root: Root;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrame = 1;
  let now = 0;
  let committedTexts: string[];

  function Host({ text, streaming }: { text: string; streaming: boolean }) {
    const displayed = usePacedStreamingText(text, streaming);
    useLayoutEffect(() => {
      committedTexts.push(displayed);
    }, [displayed]);
    return createElement('div', { 'data-out': '' }, displayed);
  }

  async function flushOneFrame(dtMs = 16) {
    await act(async () => {
      const cbs = [...frames.values()];
      frames.clear();
      now += dtMs;
      for (const cb of cbs) cb(now);
    });
  }

  beforeEach(() => {
    frames = new Map();
    nextFrame = 1;
    now = 0;
    committedTexts = [];
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrame++;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows initial mounted text immediately, paces live appends across frames, and flushes on settle', async () => {
    await act(async () => root.render(createElement(Host, { text: '已有文本', streaming: true })));
    expect(container.textContent).toBe('已有文本');

    const full = '已有文本，这是一段在单次快照里到达的较长流式中文回复。';
    await act(async () => root.render(createElement(Host, { text: full, streaming: true })));
    expect(container.textContent).toBe('已有文本');
    expect(frames.size).toBeGreaterThan(0);

    await flushOneFrame(16);
    const afterOne = container.textContent ?? '';
    expect(afterOne.length).toBeGreaterThan('已有文本'.length);
    expect(afterOne.length).toBeLessThan(full.length);
    expect(full.startsWith(afterOne)).toBe(true);

    // Settling flushes immediately without waiting for remaining frames.
    await act(async () => root.render(createElement(Host, { text: full, streaming: false })));
    expect(container.textContent).toBe(full);
    expect(frames.size).toBe(0);
  });

  it('120Hz 下 40 帧的小增量合并提交，最终显示全文且保持单调', async () => {
    await act(async () => root.render(createElement(Host, { text: '', streaming: true })));
    committedTexts = [];
    const full = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (let frame = 0; frame < 40; frame += 1) {
      if (frame < full.length) {
        await act(async () =>
          root.render(createElement(Host, { text: full.slice(0, frame + 1), streaming: true }))
        );
      }
      await flushOneFrame(8);
    }
    expect(committedTexts.length).toBeGreaterThan(0);
    expect(committedTexts.length).toBeLessThanOrEqual(20);
    expect(container.textContent).toBe(full);
    expect(frames.size).toBe(0);
    for (let index = 0; index < committedTexts.length; index += 1) {
      expect(full.startsWith(committedTexts[index])).toBe(true);
      if (index > 0) {
        expect(committedTexts[index].length).toBeGreaterThan(committedTexts[index - 1].length);
      }
    }
  });

  it('不足两个字符的尾部在 24ms 后提交，不丢失最终字符', async () => {
    await act(async () => root.render(createElement(Host, { text: 'A', streaming: true })));
    await act(async () => root.render(createElement(Host, { text: 'AB', streaming: true })));
    await flushOneFrame(16);
    expect(container.textContent).toBe('A');
    await flushOneFrame(8);
    expect(container.textContent).toBe('AB');
    expect(frames.size).toBe(0);
  });

  it('disables pacing under prefers-reduced-motion: reduce', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));

    await act(async () => root.render(createElement(Host, { text: 'A', streaming: true })));
    await act(async () =>
      root.render(createElement(Host, { text: 'A long appended sentence here', streaming: true }))
    );
    expect(container.textContent).toBe('A long appended sentence here');
    expect(frames.size).toBe(0);
  });

  it('snaps immediately when text is replaced rather than appended', async () => {
    await act(async () =>
      root.render(createElement(Host, { text: 'First draft', streaming: true }))
    );
    await act(async () =>
      root.render(createElement(Host, { text: 'Completely different reply', streaming: true }))
    );
    expect(container.textContent).toBe('Completely different reply');
  });
});
