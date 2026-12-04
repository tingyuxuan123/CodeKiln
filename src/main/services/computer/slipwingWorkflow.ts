import {
  type ComputerMode,
  type DesktopWorkflowMethod,
  type DesktopWorkflowResult,
  normalizeDesktopWorkflow,
} from '@shared/computer/desktopWorkflow';
import { remainingTypedText } from './slipwingInput';
import { record } from './slipwingProtocol';

export interface WorkflowNativeOptions {
  input?: string;
  timeout?: number;
  signal?: AbortSignal;
  /** Trusted bridge-only marker, never taken from model arguments. */
  resumeTyping?: boolean;
}
export interface SlipwingWorkflowOptions {
  mode: ComputerMode;
  allowFinal: boolean;
  readOnly?: boolean;
  call(args: string[], options?: WorkflowNativeOptions): Promise<unknown>;
  waitForInput?(): Promise<void>;
  typingResumeSafe?(): Promise<boolean>;
}
export interface SlipwingWorkflow {
  invoke(method: DesktopWorkflowMethod, args: unknown[]): Promise<DesktopWorkflowResult>;
}
export interface WorkflowEngineOptions {
  call: SlipwingWorkflowOptions['call'];
  step(name: string, target: unknown, use: () => Promise<unknown>): Promise<unknown>;
  warn(text: string): void;
  note(text?: string): void;
  pace(): string | undefined;
  typos(): boolean;
  inputAllowed(): boolean;
  picture(options: Record<string, unknown>): unknown;
  behind: { show(id: string): Promise<unknown>; hide(ids: string[]): Promise<unknown> };
}
export interface SlipwingWorkflowModules {
  createDesktop(options: WorkflowEngineOptions): {
    desktop: Record<string, (...args: unknown[]) => Promise<unknown>>;
    release(): Promise<void>;
  };
  createPicture(options: Record<string, unknown>): unknown;
  finalWord(target: unknown, words: string[]): unknown;
  words: string[];
  dir: string;
}
export function createSlipwingWorkflow(
  modules: SlipwingWorkflowModules,
  options: SlipwingWorkflowOptions
): SlipwingWorkflow {
  return {
    async invoke(method, args) {
      const request = normalizeDesktopWorkflow(method, args);
      if (!request) throw new Error('Invalid desktop workflow request');
      const last = args.at(-1);
      const marked =
        last && typeof last === 'object' && 'final' in last && typeof last.final === 'string';
      const finals =
        method === 'sequence' && Array.isArray(args[1])
          ? args[1].flatMap((a) => (a && typeof a === 'object' && 'click' in a ? [a.click] : []))
          : method === 'click'
            ? [args[1]]
            : [];
      if (
        !options.allowFinal &&
        (marked || finals.some((name) => modules.finalWord(name, modules.words)))
      ) {
        throw new Error(
          'FINAL_NOT_ALLOWED: this irreversible step was not authorized for this request. Nothing was sent.'
        );
      }
      const steps: string[] = [],
        warnings: string[] = [];
      let notes: string[] = [];
      let resumingTyping = false;
      const owner = ['apps', 'launch'].includes(method) ? undefined : String(args[0]);
      const refs = new Map<string, { window: string; name: string }>();
      const pictures = new Map<string, unknown[]>();
      const flag = (argv: string[], name: string) => {
        const direct = argv.find((arg) => arg.startsWith(`${name}=`));
        const index = argv.indexOf(name);
        return direct ? direct.slice(name.length + 1) : index < 0 ? undefined : argv[index + 1];
      };
      const refuseFinal = (name: unknown) => {
        if (!options.allowFinal && modules.finalWord(name, modules.words))
          throw Object.assign(
            new Error(
              'FINAL_NOT_ALLOWED: the resolved control or picture target is an unauthorized final step. Nothing was sent.'
            ),
            { code: 'FINAL_NOT_ALLOWED', disposition: { delivery: 'not_delivered', retry: 'safe' } }
          );
      };
      const checkRef = (ref: string, click: boolean) => {
        const hit = refs.get(ref);
        if (!owner || !hit || hit.window !== owner)
          throw new Error(
            'The resolved native ref is not bound to this workflow window. No input was sent.'
          );
        if (click) refuseFinal(hit.name);
      };
      const call: SlipwingWorkflowOptions['call'] = async (argv, nativeOptions) => {
        const command = argv.find((arg) =>
          [
            'snapshot',
            'get',
            'click',
            'set-value',
            'type',
            'focus',
            'drop-files',
            'batch',
            'mouse-click',
            'list-windows',
            'list-apps',
            'launch',
            'screenshot',
            'ocr',
            'mouse-wheel',
            'focus-window',
          ].includes(arg)
        );
        if (owner && argv.includes('--window-id') && flag(argv, '--window-id') !== owner)
          throw new Error(
            'Native operation targets a different workflow window. No input was sent.'
          );
        for (const ref of argv.filter((a) => /^@\w+:e\d+$/u.test(a)))
          checkRef(ref, command === 'click');
        if (command === 'batch') {
          const entries: unknown = JSON.parse(argv[argv.indexOf('batch') + 1]);
          if (!Array.isArray(entries)) throw new Error('Invalid native desktop sequence');
          for (const raw of entries) {
            const entry = record(raw),
              params = record(entry.args);
            if (typeof params.ref_id === 'string')
              checkRef(params.ref_id, entry.command === 'click');
            if (params.window_id !== undefined && params.window_id !== owner)
              throw new Error('Sequence targets a different workflow window. No input was sent.');
          }
        }
        if (command === 'mouse-click' && !options.allowFinal) {
          const file = flag(argv, '--frame'),
            xy = flag(argv, '--xy')?.split(',').map(Number);
          if (file && xy?.length === 2) {
            const at = (pictures.get(file) ?? []).filter((raw) => {
              const box = record(record(raw).bounds);
              return (
                [box.x, box.y, box.width, box.height].every(
                  (n) => typeof n === 'number' && Number.isFinite(n)
                ) &&
                xy[0] >= Number(box.x) &&
                xy[1] >= Number(box.y) &&
                xy[0] <= Number(box.x) + Number(box.width) &&
                xy[1] <= Number(box.y) + Number(box.height)
              );
            });
            if (method === 'click' && !at.length)
              throw new Error(
                'FINAL_NOT_ALLOWED: cannot identify the picture click target. Nothing was sent.'
              );
            for (const hit of at) refuseFinal(record(hit).text);
          }
        }
        const result = await options.call(
          argv,
          resumingTyping && command === 'type'
            ? { ...nativeOptions, resumeTyping: true }
            : nativeOptions
        );
        if (command === 'snapshot') {
          const data = record(result),
            id = flag(argv, '--window-id');
          if (
            !id ||
            (owner && id !== owner) ||
            (record(data.window).id !== undefined && record(data.window).id !== id)
          )
            throw new Error('Snapshot does not belong to the workflow window');
          const visit = (raw: unknown, depth = 0) => {
            if (depth > 60 || refs.size >= 6400) return;
            const node = record(raw);
            if (typeof node.ref_id === 'string') {
              const ref = node.ref_id.startsWith('@')
                ? node.ref_id
                : `@${data.snapshot_id}:${node.ref_id}`;
              refs.set(ref, { window: id, name: typeof node.name === 'string' ? node.name : '' });
            }
            if (Array.isArray(node.children))
              for (const child of node.children) visit(child, depth + 1);
          };
          refs.clear();
          visit(data.tree);
        } else if (command === 'ocr') {
          const data = record(result),
            file = flag(argv, '--image');
          if (file)
            pictures.set(file, [
              ...(Array.isArray(data.lines) ? data.lines : []),
              ...(Array.isArray(data.matches) ? data.matches : []),
            ]);
        }
        return result;
      };
      const engine = modules.createDesktop({
        call,
        step: async (name, _target, use) => {
          const start = Date.now();
          notes = [];
          try {
            return await use();
          } finally {
            if (steps.length < 100)
              steps.push(
                `${name} ${Date.now() - start}ms${notes.length ? `: ${notes.join('; ')}` : ''}`
              );
          }
        },
        warn: (text) => {
          if (warnings.length < 100) warnings.push(String(text).slice(0, 2000));
        },
        note: (text) => {
          if (text && notes.length < 20) notes.push(String(text).slice(0, 1000));
        },
        pace: () => (options.mode === 'watch' || options.mode === 'record' ? 'natural' : undefined),
        typos: () => false,
        inputAllowed: () => options.mode !== 'background',
        picture: (config) => modules.createPicture({ ...config, dir: modules.dir }),
        // The CodeKiln backend owns restoration and cleanup under its window lease.
        // Never let the upstream helper spawn another restore process independently.
        behind: {
          show: async (id) => {
            const list = await options.call(['list-windows']);
            const win = Array.isArray(list) ? list.find((w) => w?.id === id) : undefined;
            if (!win || win.minimized)
              throw new Error(
                options.readOnly
                  ? 'read-only: cannot restore a minimized window for picture text'
                  : 'The window changed during the desktop workflow; no new input was sent.'
              );
            return { state: 'open', foreground_kept: true };
          },
          hide: async () => ({ windows: [] }),
        },
      });
      try {
        if (!Object.hasOwn(engine.desktop, method) || typeof engine.desktop[method] !== 'function')
          throw new Error('Bundled desktop helper is missing');
        let current = [...args];
        let before =
          method === 'type'
            ? await engine.desktop.value(args[0], args[1], { picture: false })
            : undefined;
        for (;;) {
          try {
            const value = await engine.desktop[method](...current);
            return { value, steps, warnings };
          } catch (error) {
            const failure = record(error),
              disposition = record(failure.disposition);
            if (failure.code !== 'INPUT_PAUSED' || !options.waitForInput) throw error;
            const safe = disposition.delivery === 'not_delivered' && disposition.retry === 'safe';
            if (method !== 'type' && !safe) throw error;
            warnings.push(
              'Physical input paused the action. Waiting for idle; delivered input is not replayed.'
            );
            await options.waitForInput();
            if (method === 'type') {
              if (options.typingResumeSafe && !(await options.typingResumeSafe()))
                throw new Error(
                  'Keyboard activity changed the input context; delivery is uncertain. No text was cleared or resent.'
                );
              const after = await engine.desktop.value(args[0], args[1], { picture: false });
              const confirmed = await engine.desktop.value(args[0], args[1], { picture: false });
              if (confirmed !== after)
                throw new Error(
                  'The input is still changing; delivery is uncertain. No text was cleared or resent.'
                );
              const remaining =
                typeof before === 'string' && typeof after === 'string'
                  ? remainingTypedText(
                      before,
                      after,
                      String(current[2]),
                      record(current[3]).at as string | undefined
                    )
                  : null;
              if (remaining === null)
                throw new Error(
                  'The input content changed or delivery is uncertain. No text was cleared, rolled back or resent; inspect the field before continuing.'
                );
              if (remaining === '') return { value: true, steps, warnings };
              before = after;
              resumingTyping = true;
              current = [args[0], args[1], remaining, { ...record(current[3]), at: 'end' }];
            } else {
              // Only a native not-delivered/safe receipt permits retry, after a fresh observation.
              await engine.desktop.read(args[0], { all: true, picture: false });
            }
          }
        }
      } finally {
        await engine.release();
      }
    },
  };
}
