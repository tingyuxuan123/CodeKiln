import { useLayoutEffect, useRef, useState } from 'react';
import { getWindowActivity } from '@/lib/windowActivity';

/**
 * Exponential catch-up time constant (ms) for frame-paced streaming text reveal.
 * Smooths out bursty IPC snapshots (e.g. 32-50ms windows) across 60Hz/120Hz frames
 * without adding noticeable lag at the end of a response.
 */
export const STREAM_PACE_TAU_MS = 45;
const STREAM_PACE_BURST_THRESHOLD = 180;
const STREAM_PACE_BURST_TAU_MS = 22;
const STREAM_PACE_COMMIT_MS = 24;

// 失焦时正文已由 store 合并，收到后整段展示，避免把一次更新再拆成几十帧。
export function prefersReducedMotion(): boolean {
  if (getWindowActivity() !== 'focused') return true;
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** 仅保证不切断 UTF-16 代理对；不保证字素簇完整，ZWJ emoji、旗帜、肤色修饰仍可能分帧显示。 */
export function safeSliceEnd(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index - 1);
  if (code >= 0xd800 && code <= 0xdbff) return Math.min(text.length, index + 1);
  return index;
}

/**
 * Computes the next displayed character count for one animation frame.
 * Frame-rate independent, monotonic, and accelerates smoothly on large bursts.
 */
export function advanceStreamPacedLength(displayed: number, target: number, dtMs: number): number {
  if (target <= displayed) return target;
  const backlog = target - displayed;
  const clampedDt = Math.max(1, Math.min(64, Number.isFinite(dtMs) ? dtMs : 16));
  const tau = backlog > STREAM_PACE_BURST_THRESHOLD ? STREAM_PACE_BURST_TAU_MS : STREAM_PACE_TAU_MS;
  const alpha = 1 - Math.exp(-clampedDt / tau);
  const step = Math.max(1, Math.ceil(backlog * alpha));
  return Math.min(target, displayed + step);
}

/**
 * Smooths bursty streaming assistant text onto display animation frames.
 * - Initial mounted text renders immediately (history/scrollback never replays).
 * - When streaming ends, reduced motion is enabled, or text resets/shrinks, flushes immediately.
 */
export function usePacedStreamingText(text: string, streaming: boolean): string {
  const [displayed, setDisplayed] = useState(text);
  const displayedRef = useRef(displayed);
  const targetRef = useRef(text);
  const rafRef = useRef(0);
  const lastMsRef = useRef(0);
  const pacedLengthRef = useRef(text.length);
  const lastCommitMsRef = useRef(0);

  const shouldBypass =
    !streaming ||
    typeof requestAnimationFrame !== 'function' ||
    prefersReducedMotion() ||
    // 目标可能在尚未显示的积压部分缩短或被替换，也必须立即同步。
    !text.startsWith(targetRef.current);

  // 仅在重置且状态不同步时派生一次，下一轮 displayed === text。
  if (shouldBypass && displayed !== text) setDisplayed(text);

  useLayoutEffect(() => {
    targetRef.current = text;
    const cancel = () => {
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      lastMsRef.current = 0;
      pacedLengthRef.current = displayedRef.current.length;
      lastCommitMsRef.current = 0;
    };

    if (shouldBypass) {
      displayedRef.current = text;
      cancel();
      return;
    }

    if (displayedRef.current.length >= text.length) {
      cancel();
      return;
    }

    if (rafRef.current !== 0) return;
    lastCommitMsRef.current = performance.now();

    const tick = (now: number) => {
      rafRef.current = 0;
      const target = targetRef.current;
      const current = displayedRef.current;
      if (!target.startsWith(current) || current.length >= target.length) {
        lastMsRef.current = 0;
        if (current !== target) {
          displayedRef.current = target;
          setDisplayed(target);
        }
        return;
      }
      const dtMs = lastMsRef.current > 0 ? now - lastMsRef.current : 16;
      lastMsRef.current = now;
      const nextLen = safeSliceEnd(
        target,
        advanceStreamPacedLength(pacedLengthRef.current, target.length, dtMs)
      );
      pacedLengthRef.current = nextLen;
      // 每帧推进内部进度，但量化 React 提交，避免 Markdown 尾块跟着 120Hz 重解析。
      if (now - lastCommitMsRef.current >= STREAM_PACE_COMMIT_MS) {
        const next = target.slice(0, nextLen);
        displayedRef.current = next;
        setDisplayed(next);
        lastCommitMsRef.current = now;
      }
      // 即使内部已到目标，未提交的单字符尾部仍需等待时间门槛，不能漏掉最后一次提交。
      if (displayedRef.current.length < target.length) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        lastMsRef.current = 0;
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [shouldBypass, text]);

  useLayoutEffect(
    () => () => {
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    },
    []
  );

  return shouldBypass ? text : displayed;
}
