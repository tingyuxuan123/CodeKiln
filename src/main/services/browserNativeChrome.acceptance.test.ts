import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { nativeBrowserEndpointPath, registerBrowserNativeHost } from './browserNativeRegistration';
import { ExternalBrowserBridge } from './externalBrowserBridge';

// Run explicitly against a local Chrome for Testing and a freshly built native host.
// The browser has a disposable HOME and profile; nothing is registered in the real profile.
const chrome = process.env.ENSO_TEST_NATIVE_CHROME;
const binary = process.env.ENSO_TEST_NATIVE_CHROME_HOST;

it.runIf(process.platform === 'darwin' && !!chrome && !!binary)(
  'keeps the unpacked extension connected while idle and reconnects after an app restart without pairing',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'ck-chrome-'));
    const bridges: ExternalBrowserBridge[] = [];
    let cleanupBrowser: (() => Promise<void>) | undefined;
    try {
      const env = { ...process.env, HOME: home, CFFIXED_USER_HOME: home };
      const profile = join(home, 'Library', 'Application Support', 'Google', 'Chrome for Testing');
      const resources = join(home, 'resources');
      await mkdir(profile, { recursive: true });
      await mkdir(join(resources, 'browser-native-host'), { recursive: true });
      await symlink(
        resolve(binary!),
        join(resources, 'browser-native-host', 'codekiln-browser-host')
      );
      await registerBrowserNativeHost({ platform: 'darwin', home, env, resources });
      const endpointPath = nativeBrowserEndpointPath('darwin', home, env);
      const create = () => {
        const bridge = new ExternalBrowserBridge({ endpointPath });
        bridges.push(bridge);
        return bridge;
      };
      const extension = resolve('resources/browser-extension');
      const child = spawn(
        chrome!,
        [
          '--headless=new',
          `--user-data-dir=${profile}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-background-networking',
          '--disable-component-update',
          '--disable-sync',
          `--load-extension=${extension}`,
          `--disable-extensions-except=${extension}`,
          'about:blank',
        ],
        { env, stdio: ['ignore', 'ignore', 'pipe'] }
      );
      let diagnostics = '';
      child.stderr.on('data', (chunk: Buffer) => {
        diagnostics = (diagnostics + chunk.toString()).slice(-2500);
      });
      const exited = once(child, 'exit');
      cleanupBrowser = async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exited;
      };
      const first = create();
      await first.start();
      await vi.waitFor(() => expect(first.isConnected(), diagnostics).toBe(true), {
        timeout: 15_000,
      });
      expect(await first.send('tabs.list', {})).toEqual([]);
      await delay(32_000);
      expect(first.isConnected()).toBe(true);
      expect(await first.send('tabs.list', {})).toEqual([]);
      await first.stop();
      const next = create();
      await next.start();
      await vi.waitFor(() => expect(next.isConnected(), diagnostics).toBe(true), {
        timeout: 10_000,
      });
      expect(await next.send('tabs.list', {})).toEqual([]);
    } finally {
      for (const bridge of bridges) await bridge.stop();
      await cleanupBrowser?.();
      await rm(home, { recursive: true, force: true });
    }
  },
  63_000
);
