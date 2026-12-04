import { randomUUID } from 'node:crypto';
import type { AxTreeNode } from '@shared/computer/axTree';
import {
  type ComputerMode,
  type DesktopWorkflowMethod,
  isDesktopWorkflowRead,
  normalizeDesktopWorkflow,
} from '@shared/computer/desktopWorkflow';
import {
  BackgroundUnavailableError,
  ComputerError,
  FrameError,
  StaleRefError,
} from '@shared/computer/errors';
import { scaleCaptureSize } from '@shared/computer/frame';
import type { ComputerCapabilities, ComputerWindowInfo } from '@shared/computer/types';
import type { CaptureBytes, DesktopBackend, InputGuard, PointerOptions } from './backend';
import { inputDelay, type SlipwingInput } from './slipwingInput';
import { record } from './slipwingProtocol';
import type { SlipwingWorkflow, SlipwingWorkflowOptions } from './slipwingWorkflow';
import { isComputerInternalWindow } from './windowSource';

type RunContext = {
  signal: AbortSignal;
  readOnly: boolean;
  mode?: ComputerMode;
  cancel?: (error: Error) => void;
};
type CommandContext = {
  signal?: AbortSignal;
  input?: string;
  timeoutMs?: number;
  mode?: ComputerMode;
  resumeTyping?: boolean;
};

export interface SlipwingDriver {
  createInputSession?(
    signal: AbortSignal,
    onEscape?: (error: Error) => void
  ): Promise<SlipwingInput>;
  workflow?(options: SlipwingWorkflowOptions): SlipwingWorkflow;
  execute(args: string[], options: CommandContext): Promise<unknown>;
  showBehind(id: string): Promise<unknown>;
  minimizeBehind(id: string): Promise<unknown>;
  withFrame<T>(png: Buffer, token: string, use: (file: string) => Promise<T>): Promise<T>;
  resize(png: Buffer, width: number, height: number): Buffer;
}

interface Window extends ComputerWindowInfo {
  minimized: boolean;
  instance?: string;
  native: Record<string, unknown>;
}

interface RefEntry {
  raw: string;
  node: AxTreeNode;
  parent?: string;
  target: string;
}

type Frame = Omit<CaptureBytes, 'pointerFrame'> & {
  window: Window;
  token: string;
  rawWidth: number;
  rawHeight: number;
};

const MAX_NODES = 1600;
const MAX_FRAMES = 8;
const NO_RECEIPT =
  'Slipwing sent the input but did not confirm the application changed. Verify with a fresh read; do not repeat automatically.';
const WINDOW_ID = /^w-[1-9]\d{0,19}$/u;
const badReply = () =>
  new ComputerError('slipwing-protocol', 'Slipwing returned invalid desktop data.');
const missing = () =>
  new ComputerError(
    'slipwing-unavailable',
    'The bundled Slipwing desktop driver is unavailable. Windows x64 is required; for development run pnpm slipwing:prepare.'
  );
const unsupported = (method: string) =>
  new ComputerError(
    'unsupported',
    `Slipwing on Windows does not support ${method}. No input was sent.`
  );
const number = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const text = (value: unknown) => (typeof value === 'string' && value.length ? value : undefined);
const words = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

function rect(value: unknown) {
  const box = record(value);
  const x = number(box.x),
    y = number(box.y),
    width = number(box.width),
    height = number(box.height);
  return x !== undefined &&
    y !== undefined &&
    width !== undefined &&
    height !== undefined &&
    width > 0 &&
    height > 0
    ? { x, y, width, height }
    : undefined;
}

function parseWindows(data: unknown): Window[] {
  if (!Array.isArray(data)) throw badReply();
  return data.flatMap((item) => {
    const win = record(item);
    const id = text(win.id);
    const pid = number(win.pid);
    if (
      !id ||
      !WINDOW_ID.test(id) ||
      !Number.isSafeInteger(pid) ||
      (win.visible === false && win.minimized !== true)
    )
      return [];
    const title = text(win.title) ?? '';
    if (isComputerInternalWindow({ id: id.slice(2), title })) return [];
    return [
      {
        id,
        pid,
        title,
        app: text(win.app_name) ?? '',
        ...(rect(win.bounds) ?? { x: 0, y: 0, width: 0, height: 0 }),
        focused: win.is_focused === true,
        minimized: win.minimized === true,
        instance: text(win.process_instance),
        native: win,
      },
    ];
  });
}

function sameOwner(a: Window, b: Window | undefined): b is Window {
  return !!a.instance && !!b && a.id === b.id && a.pid === b.pid && a.instance === b.instance;
}

function sameSize(a: Window, b: Window) {
  return a.width === b.width && a.height === b.height && a.title === b.title;
}

function qualified(snapshot: string, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const ref = value.startsWith(`@${snapshot}:`) ? value.slice(snapshot.length + 2) : value;
  return /^e[1-9]\d{0,8}$/u.test(ref) ? `@${snapshot}:${ref}` : undefined;
}

function roleOf(role: string) {
  const roles: Record<string, string> = {
    textbox: 'AXTextField',
    textfield: 'AXTextField',
    textarea: 'AXTextArea',
    group: 'AXGroup',
    generic: 'AXGenericElement',
    unknown: 'AXUnknown',
    combobox: 'AXComboBox',
    checkbox: 'AXCheckBox',
    radiobutton: 'AXRadioButton',
    statictext: 'AXStaticText',
    text: 'AXStaticText',
    menuitem: 'AXMenuItem',
  };
  return (
    roles[role] ??
    `AX${role.replace(/(^|[\s_-])(\w)/gu, (_, _separator, letter: string) => letter.toUpperCase())}`
  );
}

function sameRole(actual: string, expected: string) {
  const trim = (value: string) => value.toLowerCase().replace(/^ax|[^a-z]/gu, '');
  return trim(actual) === trim(expected);
}

function pixel(x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new FrameError('Slipwing needs finite pixel coordinates.');
  return `${Math.round(x)},${Math.round(y)}`;
}

function isForeground(opts?: PointerOptions) {
  return opts?.delivery === 'foreground';
}

function requireForeground(method: string, opts?: PointerOptions) {
  if (!isForeground(opts))
    throw new BackgroundUnavailableError(
      `Slipwing cannot ${method} in the background. No input was sent`
    );
}

function inputNote(result: unknown) {
  const data = record(result);
  const delivery = record(data.disposition ?? record(data.after_action).disposition).delivery;
  if (delivery === 'not_delivered')
    throw new ComputerError('slipwing-input-refused', 'Slipwing did not send input.');
  return delivery === 'delivered_verified' ? undefined : NO_RECEIPT;
}

class State {
  inputSessions = new Set<SlipwingInput>();
  refs = new Map<string, RefEntry>();
  frames = new Map<string, Frame>();
  tails = new Map<string, Promise<unknown>>();
  nextRef = 1;

  rememberFrame(id: string, frame: Frame) {
    this.frames.set(id, frame);
    let size = [...this.frames.values()].reduce((sum, entry) => sum + entry.png.length, 0);
    while (this.frames.size > MAX_FRAMES || size > 32 * 1024 * 1024) {
      const entry = this.frames.entries().next().value;
      if (!entry) break;
      this.frames.delete(entry[0]);
      size -= entry[1].png.length;
    }
  }
}

/** Windows desktop only. The QuickJS guest never gets an executable, shell, or raw Slipwing command. */
export class SlipwingDesktopBackend implements DesktopBackend {
  readonly stableAxRefs = false;
  readonly handlesPhysicalInput = true;
  private blocked?: ComputerError;
  private physical?: Promise<SlipwingInput>;
  private readonly fallbackSignal = new AbortController().signal;
  private foregroundTarget?: Window;

  constructor(
    private readonly load: () => SlipwingDriver | undefined,
    private readonly state = new State(),
    private readonly context?: RunContext
  ) {}

  forRun(context: RunContext) {
    return new SlipwingDesktopBackend(this.load, this.state, context);
  }

  private check() {
    this.context?.signal.throwIfAborted();
    if (this.blocked) throw this.blocked;
  }

  private driver() {
    const driver = this.load();
    if (!driver) throw missing();
    return driver;
  }

  private async invoke(args: string[], options: CommandContext = {}) {
    this.check();
    try {
      const signals = [this.context?.signal, options.signal].filter((s): s is AbortSignal => !!s);
      const signal = signals.length ? AbortSignal.any(signals) : this.fallbackSignal;
      // --headed is also the CLI permission gate for clipboard-set, which sends no HID input.
      const headed = args.includes('--headed') && !args.includes('clipboard-set');
      const windowIndex = args.indexOf('--window-id');
      const targetId = windowIndex >= 0 ? args[windowIndex + 1] : undefined;
      const expected =
        headed && targetId && WINDOW_ID.test(targetId)
          ? await this.findWindow(targetId)
          : this.foregroundTarget;
      if (headed) await this.waitForInput(expected);
      const nativeArgs =
        headed && !args.some((a) => a === '--when-idle' || a.startsWith('--when-idle='))
          ? ['--when-idle', '600', ...args]
          : args;
      const use = async (actionSignal: AbortSignal) => {
        if (headed) await this.waitForInput(expected);
        actionSignal.throwIfAborted();
        if (options.resumeTyping && (await this.inputSession()).hasKeyboardActivity())
          throw new ComputerError(
            'input-uncertain',
            'Keyboard activity changed the input context; no automatic suffix was sent.'
          );
        const result = await this.driver().execute(nativeArgs, {
          ...options,
          mode: this.context?.mode,
          signal: actionSignal,
        });
        if (headed && expected && args.includes('focus-window')) this.foregroundTarget = expected;
        return result;
      };
      return headed
        ? await (await this.inputSession()).run(args, signal, use, {
            rejectKeyboardActivity: options.resumeTyping,
          })
        : await use(signal);
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'foreground-taken') this.blocked = error;
      throw error;
    }
  }

  private inputSession(): Promise<SlipwingInput> {
    this.check();
    if (!this.physical) {
      const driver = this.driver();
      if (!driver.createInputSession)
        throw new ComputerError(
          'input-monitor-unavailable',
          'A tagged physical-input monitor is required for foreground input. No input was sent.'
        );
      this.physical = driver
        .createInputSession(this.context?.signal ?? this.fallbackSignal, (error) =>
          this.context?.cancel?.(error)
        )
        .then((session) => {
          this.state.inputSessions.add(session);
          return session;
        });
    }
    return this.physical;
  }

  private async waitForInput(expected?: Window): Promise<void> {
    const monitor = await this.inputSession();
    const signal = this.context?.signal ?? this.fallbackSignal;
    for (;;) {
      await monitor.wait(signal);
      this.check();
      if (!expected || !monitor.hasActivity()) return;
      const live = await this.findWindow(expected.id);
      if (!sameOwner(expected, live))
        throw new ComputerError(
          'target-changed',
          'The paused workflow target changed. No input was sent.'
        );
      if (live.focused) return;
      // Do not steal a different window back from the user after they took control.
      await inputDelay(100, signal);
    }
  }

  async endRun(): Promise<void> {
    const monitor = await this.physical?.catch(() => undefined);
    if (monitor) {
      try {
        await monitor.close();
      } finally {
        this.state.inputSessions.delete(monitor);
      }
    }
  }

  releaseAll(): void {
    for (const monitor of this.state.inputSessions) void monitor.close().catch(() => {});
    this.state.inputSessions.clear();
  }

  async desktopWorkflow(
    method: DesktopWorkflowMethod,
    args: unknown[],
    context: Parameters<NonNullable<DesktopBackend['desktopWorkflow']>>[2]
  ) {
    const request = normalizeDesktopWorkflow(method, args);
    if (!request) throw new ComputerError('invalid-arguments', 'Invalid desktop workflow request.');
    const mode = this.context?.mode ?? 'background';
    const readOnly = this.context?.readOnly === true;
    const keys =
      method === 'sequence' && Array.isArray(args[1])
        ? args[1].flatMap((a) =>
            typeof record(a).press === 'string' ? String(record(a).press).split('+') : []
          )
        : undefined;
    if (readOnly && !isDesktopWorkflowRead(method))
      throw new ComputerError('read-only', 'Desktop workflow input was not sent.');
    const use = async (expected?: Window) => {
      const driver = this.driver();
      if (!driver.workflow) throw missing();
      const workflow = driver.workflow({
        mode,
        readOnly,
        allowFinal: context.allowFinal,
        waitForInput: () => this.waitForInput(expected),
        typingResumeSafe: async () => !(await this.inputSession()).hasKeyboardActivity(),
        call: async (nativeArgs, options) => {
          this.check();
          const headed = nativeArgs.includes('--headed');
          const read = [
            'list-windows',
            'list-apps',
            'snapshot',
            'get',
            'screenshot',
            'ocr',
          ].includes(nativeArgs[0]);
          if (!read) {
            if (readOnly)
              throw new ComputerError('read-only', 'Desktop workflow input was not sent.');
            if (headed && mode === 'background')
              throw new ComputerError(
                'input-not-allowed',
                'INPUT_NOT_ALLOWED: real input needs an explicitly authorized mode. No input was sent.'
              );
            await context.beforeInput();
            if (expected && !sameOwner(expected, await this.findWindow(expected.id)))
              throw new ComputerError(
                'target-changed',
                'The workflow target process changed. No input was sent.'
              );
          }
          // Start the hook and wait before synthetic Escape temporarily unregisters the host hotkey.
          if (headed) await this.waitForInput(expected);
          const invoke = async () => {
            if (headed) await this.waitForInput(expected);
            if (headed && expected && !nativeArgs.includes('focus-window')) {
              await this.raise(expected.id, context.guard);
              const live = await this.findWindow(expected.id);
              if (!sameOwner(expected, live) || !live.focused)
                throw new ComputerError(
                  'foreground-unavailable',
                  'The workflow target could not take the foreground. No input was sent.'
                );
              await context.beforeInput();
            }
            return this.invoke(nativeArgs, {
              input: options?.input,
              timeoutMs: options?.timeout,
              signal: options?.signal,
              resumeTyping: options?.resumeTyping,
            });
          };
          try {
            return headed ? await context.withInput(invoke, keys) : await invoke();
          } catch (error) {
            const data = record(error);
            if (typeof data.nativeCode === 'string')
              throw Object.assign(
                new Error(error instanceof Error ? error.message : 'Slipwing failed'),
                { code: data.nativeCode, disposition: data.disposition }
              );
            throw error;
          }
        },
      });
      return workflow.invoke(method, request.args);
    };
    return !['apps', 'launch'].includes(method) && !readOnly
      ? this.withWindow(String(args[0]), use)
      : use();
  }

  async capabilities(): Promise<ComputerCapabilities> {
    const available = Boolean(this.load());
    return {
      platform: 'win32',
      capture: available,
      input: available,
      ax: available,
      backgroundInput: available,
      clipboard: available,
      capturePermission: available ? 'granted' : 'unsupported',
      inputPermission: available ? 'granted' : 'unsupported',
      axPermission: available ? 'granted' : 'unsupported',
      detail: available
        ? 'Slipwing 0.5.0 desktop: UI Automation and supported window input work in the background; keys and screen gestures require explicit foreground delivery.'
        : missing().message,
    };
  }

  private async nativeWindows() {
    return parseWindows(await this.invoke(['list-windows']));
  }

  async windows(): Promise<ComputerWindowInfo[]> {
    return (await this.nativeWindows()).map(
      ({ native: _native, instance: _instance, ...win }) => win
    );
  }

  private async nativeDisplays() {
    const data = await this.invoke(['list-displays']);
    if (!Array.isArray(data)) throw badReply();
    return data.map((item) => {
      const display = record(item),
        bounds = rect(display.bounds),
        id = text(display.id);
      if (!bounds || !id) throw badReply();
      return {
        id,
        ...bounds,
        scaleFactor: number(display.scale) ?? 1,
        primary: display.is_primary === true,
      };
    });
  }

  async displays() {
    return (await this.nativeDisplays()).map(({ primary: _primary, ...display }) => display);
  }

  private windowId(id: string) {
    if (!WINDOW_ID.test(id))
      throw new ComputerError(
        'window-not-found',
        'Choose a Slipwing window from desktop.windows().'
      );
    return id;
  }

  private async findWindow(id: string) {
    this.windowId(id);
    const win = (await this.nativeWindows()).find((entry) => entry.id === id);
    if (!win?.instance)
      throw new ComputerError(
        'window-not-found',
        'The target window has closed or its process cannot be identified.'
      );
    return win;
  }

  private async minimizeRestored(driver: SlipwingDriver, initial: Window) {
    // Independent of the run's aborted signal, but still awaited under the window lease.
    const data = await driver.execute(['list-windows'], { timeoutMs: 4_000 });
    const live = parseWindows(data).find((entry) => entry.id === initial.id);
    if (!sameOwner(initial, live) || live.focused || live.minimized) return;
    const result = record(await driver.minimizeBehind(initial.id));
    const outcomes = Array.isArray(result.windows) ? result.windows.map(record) : [];
    if (
      !outcomes.some(
        ({ hwnd, state }) =>
          String(hwnd) === initial.id.slice(2) &&
          (state === 'minimized' || state === 'in_front' || state === 'gone')
      )
    ) {
      throw new ComputerError(
        'slipwing-cleanup',
        'The window did not report a safe cleanup state.'
      );
    }
  }

  /** Own only the restoration we did; never minimize a different process or the user's front window. */
  private async withWindow<T>(id: string, use: (window: Window) => Promise<T>): Promise<T> {
    const key = this.windowId(id);
    const task = (this.state.tails.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const initial = await this.findWindow(id);
        if (!initial.minimized) return use(initial);
        if (this.context?.readOnly)
          throw new ComputerError(
            'read-only',
            'A read-only run cannot restore a minimized window for a screenshot; try win.ax().'
          );
        const driver = this.driver();
        let restoreAttempted = false;
        let succeeded = false;
        try {
          this.check();
          restoreAttempted = true;
          // Do not cancel the helper between restoring the window and reporting ownership.
          const shown = record(await driver.showBehind(id));
          if (shown.state === 'open' || shown.state === 'gone') restoreAttempted = false;
          if (shown.foreground_kept !== true) {
            this.blocked = new ComputerError(
              'foreground-taken',
              'Slipwing could not keep the foreground while restoring the target. Stop and ask the user. No input was sent.'
            );
            throw this.blocked;
          }
          const live = await this.findWindow(id);
          if (
            !sameOwner(initial, live) ||
            live.minimized ||
            !['open', 'restored'].includes(String(shown.state))
          ) {
            throw new ComputerError(
              'target-changed',
              'Slipwing could not restore the same window in the background. No input was sent.'
            );
          }
          const result = await use(live);
          succeeded = true;
          return result;
        } finally {
          if (restoreAttempted) {
            await this.minimizeRestored(driver, initial).catch(() => {
              const cleanup = new ComputerError(
                'slipwing-cleanup',
                'Slipwing could not verify that the window was minimized again. Check the window; do not repeat the previous action.'
              );
              this.blocked ??= cleanup;
              if (succeeded) throw cleanup;
              // Preserve the earlier failure or cancellation. Do not include session or window text.
              console.warn('[computer] Slipwing could not verify minimized-window cleanup');
            });
          }
        }
      });
    this.state.tails.set(key, task);
    try {
      return await task;
    } finally {
      if (this.state.tails.get(key) === task) this.state.tails.delete(key);
    }
  }

  private async image(args: string[]) {
    const img = record(await this.invoke(args));
    const width = number(img.width),
      height = number(img.height),
      data = text(img.data);
    if (
      !width ||
      !height ||
      img.format !== 'png' ||
      !data ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1 ||
      width * height > 96_000_000
    )
      throw badReply();
    const png = Buffer.from(data, 'base64');
    if (
      png.length < 33 ||
      png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      png.readUInt32BE(16) !== width ||
      png.readUInt32BE(20) !== height
    )
      throw badReply();
    return { png, width, height, scale: number(img.scale_factor) ?? 1 };
  }

  async capture(target: string, maxWidth: number, maxHeight: number): Promise<CaptureBytes> {
    if (target === 'desktop') {
      const displays = await this.nativeDisplays();
      const index = Math.max(
        0,
        displays.findIndex((entry) => entry.primary)
      );
      const display = displays[index];
      if (!display) throw badReply();
      const shot = await this.image(['screenshot', '--screen', String(index)]);
      const size = scaleCaptureSize(shot.width, shot.height, maxWidth, maxHeight);
      return {
        target,
        ...size,
        originX: display.x,
        originY: display.y,
        sourceWidth: display.width,
        sourceHeight: display.height,
        png: this.driver().resize(shot.png, size.width, size.height),
      };
    }
    return this.withWindow(target, async (before) => {
      const shot = await this.image(['screenshot', '--window-id', target]);
      const win = await this.findWindow(target);
      if (
        !sameOwner(before, win) ||
        !sameSize(before, win) ||
        win.minimized ||
        win.width <= 0 ||
        win.height <= 0
      ) {
        throw new FrameError(
          'The window changed during the Slipwing capture. Screenshot it again.'
        );
      }
      const size = scaleCaptureSize(shot.width, shot.height, maxWidth, maxHeight);
      const handle = randomUUID();
      const geometry = {
        ...size,
        target,
        originX: win.x,
        originY: win.y,
        sourceWidth: win.width,
        sourceHeight: win.height,
      };
      // Slipwing authenticates the original frame (including pixels near the click), not our resized preview.
      const token = Buffer.from(
        JSON.stringify({
          window: win.native,
          width: shot.width,
          height: shot.height,
          scale: shot.scale,
        })
      ).toString('base64url');
      this.state.rememberFrame(handle, {
        ...geometry,
        png: shot.png,
        window: win,
        token,
        rawWidth: shot.width,
        rawHeight: shot.height,
      });
      return {
        ...geometry,
        png: this.driver().resize(shot.png, size.width, size.height),
        pointerFrame: handle,
      };
    });
  }

  private frame(target: string, opts?: PointerOptions) {
    const frame = this.state.frames.get(opts?.pointerFrame ?? '');
    if (!frame || frame.target !== target)
      throw new FrameError(
        'Screenshot this window again before using Slipwing coordinates. No input was sent.'
      );
    return frame;
  }

  private onFrame(frame: Frame, x: number, y: number) {
    const rx = Math.floor(((x - frame.originX) * frame.rawWidth) / frame.sourceWidth);
    const ry = Math.floor(((y - frame.originY) * frame.rawHeight) / frame.sourceHeight);
    if (rx < 0 || ry < 0 || rx >= frame.rawWidth || ry >= frame.rawHeight)
      throw new FrameError('The point is outside the observed window. No input was sent.');
    return pixel(rx, ry);
  }

  private async frameCommand(
    target: string,
    frame: Frame,
    opts: PointerOptions | undefined,
    args: (image: string) => string[]
  ) {
    return this.withWindow(target, async (win) => {
      if (!sameOwner(frame.window, win) || !sameSize(frame.window, win))
        throw new FrameError('The observed window changed. No input was sent; screenshot again.');
      return this.driver().withFrame(frame.png, frame.token, async (file) => {
        await opts?.guard?.check();
        return this.invoke(args(file));
      });
    });
  }

  async click(target: string, x: number, y: number, opts?: PointerOptions) {
    const headed = isForeground(opts);
    const clickArgs = [
      `--button=${opts?.button ?? 'left'}`,
      `--count=${opts?.count ?? 1}`,
      ...(opts?.modifiers ?? []).map((key) => `--modifiers=${key}`),
    ];
    let result: unknown;
    if (target === 'desktop') {
      requireForeground('click the entire desktop', opts);
      await opts?.guard?.check();
      result = await this.invoke(['--headed', 'mouse-click', `--xy=${pixel(x, y)}`, ...clickArgs]);
    } else {
      const frame = this.frame(target, opts);
      const point = this.onFrame(frame, x, y);
      result = await this.frameCommand(target, frame, opts, (file) => [
        ...(headed ? ['--headed'] : []),
        'mouse-click',
        '--frame',
        file,
        `--xy=${point}`,
        ...(headed ? [] : ['--post']),
        ...clickArgs,
      ]);
    }
    return { via: headed ? ('hid' as const) : ('synthetic' as const), note: inputNote(result) };
  }

  async move(target: string, x: number, y: number, opts?: PointerOptions) {
    requireForeground('move the physical pointer', opts);
    if (target === 'desktop') {
      await opts?.guard?.check();
      await this.invoke(['--headed', 'mouse-move', `--xy=${pixel(x, y)}`]);
      return;
    }
    const frame = this.frame(target, opts);
    const point = this.onFrame(frame, x, y);
    await this.frameCommand(target, frame, opts, (file) => [
      '--headed',
      'mouse-move',
      '--frame',
      file,
      `--xy=${point}`,
    ]);
  }

  async drag(target: string, points: Array<{ x: number; y: number }>, opts?: PointerOptions) {
    requireForeground('drag the pointer', opts);
    if (target === 'desktop' || points.length !== 2)
      throw unsupported('desktop-wide or multi-point drag; use two points in one window');
    const frame = this.frame(target, opts);
    const [from, to] = points.map(({ x, y }) => this.onFrame(frame, x, y));
    await this.frameCommand(target, frame, opts, (file) => [
      '--headed',
      'drag',
      '--from-frame',
      file,
      '--to-frame',
      file,
      `--from-xy=${from}`,
      `--to-xy=${to}`,
    ]);
  }

  async scroll(
    target: string,
    x: number,
    y: number,
    dx: number,
    dy: number,
    opts?: PointerOptions
  ) {
    requireForeground('scroll by screen coordinates', opts);
    if (target !== 'desktop') {
      const frame = this.frame(target, opts);
      this.onFrame(frame, x, y);
      const win = await this.findWindow(target);
      if (
        !sameOwner(frame.window, win) ||
        !sameSize(frame.window, win) ||
        !win.focused ||
        win.x !== frame.originX ||
        win.y !== frame.originY
      )
        throw new FrameError('The target moved, lost focus, or changed. No input was sent.');
    }
    await opts?.guard?.check();
    const notches = (n: number) =>
      n === 0 ? 0 : Math.sign(n) * Math.max(1, Math.round(Math.abs(n) / 120));
    await this.invoke([
      '--headed',
      'mouse-wheel',
      `--x=${Math.round(x)}`,
      `--y=${Math.round(y)}`,
      `--dx=${notches(dx)}`,
      `--dy=${notches(dy)}`,
    ]);
  }

  private async foregroundWindow(target: string) {
    const win =
      target === 'desktop'
        ? (await this.nativeWindows()).find((candidate) => candidate.focused)
        : await this.findWindow(target);
    if (!win?.focused || !win.instance)
      throw new ComputerError(
        'target-changed',
        'The intended window is not frontmost. No input was sent.'
      );
    return win.id;
  }

  async typeText(target: string, value: string, opts?: PointerOptions) {
    const headed = isForeground(opts);
    if (!headed && /[\r\n]/u.test(value))
      throw new BackgroundUnavailableError(
        'Slipwing does not post line breaks in the background; use el.setValue() instead. No input was sent'
      );
    if (Buffer.byteLength(value, 'utf8') > 10_000)
      throw unsupported('typing more than 10,000 UTF-8 bytes in one action');
    const type = async (id: string) => {
      await opts?.guard?.check();
      return this.invoke(
        [
          ...(headed ? ['--headed'] : []),
          'type',
          '--window-id',
          id,
          ...(headed ? (/[\r\n]/u.test(value) ? ['--entry-mode', 'multiline'] : []) : ['--post']),
          '--stdin',
        ],
        { input: value }
      );
    };
    const result = headed
      ? await type(await this.foregroundWindow(target))
      : await this.withWindow(target, (win) => type(win.id));
    return { note: inputNote(result) };
  }

  async keyChord(target: string, keys: string[], opts?: PointerOptions) {
    requireForeground('press physical keys', opts);
    if (!keys.length || keys.some((key) => !/^[\p{L}\p{N} _-]{1,24}$/u.test(key)))
      throw unsupported('this key chord');
    const win = await this.foregroundWindow(target);
    await opts?.guard?.check();
    const chord = keys.map((key) => (/^(cmd|command)$/iu.test(key) ? 'ctrl' : key)).join('+');
    return {
      note: inputNote(await this.invoke(['--headed', 'press', '--window-id', win, '--', chord])),
    };
  }

  async raise(target: string, guard?: InputGuard) {
    const win = await this.findWindow(target);
    if (win.focused) return;
    await guard?.check();
    await this.invoke(['--headed', 'focus-window', '--window-id', target]);
  }

  async launchApp(name: string, opts?: { pane?: string }) {
    if (!name.trim() || /^-|[:\\/\0\r\n]/u.test(name) || opts?.pane)
      throw unsupported('launching arbitrary paths or Settings panes');
    await this.invoke(['launch', '--', name], { timeoutMs: 30_000 });
  }

  async axSnapshot(
    target: string,
    opts?: { maxDepth?: number; all?: boolean }
  ): Promise<AxTreeNode[]> {
    const id =
      target === 'desktop'
        ? (await this.nativeWindows()).find((win) => win.focused)?.id
        : this.windowId(target);
    if (!id) return [];
    const depth = Math.max(1, Math.min(50, Math.trunc(opts?.maxDepth ?? (opts?.all ? 30 : 16))));
    const snap = record(
      await this.invoke([
        'snapshot',
        '--window-id',
        id,
        '--include-bounds',
        '--max-depth',
        String(depth),
      ])
    );
    const snapshot = text(snap.snapshot_id);
    if (!snapshot || !/^[\da-z_-]{1,64}$/iu.test(snapshot)) throw badReply();
    let seen = 0;
    const convert = (raw: unknown, parent?: string): AxTreeNode[] => {
      if (++seen > MAX_NODES) return [];
      const source = record(raw);
      const rawRef = qualified(snapshot, source.ref_id);
      const ref = rawRef ? `e${this.state.nextRef++}` : undefined;
      const children = Array.isArray(source.children)
        ? source.children.flatMap((child) => convert(child, ref ?? parent))
        : [];
      const states = words(source.states);
      const node: AxTreeNode = {
        ref: ref ?? '',
        role: roleOf(text(source.role) ?? 'unknown'),
        title: text(source.name),
        value: text(source.value),
        description: text(source.description),
        bounds: rect(source.bounds),
        focused: states.includes('focused'),
        enabled: !states.includes('disabled'),
        actions: words(source.available_actions),
        children,
      };
      if (ref && rawRef) this.state.refs.set(ref, { raw: rawRef, target: id, node, parent });
      return [node];
    };
    const nodes = convert(snap.tree);
    while (this.state.refs.size > MAX_NODES * 3) {
      const key = this.state.refs.keys().next().value;
      if (key) this.state.refs.delete(key);
      else break;
    }
    return nodes;
  }

  private findNodes(nodes: AxTreeNode[], test: (node: AxTreeNode) => boolean, limit: number) {
    const found: AxTreeNode[] = [];
    const visit = (node: AxTreeNode) => {
      if (found.length >= limit) return;
      if (test(node)) found.push(node);
      node.children?.forEach(visit);
    };
    nodes.forEach(visit);
    return found;
  }

  async axQuery(
    target: string,
    query: { role?: string; title?: string; value?: string; description?: string; limit?: number }
  ) {
    const includes = (value: string | undefined, needle?: string) =>
      !needle || !!value?.toLowerCase().includes(needle.toLowerCase());
    return this.findNodes(
      await this.axSnapshot(target, { all: true }),
      (node) =>
        (!query.role || sameRole(node.role, query.role)) &&
        includes(node.title, query.title) &&
        includes(node.value, query.value) &&
        (!query.description ||
          includes(node.description, query.description) ||
          includes(node.title, query.description)),
      Math.max(1, Math.min(100, query.limit ?? 40))
    );
  }

  private ref(ref: string) {
    const entry = this.state.refs.get(ref);
    if (!entry) throw new StaleRefError(ref);
    return entry;
  }

  targetForRef(ref: string) {
    return this.ref(ref).target;
  }

  async axNode(ref: string) {
    const entry = this.ref(ref);
    const get = async (property: string) =>
      record(await this.invoke(['get', entry.raw, '--property', property])).value;
    const [title, value, states, bounds] = await Promise.all([
      get('title'),
      get('value'),
      get('states'),
      get('bounds'),
    ]);
    return {
      ...entry.node,
      title: text(title),
      value: text(value),
      focused: words(states).includes('focused'),
      enabled: !words(states).includes('disabled'),
      bounds: rect(bounds),
    };
  }

  async axAttributes(ref: string): Promise<Array<[string, string]>> {
    const node = await this.axNode(ref);
    return Object.entries({
      AXRole: node.role,
      AXTitle: node.title,
      AXValue: node.value,
      AXDescription: node.description,
    }).flatMap(([key, val]) => (val === undefined ? [] : [[key, val]]));
  }

  async axChildren(ref: string) {
    return (await this.axNode(ref)).children ?? [];
  }

  async axParent(ref: string) {
    const { parent } = this.ref(ref);
    return parent ? this.axNode(parent) : null;
  }

  async axElementAt(): Promise<never> {
    throw unsupported('per-point UI Automation hit testing; use win.find() or a screenshot');
  }

  async axFocused() {
    return (
      this.findNodes(
        await this.axSnapshot('desktop', { all: true }),
        (node) => node.focused === true,
        100
      ).at(-1) ?? null
    );
  }

  private axAction(
    ref: string,
    command: 'click' | 'set-value',
    guard?: InputGuard,
    value?: string
  ) {
    const { raw, target } = this.ref(ref);
    return this.withWindow(target, async () => {
      await guard?.check();
      return this.invoke([command, raw, ...(value === undefined ? [] : ['--stdin'])], {
        input: value,
      });
    });
  }

  async axClick(ref: string, opts?: PointerOptions) {
    const note = inputNote(await this.axAction(ref, 'click', opts?.guard));
    if (note) throw new ComputerError('slipwing-unconfirmed', note);
  }

  async axPerform(ref: string, action: string, guard?: InputGuard) {
    if (!/^(axpress|press|click|invoke)$/iu.test(action))
      throw unsupported('this UI Automation action');
    await this.axClick(ref, { guard });
  }

  async axSetValue(ref: string, value: string, guard?: InputGuard) {
    if (Buffer.byteLength(value) > 128 * 1024)
      throw unsupported('a UI Automation value above 128 KiB');
    // Reacquire the element and read .value without sending the write again.
    const result = await this.axAction(ref, 'set-value', guard, value);
    const note = inputNote(result);
    if (note) throw new ComputerError('slipwing-unconfirmed', note);
  }

  async axFocus() {
    throw unsupported('background UI Automation focus changes');
  }

  async clipboardRead(): Promise<string> {
    const data = record(await this.invoke(['clipboard-get', '--format', 'text']));
    if (data.type !== 'text') throw badReply();
    if (data.found === false) return '';
    if (typeof data.text !== 'string') throw badReply();
    return data.text;
  }

  async clipboardWrite(value: string): Promise<void> {
    if (Buffer.byteLength(value) > 128 * 1024) throw unsupported('clipboard text above 128 KiB');
    // The upstream CLI gates writes to the global clipboard with --headed; this
    // command does not focus a window or move the pointer. Guest approval still applies.
    inputNote(await this.invoke(['--headed', 'clipboard-set', '--stdin'], { input: value }));
  }
}
