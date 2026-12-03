import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { ComputerError } from '@shared/computer/errors';
import { app, nativeImage } from 'electron';
import type { SlipwingDriver } from './slipwingDesktop';
import { decodeSlipwingReply, runDesktopProcess } from './slipwingProtocol';

export const SLIPWING_EXE = 'agent-desktop-win32-x64.exe';
const requireResource = createRequire(import.meta.url);

/** Deliberately don't inherit agent/browser configuration, Node flags, proxies, or API keys. */
function childEnvironment(state: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { AGENT_DESKTOP_HOME: state };
  for (const [name, value] of Object.entries(process.env)) {
    if (
      /^(systemroot|systemdrive|windir|userprofile|username|localappdata|appdata|temp|tmp|homedrive|homepath|computername)$/iu.test(
        name
      )
    )
      env[name] = value;
  }
  return env;
}

function buildDriver(root: string, state: string): SlipwingDriver {
  const env = childEnvironment(state);
  const exe = path.join(root, 'bin', SLIPWING_EXE);
  const powershell = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const init = readFileSync(path.join(root, 'scripts', 'initialize-state.ps1'), 'utf8');
  const behind = readFileSync(path.join(root, 'lib', 'window-behind.ps1'), 'utf8');
  const move: unknown = requireResource(path.join(root, 'lib', 'window-move.js'));
  if (
    !move ||
    typeof move !== 'object' ||
    !('storeImage' in move) ||
    typeof move.storeImage !== 'function'
  ) {
    throw new Error('Slipwing frame support is missing.');
  }
  const storeImage = move.storeImage;
  let initialized: Promise<void> | undefined;
  const prepare = () => {
    initialized ??= (async () => {
      await mkdir(path.dirname(state), { recursive: true });
      // Use the published helper to create a user-only ACL, not a globally installed skill.
      if (!existsSync(state)) {
        await runDesktopProcess(powershell, ['-NoProfile', '-NonInteractive', '-Command', init], {
          env,
        });
      }
    })().catch((error: unknown) => {
      initialized = undefined;
      throw error;
    });
    return initialized;
  };
  const placeBehind = async (flag: '-Show' | '-Hide', id: string): Promise<unknown> => {
    const handle = /^w-([1-9]\d{0,19})$/u.exec(id)?.[1];
    if (!handle) throw new ComputerError('window-not-found', 'Invalid Slipwing window handle.');
    // Same trusted-script entry as state initialization, without changing execution policy.
    // Only a validated HWND is supplied as data. Cleanup runs even after guest abort.
    const command = `& {\n${behind}\n} ${flag}:$env:ENSO_SLIPWING_WINDOW`;
    const out = await runDesktopProcess(
      powershell,
      ['-NoProfile', '-NonInteractive', '-Command', command],
      {
        env: { ...env, ENSO_SLIPWING_WINDOW: handle },
      }
    );
    try {
      return JSON.parse(out.trim().split(/\r?\n/u).at(-1) ?? '');
    } catch {
      throw new ComputerError('slipwing-protocol', 'The Slipwing window helper returned no JSON.');
    }
  };
  return {
    async execute(args, options) {
      options.signal?.throwIfAborted();
      await prepare();
      options.signal?.throwIfAborted();
      return decodeSlipwingReply(
        await runDesktopProcess(exe, args, { ...options, env, allowFailureReply: true })
      );
    },
    showBehind: (id) => placeBehind('-Show', id),
    minimizeBehind: (id) => placeBehind('-Hide', id),
    async withFrame(png, token, use) {
      await prepare();
      const dir = await mkdtemp(path.join(state, 'frame-'));
      const file = path.join(dir, 'view.png');
      try {
        storeImage(png, token, file);
        return await use(file);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    resize(png, width, height) {
      const decoded = nativeImage.createFromBuffer(png);
      if (decoded.isEmpty())
        throw new ComputerError('slipwing-protocol', 'Slipwing returned an invalid PNG.');
      const size = decoded.getSize();
      return size.width === width && size.height === height
        ? png
        : decoded.resize({ width, height }).toPNG();
    },
  };
}

/** Resolve the packaged resource only, never PATH, a project-local package, or a user npm install. */
export function loadBundledSlipwing(): () => SlipwingDriver | undefined {
  let cached: SlipwingDriver | undefined;
  return () => {
    if (cached) return cached;
    if (process.platform !== 'win32' || process.arch !== 'x64') return undefined;
    const root = app.isPackaged
      ? path.join(process.resourcesPath, 'slipwing')
      : path.join(app.getAppPath(), 'out', 'slipwing');
    if (!existsSync(path.join(root, 'bin', SLIPWING_EXE))) return undefined;
    try {
      cached = buildDriver(root, path.join(app.getPath('userData'), 'computer', 'slipwing'));
      return cached;
    } catch {
      return undefined;
    }
  };
}
