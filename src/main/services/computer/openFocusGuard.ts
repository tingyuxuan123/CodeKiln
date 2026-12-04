import { ComputerError } from '@shared/computer/errors';
import type { ComputerFileOpenReceipt } from '@shared/computer/types';

export interface ForegroundProcess {
  pid: number;
  instance: string;
}

interface OpenFocusDeps {
  frontProcess(): ForegroundProcess | undefined;
  processInstance(pid: number): string | undefined;
  isReceiver(pid: number): boolean;
  setFront(pid: number, instance: string): boolean;
  hidIdleSeconds(): number | null;
}

const DEFAULTS = { budgetMs: 8_000, idleWaitMs: 1_200, minIdleMs: 400, pollMs: 30 };
const RESTORE_CONFIRM_MS = 300;
// A near-simultaneous physical action is ambiguous; do not treat it as app activation.
const INPUT_SAMPLE_MARGIN_MS = 25;

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function idleMs(deps: OpenFocusDeps): number | undefined {
  const seconds = deps.hidIdleSeconds();
  return seconds !== null && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

function focusUnavailable(): ComputerError {
  return new ComputerError(
    'focus-unavailable',
    'Cannot observe the foreground app or physical input; file was not opened.'
  );
}

function sameProcess(left: ForegroundProcess | undefined, right: ForegroundProcess): boolean {
  return left?.pid === right.pid && left.instance === right.instance;
}

/** Observe the real foreground around a single open request, without simulating app activation. */
export async function runFileOpenWithFocus(
  deps: OpenFocusDeps,
  actions: {
    recheck(): Promise<void>;
    dispatch(signal: AbortSignal): Promise<void>;
    signal: AbortSignal;
  },
  options: Partial<typeof DEFAULTS> = {}
): Promise<ComputerFileOpenReceipt> {
  const { budgetMs, idleWaitMs, minIdleMs, pollMs } = { ...DEFAULTS, ...options };
  const { signal } = actions;
  const deadline = performance.now() + budgetMs;
  const idleDeadline = Math.min(deadline, performance.now() + idleWaitMs);
  let original: ForegroundProcess;
  for (;;) {
    signal.throwIfAborted();
    const idle = idleMs(deps);
    if (idle === undefined) throw focusUnavailable();
    if (idle >= minIdleMs) {
      await actions.recheck();
      signal.throwIfAborted();
      const front = deps.frontProcess();
      const currentIdle = idleMs(deps);
      if (
        !front ||
        currentIdle === undefined ||
        deps.processInstance(front.pid) !== front.instance
      ) {
        throw focusUnavailable();
      }
      if (
        currentIdle >= minIdleMs &&
        sameProcess(deps.frontProcess(), front) &&
        performance.now() < deadline - pollMs
      ) {
        original = front;
        break;
      }
    }
    const remaining = idleDeadline - performance.now();
    if (remaining <= 0) {
      throw new ComputerError(
        'user-active',
        'The user is active or the safe open window expired; file was not opened.'
      );
    }
    await delay(Math.min(pollMs, remaining), signal);
  }

  type Focus = ComputerFileOpenReceipt['focus'];
  const state: { status: ComputerFileOpenReceipt['status']; focus: Focus } = {
    status: 'unknown',
    focus: 'unchanged',
  };
  const started = performance.now();
  const child = new AbortController();
  const done = Promise.withResolvers<void>();
  let watching = true;
  let replied = false;
  let restoreAt: number | undefined;
  let restoreConfirmed = false;

  const stopWatching = (focus: Focus) => {
    watching = false;
    state.focus = focus;
    if (replied) done.resolve();
  };
  const newPhysicalInput = (idle: number) =>
    idle <= performance.now() - started + INPUT_SAMPLE_MARGIN_MS;
  const observe = (mayRestore = true) => {
    if (!watching || signal.aborted) return;
    try {
      const front = deps.frontProcess();
      const idle = idleMs(deps);
      if (front === undefined || idle === undefined) return stopWatching('unconfirmed');
      if (newPhysicalInput(idle)) return stopWatching('yielded');
      if (front.pid === original.pid) {
        if (!sameProcess(front, original)) return stopWatching('unconfirmed');
        if (restoreAt !== undefined) {
          restoreConfirmed = true;
          state.focus = 'restored';
        }
        return;
      }
      if (!deps.isReceiver(front.pid)) return stopWatching('yielded');
      if (restoreAt !== undefined) {
        if (
          restoreConfirmed ||
          !mayRestore ||
          performance.now() - restoreAt >= RESTORE_CONFIRM_MS
        ) {
          stopWatching('unconfirmed');
        }
        return;
      }
      if (!mayRestore || deps.processInstance(original.pid) !== original.instance) {
        return stopWatching('unconfirmed');
      }
      // Recheck after identity lookups, as the person or another app may have switched in the interim.
      const latest = deps.frontProcess();
      const latestIdle = idleMs(deps);
      if (!latest || latestIdle === undefined) return stopWatching('unconfirmed');
      if (latest.pid !== front.pid || newPhysicalInput(latestIdle)) return stopWatching('yielded');
      if (!sameProcess(latest, front)) return stopWatching('unconfirmed');
      restoreAt = performance.now();
      if (!deps.setFront(original.pid, original.instance)) return stopWatching('unconfirmed');
      if (sameProcess(deps.frontProcess(), original)) {
        restoreConfirmed = true;
        state.focus = 'restored';
      }
    } catch {
      stopWatching('unconfirmed');
    }
  };

  const onAbort = () => done.resolve();
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(onAbort, Math.max(0, deadline - performance.now()));
  const observer = setInterval(() => observe(performance.now() < deadline - pollMs), pollMs);
  try {
    void (async () => {
      try {
        await actions.dispatch(child.signal);
        state.status = 'submitted';
      } catch {
        // The app may still have received the request, even if /usr/bin/open did not confirm it.
      } finally {
        replied = true;
        if (!watching) done.resolve();
      }
    })();
    await done.promise;
    signal.throwIfAborted();
    observe(false);
    return { ...state };
  } finally {
    clearTimeout(timer);
    clearInterval(observer);
    signal.removeEventListener('abort', onAbort);
    child.abort();
  }
}
