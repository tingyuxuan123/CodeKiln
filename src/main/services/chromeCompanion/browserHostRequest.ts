import type { BrowserActInterruption } from '@shared/browser/actionReceipt';
import type { CompanionBrowserMethod } from '@shared/chromeCompanion/protocol';
import type { CompanionBrowserTransport } from './browserHost';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** One cancellation/dispatch boundary for a tool call, including every step of browser_act. */
export class BrowserRequest {
  tabId?: number;
  completed = 0;
  step: BrowserActInterruption['step'] = null;
  private readonly controller = new AbortController();
  readonly signal: AbortSignal;

  constructor(
    readonly sessionId: string,
    private readonly transport: CompanionBrowserTransport,
    private readonly options?: { guard?: () => void; signal?: AbortSignal },
    private readonly deadline?: number
  ) {
    this.signal = options?.signal
      ? AbortSignal.any([options.signal, this.controller.signal])
      : this.controller.signal;
  }

  abort(reason: string): void {
    this.controller.abort(new Error(reason));
  }

  guard(): void {
    this.options?.guard?.();
    if (this.deadline !== undefined && Date.now() >= this.deadline)
      this.abort('browser_act time budget exceeded');
    if (this.signal.aborted) {
      throw this.signal.reason instanceof Error
        ? this.signal.reason
        : new Error('Browser action aborted');
    }
    if (!this.transport.isConnected()) throw new Error('Chrome 伴生扩展未连接。');
  }

  interruption(error: unknown): BrowserActInterruption {
    return {
      kind: 'browser_act_interrupted',
      completed: this.completed,
      step: this.step,
      ...(this.tabId !== undefined ? { tabId: String(this.tabId) } : {}),
      error: `${error instanceof Error ? error.message : String(error)} Do not replay completed or possibly dispatched steps.`,
    };
  }

  /** The transport receives the signal; also stop waiting if it cannot settle after disconnect. */
  async call(
    method: CompanionBrowserMethod,
    params: Record<string, unknown>,
    dispatch = false
  ): Promise<unknown> {
    this.guard();
    const { signal } = this;
    const cancelled = Promise.withResolvers<never>();
    const onAbort = () => cancelled.reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      if (dispatch && this.step) this.step.delivery = 'possibly-dispatched';
      const pending = this.transport.callBrowser(method, params, signal);
      const value = await Promise.race([pending, cancelled.promise]);
      this.guard();
      return value;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async overlay(params: Record<string, unknown>): Promise<void> {
    try {
      await this.call('overlay.update', { tabId: this.tabId, active: true, ...params });
    } catch {
      // Visual feedback is best effort, but loss of the caller's lease is not.
      this.guard();
    }
  }

  cdp(method: string, params: Record<string, unknown>, dispatch = false): Promise<unknown> {
    return this.call('cdp', { tabId: this.tabId, method, params }, dispatch);
  }

  async evaluate(expression: string, dispatch = false): Promise<unknown> {
    const raw = await this.cdp(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      dispatch
    );
    if (!isRecord(raw) || raw.exceptionDetails || !isRecord(raw.result)) {
      throw new Error('Chrome page script execution failed');
    }
    return raw.result.value;
  }

  async delay(ms: number): Promise<void> {
    this.guard();
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.signal.addEventListener('abort', done, { once: true });
    });
    this.guard();
  }
}
