import { spawn } from 'node:child_process';
import { ComputerError } from '@shared/computer/errors';
import { record } from './slipwingProtocol';

export function remainingTypedText(
  before: string,
  after: string,
  planned: string,
  at?: string
): string | null {
  if (
    (at !== 'end' && before !== '') ||
    !after.startsWith(before) ||
    (after === before && planned !== '')
  )
    return null;
  const received = after.slice(before.length);
  return planned.startsWith(received) ? planned.slice(received.length) : null;
}

/** Narrow, fail-closed adaptation of the hash-pinned helper, never model-provided code. */
export function inputGuardScript(source: string): string {
  const replace = (text: string, from: string, to: string) => {
    const parts = text.split(from);
    if (parts.length !== 2)
      throw new ComputerError(
        'input-monitor-unavailable',
        'Unsupported pinned input guard helper. No input was sent.'
      );
    return parts[0] + to + parts[1];
  };
  let script = source.replace(/^\uFEFF/u, '');
  script = replace(
    script,
    'if (code >= 0) Foreign("key", Marshal.ReadIntPtr(lParam, 16).ToInt64());',
    String.raw`if (code >= 0) {
        long extra = Marshal.ReadIntPtr(lParam, 16).ToInt64();
        if (extra != AGENT_INPUT_MARK && Marshal.ReadInt32(lParam) == 0x1B) {
            if (wParam.ToInt64() == 0x100 || wParam.ToInt64() == 0x104) Emit("{\"e\":\"escape\"}");
            return new IntPtr(1);
        }
        Foreign("key", extra);
      }`
  );
  script = replace(
    script,
    String.raw`Emit("{\"e\":\"guard\",\"on\":" + (keyHook != IntPtr.Zero ? "true" : "false") + "}");`,
    String.raw`Emit("{\"e\":\"guard\",\"on\":" + (keyHook != IntPtr.Zero && mouseHook != IntPtr.Zero ? "true" : "false") + ",\"keyboard\":" + (keyHook != IntPtr.Zero ? "true" : "false") + ",\"mouse\":" + (mouseHook != IntPtr.Zero ? "true" : "false") + "}");`
  );
  return script;
}
export function inputGuardEvent(
  value: unknown
): 'ready' | 'guard-ready' | 'guard-failed' | 'mouse' | 'key' | 'escape' | undefined {
  const data = record(value);
  if (data.e === 'ready') return 'ready';
  if (data.e === 'guard')
    return data.on === true && data.keyboard === true && data.mouse === true
      ? 'guard-ready'
      : 'guard-failed';
  if (data.e === 'foreign' && (data.what === 'mouse' || data.what === 'key')) return data.what;
  if (data.e === 'escape') return 'escape';
  return undefined;
}

export function inputDelay(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

class InputPausedError extends ComputerError {
  readonly nativeCode = 'INPUT_PAUSED';
  readonly disposition: { delivery: string; retry: string };
  constructor(safe = false) {
    super(
      'input-paused',
      'Physical input paused this action, not the whole run. Observe before continuing; never replay delivered input.'
    );
    this.disposition = {
      delivery: safe ? 'not_delivered' : 'delivered_unverified',
      retry: safe ? 'safe' : 'unsafe',
    };
  }
}

export interface SlipwingInput {
  wait(signal: AbortSignal): Promise<void>;
  hasActivity(): boolean;
  hasKeyboardActivity(): boolean;
  run<T>(
    args: string[],
    signal: AbortSignal,
    use: (signal: AbortSignal) => Promise<T>,
    options?: { rejectKeyboardActivity?: boolean }
  ): Promise<T>;
  close(): Promise<void>;
}

/** The source emits only foreign input: the official helper has already excluded agent-marked events. */
export class SlipwingInputSession implements SlipwingInput {
  private last?: number;
  private version = 0;
  private keyboardActivity = false;
  private readonly life = new AbortController();
  private readonly listeners = new Set<() => void>();
  private closing?: Promise<void>;
  constructor(
    private readonly deps: {
      now?: () => number;
      quietMs?: number;
      close?: () => Promise<void>;
      onEscape?: (error: Error) => void;
    } = {}
  ) {}
  physicalInput(kind: 'mouse' | 'key' = 'mouse'): void {
    if (this.life.signal.aborted) return;
    this.last = this.now();
    this.version++;
    if (kind === 'key') this.keyboardActivity = true;
    for (const notify of this.listeners) notify();
  }
  hasActivity(): boolean {
    return this.version > 0;
  }
  hasKeyboardActivity(): boolean {
    return this.keyboardActivity;
  }
  escape(): Error {
    const error = new ComputerError(
      'cancelled',
      'Computer control cancelled by Escape. Do not resume automatically.'
    );
    try {
      this.deps.onEscape?.(error);
    } catch {
      /* The monitor still fails closed if its owner is shutting down. */
    }
    this.fail(error);
    return error;
  }
  fail(error: unknown): void {
    if (!this.life.signal.aborted) this.life.abort(error);
  }
  async wait(signal: AbortSignal): Promise<void> {
    const combined = AbortSignal.any([signal, this.life.signal]);
    for (;;) {
      combined.throwIfAborted();
      const remaining =
        this.last === undefined ? 0 : (this.deps.quietMs ?? 3000) - (this.now() - this.last);
      if (remaining <= 0) return;
      await inputDelay(remaining, combined);
    }
  }
  async run<T>(
    args: string[],
    signal: AbortSignal,
    use: (signal: AbortSignal) => Promise<T>,
    options: { rejectKeyboardActivity?: boolean } = {}
  ): Promise<T> {
    await this.wait(signal);
    if (options.rejectKeyboardActivity && this.keyboardActivity)
      throw new ComputerError(
        'input-uncertain',
        'Keyboard activity changed the input context; no automatic suffix was sent.'
      );
    const started = this.version,
      action = new AbortController();
    const typing =
      args.includes('type') ||
      (args.includes('batch') &&
        (() => {
          try {
            const entries: unknown = JSON.parse(args[args.indexOf('batch') + 1]);
            return Array.isArray(entries) && entries.some((e) => record(e).command === 'type');
          } catch {
            return false;
          }
        })());
    const onPhysical = () => {
      if (typing && !action.signal.aborted) action.abort(new InputPausedError());
    };
    this.listeners.add(onPhysical);
    const combined = AbortSignal.any([signal, this.life.signal, action.signal]);
    try {
      const result = await use(combined);
      combined.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      this.life.signal.throwIfAborted();
      action.signal.throwIfAborted();
      const disposition = record(record(error).disposition);
      if (
        this.version !== started &&
        disposition.delivery === 'not_delivered' &&
        disposition.retry === 'safe'
      )
        throw new InputPausedError(true);
      throw error;
    } finally {
      this.listeners.delete(onPhysical);
    }
  }
  close(): Promise<void> {
    this.closing ??= (async () => {
      this.fail(
        new ComputerError(
          'input-monitor-closed',
          'The physical-input monitor is closed. No new input was sent.'
        )
      );
      await this.deps.close?.();
    })();
    return this.closing;
  }
  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

/** Owns a pinned helper, not a global host/skill. No key contents, coordinates or window text are retained. */
export async function openSlipwingInputSession(
  powershell: string,
  script: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onEscape?: (error: Error) => void
): Promise<SlipwingInput> {
  signal.throwIfAborted();
  const child = spawn(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', inputGuardScript(script)],
    { env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] }
  );
  let exited = false;
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => {
      exited = true;
      resolve();
    })
  );
  const session = new SlipwingInputSession({
    onEscape,
    close: async () => {
      if (exited) return;
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 750);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    },
  });
  const ready = Promise.withResolvers<void>();
  let buffer = '';
  let listening = false;
  const unavailable = () =>
    new ComputerError(
      'input-monitor-unavailable',
      'Slipwing physical-input detection is unavailable. No new input was sent.'
    );
  const fail = (error: unknown) => {
    session.fail(error);
    ready.reject(error);
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 256 * 1024) {
      fail(unavailable());
      child.kill();
      return;
    }
    for (;;) {
      const end = buffer.indexOf('\n');
      if (end < 0) break;
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      let packet: Record<string, unknown>;
      try {
        packet = record(JSON.parse(line));
      } catch {
        continue;
      }
      const event = inputGuardEvent(packet);
      if (event === 'ready') child.stdin.write('guard on\n');
      else if (event === 'guard-failed') {
        fail(unavailable());
      } else if (event === 'guard-ready') {
        listening = true;
        ready.resolve();
      } else if (listening && (event === 'mouse' || event === 'key')) session.physicalInput(event);
      else if (event === 'escape') ready.reject(session.escape());
      else if (packet.e === 'error') fail(unavailable());
    }
  });
  child.stdin.on('error', () => fail(unavailable()));
  child.once('error', () => fail(unavailable()));
  child.once('close', () => fail(unavailable()));
  const onAbort = () => fail(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => fail(unavailable()), 15_000);
  try {
    await ready.promise;
    signal.throwIfAborted();
    return session;
  } catch (error) {
    await session.close();
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
