import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/i18n';
import { useWindowActivity } from '@/lib/windowActivity';
import { formatTokens } from '@/stores/sessions/stats';
import { type BusyPhase, formatElapsed } from './busyStatus';
import { CodeKilnWorkingIcon, type WorkingIconPhase } from './CodeKilnWorkingIcon';
import type { RunUsage } from './runUsage';
import {
  buildTypeSchedule,
  computeCycleTimings,
  cuedMusings,
  evaluateMusingFrame,
  generalMusings,
  MUSING_TIMING,
  type MusingCue,
  pickNextPhrase,
  stripTrailingEllipsis,
} from './workingMusings';

const PHASE_SR_LABEL: Record<BusyPhase, string> = {
  working: 'Working…',
  thinking: 'Thinking…',
  writing: 'Writing reply…',
  tool: 'Running…',
};

const DOT_KEYS = ['d0', 'd1', 'd2'] as const;

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(media.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  return reduced;
}

const ElapsedTimer = memo(function ElapsedTimer({
  since,
  locale,
  visible,
}: {
  since: number;
  locale: 'en' | 'zh';
  visible: boolean;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [visible]);
  return (
    <span
      data-working-elapsed=""
      aria-hidden="true"
      className="shrink-0 whitespace-nowrap text-[calc(11.5rem/14)] text-muted-foreground tabular-nums select-none"
    >
      {formatElapsed(Date.now() - since, locale)}
    </span>
  );
});

interface PhraseTurn {
  modeKey: string;
  phrase: string;
  typedAt: number[];
  cycle: number;
}

// 两个点之间的停顿最长 400ms，没有任何像素变化时不请求动画帧。
function nextDotDelay(elapsed: number): number {
  const { dotRoundMs, dotRoundFadeOutMs, dotStepMs, dotFadeMs } = MUSING_TIMING;
  const t = elapsed % dotRoundMs;
  for (let i = 1; i <= 3; i++) {
    if (t < dotStepMs * i) return dotStepMs * i - t;
    if (t < dotStepMs * i + dotFadeMs) return 0;
  }
  return Math.max(0, dotRoundMs - dotRoundFadeOutMs - t);
}

const MusingText = memo(function MusingText({
  modeKey,
  general,
  cued,
  rolls,
  animate,
  random,
}: {
  modeKey: string;
  general: readonly string[];
  cued: readonly string[];
  rolls: boolean;
  animate: boolean;
  random?: () => number;
}) {
  const rng = random ?? Math.random;
  const reducedMotion = useReducedMotion();

  const [turn, setTurn] = useState<PhraseTurn>(() => {
    const phrase = pickNextPhrase({ general, cued, random: rng });
    return {
      modeKey,
      phrase,
      typedAt: buildTypeSchedule(Array.from(phrase), rng),
      cycle: 0,
    };
  });

  // Only swap immediately on real mode/locale transitions (e.g., loading -> whimsical,
  // whimsical -> compacting/approval, or switching UI language). While remaining in
  // whimsical mode, let the active phrase finish its natural cycle and pick up new cues next.
  if (turn.modeKey !== modeKey) {
    const nextPhrase = pickNextPhrase({ general, cued, random: rng });
    setTurn({
      modeKey,
      phrase: nextPhrase,
      typedAt: buildTypeSchedule(Array.from(nextPhrase), rng),
      cycle: turn.cycle + 1,
    });
  }

  const latestPoolRef = useRef({ modeKey, general, cued, rng });
  latestPoolRef.current = { modeKey, general, cued, rng };

  const glyphs = useMemo(
    () =>
      Array.from(turn.phrase).map((char, index) => ({
        key: `${turn.cycle}-${index}-${char.codePointAt(0) ?? 0}`,
        char,
      })),
    [turn.cycle, turn.phrase]
  );

  const trackRef = useRef<HTMLSpanElement | null>(null);
  const charRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const dotRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const caretRef = useRef<HTMLSpanElement | null>(null);
  const settled = useRef<PhraseTurn | null>(null);

  // Trim stale ref slots when a shorter phrase replaces a longer one.
  charRefs.current.length = glyphs.length;

  useIsomorphicLayoutEffect(() => {
    const charEls = charRefs.current;
    const dotEls = dotRefs.current;
    const caretEl = caretRef.current;
    const track = trackRef.current;

    if (track) track.style.opacity = '1';
    if (reducedMotion || !animate) {
      settled.current = turn;
      for (const el of charEls) {
        if (el) el.style.opacity = '1';
      }
      for (const el of dotEls) {
        if (el) el.style.opacity = '0.45';
      }
      if (caretEl) caretEl.style.opacity = '0';
      return;
    }

    // 静止时整句已经可读，恢复后从省略号接续，避免突然清空再打一遍。
    const typedAt = settled.current === turn ? [] : turn.typedAt;
    const measureStops = (): number[] => {
      const stops: number[] = [0];
      for (let i = 0; i < glyphs.length; i += 1) {
        const el = charEls[i];
        stops.push(el ? el.offsetLeft + el.offsetWidth : (stops[stops.length - 1] ?? 0));
      }
      return stops;
    };

    let caretStops = typedAt.length ? measureStops() : [];
    let maxCaretX = typedAt.length && track ? Math.max(0, track.clientWidth - 2) : 0;
    const timings = computeCycleTimings(typedAt, rolls);

    const lastCharQ = new Array<number>(glyphs.length).fill(-1);
    const lastDotQ = [-1, -1, -1];
    let lastCaretX = Number.NaN;
    let lastCaretQ = -1;
    let lettersComplete = false;

    const paint = (t: number) => {
      const frame = evaluateMusingFrame(t, typedAt, rolls, lettersComplete ? 0 : glyphs.length);
      // 末尾淡出只写一处，圆点阶段不再扫描或逐字写入整句。
      if (track && t >= timings.clearAt) track.style.opacity = String(frame.fade);
      for (let i = 0; i < frame.letterOpacities.length; i += 1) {
        const q = t >= timings.dotsAt ? 64 : Math.round(frame.letterOpacities[i]! * 64);
        if (q !== lastCharQ[i]) {
          lastCharQ[i] = q;
          const el = charEls[i];
          if (el) el.style.opacity = String(q / 64);
        }
      }
      lettersComplete = t >= timings.dotsAt;
      for (let k = 0; k < 3; k += 1) {
        const q = Math.round(frame.dotOpacities[k]! * 64);
        if (q !== lastDotQ[k]) {
          lastDotQ[k] = q;
          const el = dotEls[k];
          if (el) el.style.opacity = String(q / 64);
        }
      }
      if (!caretEl) return;
      if (!frame.showCaret) {
        if (lastCaretQ !== 0) {
          lastCaretQ = 0;
          caretEl.style.opacity = '0';
        }
        return;
      }
      const idx = frame.caretSegmentIndex;
      const rawX =
        idx < 0
          ? (caretStops[0] ?? 0)
          : (caretStops[idx] ?? 0) +
            ((caretStops[idx + 1] ?? caretStops[idx] ?? 0) - (caretStops[idx] ?? 0)) *
              frame.caretSegmentProgress;
      const clampedX = Math.min(rawX + 2, maxCaretX);
      const xq = Math.round(clampedX * 2) / 2;
      const oq = Math.round(frame.caretOpacity * 64);
      if (xq !== lastCaretX) {
        lastCaretX = xq;
        caretEl.style.transform = `translate3d(${xq}px, -50%, 0)`;
      }
      if (oq !== lastCaretQ) {
        lastCaretQ = oq;
        caretEl.style.opacity = String((oq / 64) * 0.72);
      }
    };

    // Paint t = 0 before first frame so glyphs never flash full-opacity before typing starts.
    paint(0);

    let observer: ResizeObserver | null = null;
    if (typedAt.length && typeof ResizeObserver !== 'undefined' && track) {
      observer = new ResizeObserver(() => {
        caretStops = measureStops();
        maxCaretX = Math.max(0, track.clientWidth - 2);
      });
      observer.observe(track);
    }

    const startMs = performance.now();
    let rafId = 0;
    let timeout: number | undefined;
    let cancelled = false;

    const step = (now: number) => {
      if (cancelled) return;
      rafId = 0;
      // 加载、压缩和待审批文案打完后只重复圆点，保留原来的文字节点。
      let elapsed = now - startMs;
      if (!rolls && elapsed >= timings.dotsAt) {
        elapsed = timings.dotsAt + ((elapsed - timings.dotsAt) % MUSING_TIMING.dotRoundMs);
      }
      if (elapsed >= timings.cycleMs) {
        const latest = latestPoolRef.current;
        setTurn((prev) => {
          const nextPhrase = pickNextPhrase({
            general: latest.general,
            cued: latest.cued,
            avoid: prev.phrase,
            random: latest.rng,
          });
          return {
            modeKey: latest.modeKey,
            phrase: nextPhrase,
            typedAt: buildTypeSchedule(Array.from(nextPhrase), latest.rng),
            cycle: prev.cycle + 1,
          };
        });
        return;
      }
      paint(elapsed);
      if (observer && elapsed >= timings.dotsAt) {
        observer.disconnect();
        observer = null;
      }
      const wait =
        elapsed >= timings.dotsAt && elapsed < timings.clearAt
          ? nextDotDelay(elapsed - timings.dotsAt)
          : 0;
      // 按真实时间推进，在高刷屏也只需约 30 次/秒的光标和透明度更新。
      timeout = window.setTimeout(
        () => {
          rafId = window.requestAnimationFrame(step);
        },
        Math.max(25, wait)
      );
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      window.clearTimeout(timeout);
      observer?.disconnect();
    };
  }, [animate, glyphs.length, reducedMotion, rolls, turn]);

  return (
    <span
      ref={trackRef}
      aria-hidden="true"
      data-musing-phrase={turn.phrase}
      className="codekiln-working-label relative inline-block max-w-full overflow-hidden text-ellipsis whitespace-pre pr-[calc(3rem/14)] text-[calc(13rem/14)] leading-[calc(20rem/14)] font-normal text-foreground/85 select-none"
    >
      {glyphs.map((glyph, index) => (
        <span
          key={glyph.key}
          ref={(el) => {
            charRefs.current[index] = el;
          }}
        >
          {glyph.char}
        </span>
      ))}
      {DOT_KEYS.map((dotKey, index) => (
        <span
          key={dotKey}
          className="text-foreground/55"
          ref={(el) => {
            dotRefs.current[index] = el;
          }}
        >
          .
        </span>
      ))}
      <span ref={caretRef} className="codekiln-musing-caret" />
    </span>
  );
});

/**
 * Borderless timeline activity row: 6-frame blooming spark aligned to the step icon column,
 * hand-typed contextual musings with breathing dots, and a quiet elapsed timer.
 */
export function WorkingStatus({
  loading,
  phase,
  since,
  usage,
  cue = null,
  compacting = false,
  waitingForApproval = false,
  random,
}: {
  loading: boolean;
  phase: BusyPhase;
  since?: number;
  usage?: RunUsage;
  cue?: MusingCue | null;
  compacting?: boolean;
  waitingForApproval?: boolean;
  random?: () => number;
}) {
  const { t, locale } = useI18n();
  const activity = useWindowActivity();
  const row = useRef<HTMLDivElement | null>(null);
  const [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    if (!row.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const latest = entries.at(-1);
      if (latest) setOffscreen(!latest.isIntersecting);
    });
    observer.observe(row.current);
    return () => observer.disconnect();
  }, []);
  const activePhase: WorkingIconPhase = loading ? 'loading' : waitingForApproval ? 'tool' : phase;
  const streaming = phase === 'thinking' || phase === 'writing';
  const speed = usage?.tokensPerSecond;
  const hasSpeed = speed != null && speed > 0;

  const srLabel = loading
    ? t('Loading…')
    : compacting
      ? t('Compacting…')
      : waitingForApproval
        ? t('Waiting for you to handle it')
        : t(PHASE_SR_LABEL[phase]);

  const fixedLabel = loading
    ? stripTrailingEllipsis(t('Loading…'))
    : compacting
      ? stripTrailingEllipsis(t('Compacting…'))
      : waitingForApproval
        ? stripTrailingEllipsis(t('Waiting for you to handle it'))
        : null;

  const general = useMemo(
    () => (fixedLabel !== null ? [fixedLabel] : generalMusings(locale)),
    [fixedLabel, locale]
  );
  const cueTopic = cue?.topic;
  const cueName = cue?.name;
  const cued = useMemo(
    () =>
      fixedLabel !== null || !cueTopic
        ? []
        : cuedMusings({ topic: cueTopic, name: cueName ?? '' }, locale),
    [cueName, cueTopic, fixedLabel, locale]
  );
  const rolls = fixedLabel === null && general.length + cued.length > 1;
  const modeKey = fixedLabel !== null ? `fixed:${locale}:${fixedLabel}` : `whimsical:${locale}`;

  return (
    <div
      data-timeline-busy=""
      className="flex min-h-[calc(34rem/14)] items-center pt-[calc(6rem/14)] pb-[calc(2rem/14)]"
    >
      <div
        ref={row}
        data-slot="working-status"
        data-offscreen={offscreen || undefined}
        data-phase={activePhase}
        className="codekiln-working-row flex w-full min-w-0 items-center gap-2"
      >
        <CodeKilnWorkingIcon phase={activePhase} />
        <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {srLabel}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-[calc(6rem/14)]">
          <MusingText
            animate={activity === 'focused' && !offscreen}
            modeKey={modeKey}
            general={general}
            cued={cued}
            rolls={rolls}
            random={random}
          />
          {!loading && since !== undefined && (
            <>
              <span aria-hidden="true" className="shrink-0 text-muted-foreground/60 select-none">
                ·
              </span>
              <ElapsedTimer
                since={since}
                locale={locale}
                visible={activity !== 'hidden' && !offscreen}
              />
            </>
          )}
        </span>
        {usage && !loading && !compacting && !waitingForApproval && (
          <span
            data-working-metrics=""
            title={
              hasSpeed ? t('This turn · Output and average speed') : t('This turn · Output tokens')
            }
            className="hidden shrink-0 items-center gap-[calc(16rem/14)] whitespace-nowrap pr-[calc(12rem/14)] text-[calc(12rem/14)] text-muted-foreground tabular-nums select-none @min-[26rem]:flex"
          >
            {hasSpeed && (
              <span className="hidden items-center gap-[calc(6rem/14)] @min-[36rem]:flex">
                <span
                  data-speed-wave={streaming ? 'active' : 'idle'}
                  aria-hidden="true"
                  className="codekiln-speed-wave"
                >
                  <span />
                  <span />
                  <span />
                  <span />
                  <span />
                </span>
                <span>
                  {speed} <span className="opacity-75">tok/s</span>
                </span>
              </span>
            )}
            <span>
              <span className="opacity-70">↓</span> {formatTokens(usage.outputTokens)}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
