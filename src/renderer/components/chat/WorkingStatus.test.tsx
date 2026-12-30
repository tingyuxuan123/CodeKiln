// @vitest-environment happy-dom
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindWindowActivity } from '@/lib/windowActivity';

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    locale: 'en' as const,
  }),
}));

import { WorkingStatus } from './WorkingStatus';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WorkingStatus', () => {
  it('窗口失焦时整句静止且继续计时，隐藏时停表，重新聚焦后对时并继续轮换', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const unbind = bindWindowActivity();
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.set(++id, cb);
      return id;
    });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id);
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const elapsed = () => container.querySelector('[data-working-elapsed]')?.textContent;
    const phrase = () => container.querySelector<HTMLElement>('[data-musing-phrase]');
    try {
      const since = Date.now() - 10000;
      await act(async () =>
        root.render(
          <WorkingStatus loading={false} phase="working" since={since} random={() => 0} />
        )
      );
      const icon = container.querySelector('.codekiln-working-icon');
      const first = phrase()?.dataset.musingPhrase;
      expect(frames.size).toBe(1);
      focus.mockReturnValue(false);
      await act(async () => {
        window.dispatchEvent(new Event('blur'));
      });
      expect(frames.size).toBe(0);
      expect(document.documentElement.dataset.windowActivity).toBe('blurred');
      expect(phrase()?.querySelector('span')?.style.opacity).toBe('1');
      expect(container.querySelector<HTMLElement>('.codekiln-musing-caret')?.style.opacity).toBe(
        '0'
      );
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(elapsed()).toBe('11s');

      visibility.mockReturnValue('hidden');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(document.documentElement.dataset.windowActivity).toBe('hidden');
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      expect(elapsed()).toBe('11s');
      focus.mockReturnValue(true);
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      expect(frames.size).toBe(0);
      visibility.mockReturnValue('visible');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(document.documentElement.dataset.windowActivity).toBe('focused');
      expect(elapsed()).toBe('14s');
      expect(phrase()?.dataset.musingPhrase).toBe(first);
      expect(phrase()?.querySelector('span')?.style.opacity).toBe('1');
      expect(container.querySelector('.codekiln-working-icon')).toBe(icon);
      expect(frames.size).toBe(1);
      await act(async () => {
        frames.get(id)?.(performance.now() + 6500);
      });
      expect(phrase()?.dataset.musingPhrase).not.toBe(first);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      unbind();
      focus.mockRestore();
      visibility.mockRestore();
      raf.mockRestore();
      cancel.mockRestore();
      vi.useRealTimers();
    }
  });

  it('滚出视口后暂停工作提示，重新出现时保持可读并接着轮换', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let update: ((visible: boolean) => void) | undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          update = (visible: boolean) => callback([{ isIntersecting: visible }]);
        }
        observe() {}
        disconnect() {}
      }
    );
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(17);
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<WorkingStatus loading={false} phase="working" />));
      await act(async () => {
        update?.(false);
      });
      expect(cancel).toHaveBeenCalledWith(17);
      const row = container.querySelector<HTMLElement>('[data-slot="working-status"]');
      expect(row?.dataset.offscreen).toBe('true');
      expect(row?.querySelector<HTMLElement>('[data-musing-phrase] > span')?.style.opacity).toBe(
        '1'
      );
      await act(async () => {
        update?.(true);
      });
      expect(row?.dataset.offscreen).toBeUndefined();
      expect(raf).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      raf.mockRestore();
      cancel.mockRestore();
    }
  });

  it('文案完整显示后不逐帧空转，在下一个圆点出现前才唤醒', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    let frame: FrameRequestCallback | undefined;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frame = cb;
      return 1;
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<WorkingStatus loading phase="working" random={() => 0} />)
      );
      // "Loading" 最后一个字出现在 144 ms，光标在 934 ms 隐去，首个点在 1334 ms 出现。
      vi.advanceTimersByTime(1000);
      frame?.(performance.now());
      expect(raf).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(200);
      expect(raf).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(200);
      expect(raf).toHaveBeenCalledTimes(2);
      frame?.(performance.now());
      const dots = container.querySelectorAll<HTMLElement>(
        '.codekiln-working-label > span:nth-last-child(-n + 4)'
      );
      expect(Number(dots[0]?.style.opacity)).toBeGreaterThan(0);
      expect(dots[1]?.style.opacity).toBe('0');
      const text = container.querySelector('.codekiln-working-label > span');
      await act(async () => {
        vi.advanceTimersByTime(3000);
        frame?.(performance.now());
      });
      expect(container.querySelector('.codekiln-working-label > span')).toBe(text);
      expect(text?.textContent).toBe('L');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      raf.mockRestore();
      vi.useRealTimers();
    }
  });

  it('计时紧跟状态文字，右侧只显示本轮速度和输出，加载时不残留', () => {
    const render = (loading: boolean) =>
      parseHTML(
        renderToStaticMarkup(
          createElement(WorkingStatus, {
            loading,
            phase: 'tool',
            since: Date.now() - 15000,
            usage: { outputTokens: 1250, tokensPerSecond: 42.5 },
          })
        )
      ).document;
    const doc = render(false);
    const metrics = doc.querySelector('[data-working-metrics]');
    const labelGroup = doc.querySelector('[data-musing-phrase]')?.parentElement;
    expect(labelGroup?.querySelector('[data-working-elapsed]')?.textContent).toBe('15s');
    expect(metrics?.querySelector('[data-working-elapsed]')).toBeNull();
    expect(metrics?.textContent).toContain('↓ 1.3K');
    expect(metrics?.textContent).toContain('42.5 tok/s');
    expect(metrics?.textContent).not.toContain('·');
    expect(metrics?.getAttribute('title')).toContain('This turn');
    expect(render(true).querySelector('[data-working-metrics]')).toBeNull();
  });

  it.each(['thinking', 'writing', 'tool', 'working'] as const)(
    '速度波形只在流式思考或输出时跳动：%s',
    (phase) => {
      const doc = parseHTML(
        renderToStaticMarkup(
          createElement(WorkingStatus, {
            loading: false,
            phase,
            since: Date.now(),
            usage: { outputTokens: 20, tokensPerSecond: 12 },
          })
        )
      ).document;
      const wave = doc.querySelector('[data-speed-wave]');
      expect(wave?.getAttribute('aria-hidden')).toBe('true');
      expect(wave?.getAttribute('data-speed-wave')).toBe(
        phase === 'thinking' || phase === 'writing' ? 'active' : 'idle'
      );
    }
  );

  it('缺少实测速度时保留输出量，不显示波形或速度单位', () => {
    const doc = parseHTML(
      renderToStaticMarkup(
        createElement(WorkingStatus, {
          loading: false,
          phase: 'writing',
          since: Date.now(),
          usage: { outputTokens: 20, tokensPerSecond: null },
        })
      )
    ).document;
    expect(doc.querySelector('[data-working-metrics]')?.textContent).toBe('↓ 20');
    expect(doc.querySelector('[data-speed-wave]')).toBeNull();
  });

  it('renders a borderless inline status row with the blooming spark, musing text, screen-reader live region, and quiet timer', () => {
    const document = parseHTML(
      renderToStaticMarkup(
        createElement(WorkingStatus, {
          loading: false,
          phase: 'thinking',
          since: Date.now(),
          random: () => 0,
        })
      )
    ).document;
    const status = document.querySelector('[data-slot="working-status"]');
    const live = status?.querySelector('[role="status"]');
    const label = status?.querySelector('.codekiln-working-label');
    const elapsed = status?.querySelector('[data-working-elapsed]');

    expect(status?.className).not.toContain('rounded-full');
    expect(status?.className).not.toContain('bg-card');
    expect(status?.getAttribute('data-phase')).toBe('thinking');
    expect(status?.querySelector('.codekiln-working-icon')?.getAttribute('data-phase')).toBe(
      'thinking'
    );
    expect(live?.getAttribute('aria-live')).toBe('polite');
    expect(live?.getAttribute('aria-atomic')).toBe('true');
    expect(live?.textContent).toBe('Thinking…');
    expect(label?.getAttribute('data-musing-phrase')).toBe('Connecting the threads');
    expect(label?.textContent).toBe('Connecting the threads...');
    expect(elapsed).not.toBeNull();
    expect(elapsed?.getAttribute('aria-hidden')).toBe('true');
  });

  it('draws contextual musing phrases when a recent step cue is provided', () => {
    const document = parseHTML(
      renderToStaticMarkup(
        createElement(WorkingStatus, {
          loading: false,
          phase: 'working',
          cue: { topic: 'commandFailed', name: 'pnpm test' },
          since: Date.now(),
          random: () => 0,
        })
      )
    ).document;
    const label = document.querySelector('.codekiln-working-label');
    expect(label?.getAttribute('data-musing-phrase')).toContain('pnpm test');
  });

  it('shows fixed labels for loading, compacting, and approval review, omitting duration while loading', () => {
    const loading = parseHTML(
      renderToStaticMarkup(
        createElement(WorkingStatus, {
          loading: true,
          phase: 'working',
        })
      )
    ).document.querySelector('[data-slot="working-status"]');
    expect(loading?.getAttribute('data-phase')).toBe('loading');
    expect(loading?.querySelector('[role="status"]')?.textContent).toBe('Loading…');
    expect(
      loading?.querySelector('.codekiln-working-label')?.getAttribute('data-musing-phrase')
    ).toBe('Loading');
    expect(loading?.querySelector('[data-working-elapsed]')).toBeNull();

    const compacting = parseHTML(
      renderToStaticMarkup(
        createElement(WorkingStatus, {
          loading: false,
          phase: 'working',
          compacting: true,
          since: Date.now(),
        })
      )
    ).document.querySelector('[data-slot="working-status"]');
    expect(
      compacting?.querySelector('.codekiln-working-label')?.getAttribute('data-musing-phrase')
    ).toBe('Compacting');

    const waiting = parseHTML(
      renderToStaticMarkup(
        createElement(WorkingStatus, {
          loading: false,
          phase: 'tool',
          waitingForApproval: true,
          since: Date.now(),
        })
      )
    ).document.querySelector('[data-slot="working-status"]');
    expect(
      waiting?.querySelector('.codekiln-working-label')?.getAttribute('data-musing-phrase')
    ).toBe('Waiting for you to handle it');
  });

  it('updates phase announcements and cue phrases without remounting the spark icon or live region', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const since = Date.now();

    try {
      await act(async () =>
        root.render(
          createElement(WorkingStatus, {
            loading: true,
            phase: 'working',
            since,
            random: () => 0,
          })
        )
      );

      const icon = container.querySelector('.codekiln-working-icon');
      const live = container.querySelector('[role="status"]');
      expect(live?.textContent).toBe('Loading…');
      expect(
        container.querySelector('.codekiln-working-label')?.getAttribute('data-musing-phrase')
      ).toBe('Loading');

      await act(async () =>
        root.render(
          createElement(WorkingStatus, {
            loading: false,
            phase: 'tool',
            cue: { topic: 'commandRunning', name: 'pnpm test' },
            since,
            random: () => 0,
          })
        )
      );

      expect(container.querySelector('.codekiln-working-icon')).toBe(icon);
      expect(container.querySelector('[role="status"]')).toBe(live);
      expect(live?.textContent).toBe('Running…');
      expect(
        container.querySelector('.codekiln-working-label')?.getAttribute('data-musing-phrase')
      ).toContain('pnpm test');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('cycles to a different rolling phrase once the current typing + dots cycle completes', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let now = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () =>
        root.render(
          createElement(WorkingStatus, {
            loading: false,
            phase: 'working',
            since: Date.now(),
            random: () => 0,
          })
        )
      );

      const firstPhrase = container
        .querySelector('.codekiln-working-label')
        ?.getAttribute('data-musing-phrase');
      expect(firstPhrase).toBe('Connecting the threads');

      // Advance past one full typing + caret rest + 2 dot rounds + clear cycle (~5.5s).
      now += 6500;
      await act(async () => {
        const nextFrame = frames.pop();
        nextFrame?.(now);
      });

      const secondPhrase = container
        .querySelector('.codekiln-working-label')
        ?.getAttribute('data-musing-phrase');
      expect(secondPhrase).toBeTruthy();
      expect(secondPhrase).not.toBe(firstPhrase);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      nowSpy.mockRestore();
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });

  it('减弱动态效果时失焦再聚焦仍保留整句和计时，不重启打字动画', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const unbind = bindWindowActivity();
    const matchMediaSpy = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () =>
        root.render(
          createElement(WorkingStatus, {
            loading: false,
            phase: 'working',
            since: Date.now(),
            random: () => 0,
          })
        )
      );

      expect(rafSpy).not.toHaveBeenCalled();
      const label = () => container.querySelector<HTMLElement>('[data-musing-phrase]');
      const phrase = label()?.textContent;
      expect(phrase).toBeTruthy();
      expect(label()?.querySelector('span')?.style.opacity).toBe('1');

      for (const focused of [false, true]) {
        focus.mockReturnValue(focused);
        await act(async () => {
          window.dispatchEvent(new Event(focused ? 'focus' : 'blur'));
        });
        expect(document.documentElement.dataset.windowActivity).toBe(
          focused ? 'focused' : 'blurred'
        );
        // 等过一整轮打字和换句，防止恢复聚焦时延迟重启动画。
        await act(async () => {
          vi.advanceTimersByTime(6500);
        });
        expect(label()?.textContent).toBe(phrase);
        expect(label()?.querySelector('span')?.style.opacity).toBe('1');
        expect(label()?.querySelector<HTMLElement>('.codekiln-musing-caret')?.style.opacity).toBe(
          '0'
        );
        expect(rafSpy).not.toHaveBeenCalled();
      }
      expect(container.querySelector('[data-working-elapsed]')?.textContent).toBe('13s');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      unbind();
      focus.mockRestore();
      matchMediaSpy.mockRestore();
      rafSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('never interrupts the active phrase or rAF loop across thinking/tool phase and cue changes, picking the newest cue only on natural cycle end', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let now = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const since = Date.now();

    try {
      await act(async () =>
        root.render(
          createElement(WorkingStatus, {
            loading: false,
            phase: 'tool',
            cue: { topic: 'commandRunning', name: 'cat' },
            since,
            random: () => 0,
          })
        )
      );

      const initialPhrase = container
        .querySelector('.codekiln-working-label')
        ?.getAttribute('data-musing-phrase');
      expect(initialPhrase).toContain('cat');
      const initialCancelCount = cafSpy.mock.calls.length;

      // Rapidly alternate thinking -> tool finished -> thinking -> another tool -> writing:
      // neither the active phrase nor the rAF loop may be aborted mid-flight.
      for (const next of [
        { phase: 'working' as const, cue: { topic: 'command' as const, name: 'cat' } },
        { phase: 'thinking' as const, cue: { topic: 'command' as const, name: 'cat' } },
        { phase: 'tool' as const, cue: { topic: 'commandRunning' as const, name: 'ls' } },
        { phase: 'thinking' as const, cue: { topic: 'read' as const, name: 'App.tsx' } },
        { phase: 'writing' as const, cue: null },
        { phase: 'thinking' as const, cue: { topic: 'edit' as const, name: 'WorkingStatus.tsx' } },
      ]) {
        await act(async () =>
          root.render(
            createElement(WorkingStatus, {
              loading: false,
              phase: next.phase,
              cue: next.cue,
              since,
              random: () => 0,
            })
          )
        );
        expect(
          container.querySelector('.codekiln-working-label')?.getAttribute('data-musing-phrase')
        ).toBe(initialPhrase);
        expect(cafSpy.mock.calls.length).toBe(initialCancelCount);
      }

      // Once the active phrase naturally finishes its cycle, the next phrase picks up the latest cue.
      now += 6500;
      await act(async () => {
        const nextFrame = frames.pop();
        nextFrame?.(now);
      });

      const nextPhrase = container
        .querySelector('.codekiln-working-label')
        ?.getAttribute('data-musing-phrase');
      expect(nextPhrase).toContain('WorkingStatus.tsx');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      nowSpy.mockRestore();
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });
});
