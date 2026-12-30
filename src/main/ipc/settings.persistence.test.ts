import {
  existsSync,
  promises as fs,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPC_CHANNELS } from '@shared/types';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const windows = [1, 2].map((id) => ({
  isDestroyed: () => false,
  ui: { id, send: vi.fn() },
}));
const sender = windows[0].ui as unknown as WebContents;
const keys = new Set(['provider']);
const oauth = vi.fn(async () => keys);
const host = {
  pushApprovalReviewer: vi.fn(),
  pushCompactRoute: vi.fn(),
  pushMaxActiveCoworkers: vi.fn(),
  pushAutoRetryLimit: vi.fn(),
  pushBuiltinTools: vi.fn(),
  pushModelDirectory: vi.fn(),
  pushWebSearchConfig: vi.fn(),
  pushCodeSearchConfig: vi.fn(),
  pushImageGenerationConfig: vi.fn(),
};
const directory = vi.fn();
const local = vi.fn();
const tray = vi.fn();
const speech = vi.fn();
let beforeQuit: (event: { preventDefault: () => void }) => void;
const quit = vi.fn();
let userData: string;
let settings: typeof import('./settings');

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
vi.mock('electron', () => ({
  app: {
    getPath: () => userData,
    quit,
    on: (name: string, cb: typeof beforeQuit) => {
      if (name === 'before-quit') beforeQuit = cb;
    },
  },
  BrowserWindow: { getAllWindows: () => windows },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
  },
}));
vi.mock('../windows/createAppWindow', () => ({
  getWindowWebContents: (win: (typeof windows)[number]) => win.ui,
  sendToWindow: (win: (typeof windows)[number], channel: string) => win.ui.send(channel),
}));
vi.mock('../services/agentHost', () => host);
vi.mock('../services/oauthProviders', () => ({ readStoredOauthCredentialKeys: oauth }));
vi.mock('../services/modelDirectory', () => ({ notifyModelDirectorySettingsChanged: directory }));
vi.mock('../services/llama/chat', () => ({ syncLocalChatFromSettings: local }));
vi.mock('../services/speech/service', () => ({ syncSpeechFromSettings: speech }));
vi.mock('../services/trayToggleShortcut', () => ({ syncTrayToggleShortcut: tray }));

const path = () => join(userData, 'settings.json');
const disk = () => JSON.parse(readFileSync(path(), 'utf8'));
const write = (key: string, value: unknown) =>
  handlers.get(IPC_CHANNELS.SETTINGS_WRITE_KEY)!({ sender }, key, value);
const initial = { state: { theme: 'light' }, version: 1 };
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  userData = mkdtempSync(join(tmpdir(), 'enso-settings-'));
  writeFileSync(path(), JSON.stringify({ 'enso-settings': initial }));
  settings = await import('./settings');
  settings.registerSettingsHandlers();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  settings.flushSettings();
  await vi.dynamicImportSettled();
  rmSync(userData, { recursive: true, force: true });
});

async function checkNotifications(count: number, includeSender = false) {
  await vi.dynamicImportSettled();
  for (const fn of [...Object.values(host), directory, local, tray, speech, oauth]) {
    expect.soft(fn).toHaveBeenCalledTimes(count);
  }
  expect(windows[0].ui.send).toHaveBeenCalledTimes(includeSender ? count : 0);
  expect(windows[1].ui.send).toHaveBeenCalledTimes(count);
  if (count) {
    expect(windows[1].ui.send).toHaveBeenCalledWith(IPC_CHANNELS.SETTINGS_CHANGED);
    expect(host.pushApprovalReviewer.mock.calls[0][0]).toBe(keys);
    expect(host.pushCompactRoute.mock.calls[0][0]).toBe(keys);
  }
}

describe('只在 enso-settings 变化时通知', () => {
  it('会话和托盘写入不触发任何配置重推，即使设置中含规范化数组', async () => {
    const store = { ...initial, state: { ...initial.state, fileOpenRules: [] } };
    writeFileSync(path(), JSON.stringify({ 'enso-settings': store }));
    expect(await write('enso-conversations', { state: { activeId: 'a' } })).toBe(true);
    expect(
      settings.patchConversationsState((state) => {
        state.activeId = 'b';
      })
    ).toBe(true);
    expect(settings.writeTrayPreventDisplaySleep(true)).toBe(true);
    await checkNotifications(0);
    expect(settings.flushSettings()).toBe(true);
    expect(disk()).toMatchObject({
      'enso-settings': store,
      'enso-conversations': { state: { activeId: 'b' } },
      'enso-tray': { preventDisplaySleep: true },
    });
  });

  it('全量同值不通知，版本变化排除 sender 且只读一次凭证', async () => {
    expect(
      await handlers.get(IPC_CHANNELS.SETTINGS_WRITE)!({ sender }, { 'enso-settings': initial })
    ).toBe(true);
    await checkNotifications(0);
    expect(await write('enso-settings', { ...initial, version: 2 })).toBe(true);
    await checkNotifications(1);
  });

  it('按键改字段排除 sender，九项推送各一次', async () => {
    expect(await write('enso-settings', { ...initial, state: { theme: 'dark' } })).toBe(true);
    await checkNotifications(1);
  });

  it('Gateway 同值保持缓存与返回结构，改值广播所有窗口', async () => {
    const before = settings.readSettings();
    expect(settings.patchSettingsState('theme', 'light', sender)).toEqual({
      ok: true,
      previous: 'light',
      value: 'light',
    });
    expect(settings.readSettings()).toBe(before);
    await checkNotifications(0);
    expect(settings.patchSettingsState('theme', 'dark', sender).ok).toBe(true);
    await checkNotifications(1, true);
  });

  it('配置导入成功后广播所有窗口并重推配置', async () => {
    const fingerprint = settings.settingsFingerprint(settings.readSettings());
    expect(settings.commitSettingsTransaction(fingerprint, { theme: 'dark' }).ok).toBe(true);
    expect(disk()['enso-settings'].state.theme).toBe('dark');
    await checkNotifications(1, true);
  });
});

const temps = () => readdirSync(userData).filter((name) => name.startsWith('settings.json.tmp'));
function pauseRename() {
  const release = Promise.withResolvers<void>();
  const original = fs.rename;
  const rename = vi.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
    await release.promise;
    await original(from, to);
  });
  return { rename, resume: release.resolve };
}
const wait = (assert: () => void) => vi.waitFor(assert, { interval: 5, timeout: 1000 });

describe('串行原子写', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  it('防抖写在途时合并交错更新，串行 rename 到最新值', async () => {
    const { rename, resume } = pauseRename();
    const writes = vi.spyOn(fs, 'writeFile');
    await write('enso-conversations', { state: { activeId: 'a' } });
    vi.advanceTimersByTime(499);
    expect(writes).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await wait(() => expect(rename).toHaveBeenCalledTimes(1));
    expect(disk()['enso-conversations']).toBeUndefined();
    await write('enso-settings', { state: { theme: 'dark' } });
    vi.advanceTimersByTime(500);
    await write('enso-conversations', { state: { activeId: 'b' } });
    expect(writes).toHaveBeenCalledTimes(1);
    resume();
    await wait(() => expect(disk()['enso-conversations']?.state.activeId).toBe('b'));
    expect(disk()['enso-settings'].state.theme).toBe('dark');
    expect(rename).toHaveBeenCalledTimes(2);
    expect(rename.mock.calls[0][0]).not.toBe(rename.mock.calls[1][0]);
    expect(renameSync).not.toHaveBeenCalled();
    expect(temps()).toEqual([]);
  });

  it('持续写入走 5s 异步上限，不残留尾部防抖写', async () => {
    const rename = vi.spyOn(fs, 'rename');
    for (let i = 0; i < 13; i++) {
      await write('enso-conversations', { i });
      vi.advanceTimersByTime(i === 12 ? 200 : 400);
    }
    await wait(() => expect(disk()['enso-conversations']?.i).toBe(12));
    vi.advanceTimersByTime(500);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(renameSync).not.toHaveBeenCalled();
  });

  it('异步失败清临时文件，保留脏数据供同步重试，后续防抖仍工作', async () => {
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('disk'));
    settings.patchSettingsState('theme', 'dark');
    vi.advanceTimersByTime(500);
    await wait(() => {
      expect(rename).toHaveBeenCalledOnce();
      expect(temps()).toEqual([]);
    });
    expect(disk()['enso-settings'].state.theme).toBe('light');
    expect(settings.flushSettings()).toBe(true);
    expect(disk()['enso-settings'].state.theme).toBe('dark');
    settings.patchSettingsState('theme', 'auto');
    vi.advanceTimersByTime(500);
    await wait(() => expect(disk()['enso-settings'].state.theme).toBe('auto'));
    expect(rename).toHaveBeenCalledTimes(2);
  });

  it('写临时文件失败也会清理残留并立即续写期间到达的新值', async () => {
    const release = Promise.withResolvers<void>();
    const original = fs.writeFile;
    const writes = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (file, data) => {
      await original(file, data);
      await release.promise;
      throw new Error('disk');
    });
    settings.patchSettingsState('theme', 'dark');
    vi.advanceTimersByTime(500);
    await wait(() => expect(temps()).toHaveLength(1));
    settings.patchSettingsState('theme', 'auto');
    release.resolve();
    await wait(() => expect(disk()['enso-settings'].state.theme).toBe('auto'));
    expect(writes).toHaveBeenCalledTimes(2);
    expect(temps()).toEqual([]);
  });

  it('退出等慢 rename 与最新写完成，重复退出只恢复一次', async () => {
    const { rename, resume } = pauseRename();
    settings.patchSettingsState('theme', 'dark');
    vi.advanceTimersByTime(500);
    await wait(() => expect(rename).toHaveBeenCalledOnce());
    settings.patchSettingsState('theme', 'auto');
    const preventDefault = vi.fn();
    quit.mockImplementationOnce(() => beforeQuit({ preventDefault }));
    beforeQuit({ preventDefault });
    beforeQuit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(quit).not.toHaveBeenCalled();
    resume();
    await wait(() => expect(quit).toHaveBeenCalledOnce());
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(disk()['enso-settings'].state.theme).toBe('auto');
    expect(temps()).toEqual([]);
  });

  it('无在途写时退出直接同步落盘并撤销计时器', () => {
    settings.patchSettingsState('theme', 'dark');
    const preventDefault = vi.fn();
    beforeQuit({ preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(disk()['enso-settings'].state.theme).toBe('dark');
    vi.advanceTimersByTime(5000);
    expect(renameSync).toHaveBeenCalledOnce();
  });

  it('慢 rename 不能覆盖破坏性前备份、同步 flush 和随后导入', async () => {
    const { rename, resume } = pauseRename();
    settings.patchSettingsState('skills', [{ id: 'skill' }]);
    vi.advanceTimersByTime(500);
    await wait(() => expect(rename).toHaveBeenCalledOnce());
    settings.patchSettingsState('theme', 'before');
    expect(settings.patchSettingsState('skills', []).ok).toBe(true);
    const backup = readdirSync(userData).find((name) => name.startsWith('settings.backup-'))!;
    const previous = JSON.parse(readFileSync(join(userData, backup), 'utf8'));
    expect(previous['enso-settings'].state).toEqual({ theme: 'before', skills: [{ id: 'skill' }] });
    expect(disk()).toEqual(previous);
    const result = settings.commitSettingsTransaction(
      settings.settingsFingerprint(settings.readSettings()),
      { theme: 'imported' }
    );
    expect(result.ok).toBe(true);
    resume();
    await Promise.allSettled([rename.mock.results[0].value]);
    expect(disk()['enso-settings'].state).toEqual({ theme: 'imported', skills: [] });
    expect(temps()).toEqual([]);
  });

  it('上一份脏数据未能落盘时拒绝破坏性写入', () => {
    settings.patchSettingsState('skills', [{ id: 'keep' }]);
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw new Error('disk');
    });
    expect(settings.patchSettingsState('skills', []).ok).toBe(false);
    expect(settings.flushSettings()).toBe(true);
    expect(disk()['enso-settings'].state.skills).toEqual([{ id: 'keep' }]);
    expect(temps()).toEqual([]);
  });

  it('在途期间新增的正文删除等最新提交成功，重新引用时保留', async () => {
    const { writeSystemPrompt } = await import('../services/systemPromptStore');
    const id = 'e1ad4243-e185-4c15-a90f-598f0974b2a1';
    const file = join(userData, 'system-prompts', `${id}.md`);
    const presets = [{ systemPromptId: id }];
    expect(writeSystemPrompt(id, 'body').ok).toBe(true);
    const { rename, resume } = pauseRename();
    settings.patchSettingsState('presets', presets);
    vi.advanceTimersByTime(500);
    await wait(() => expect(rename).toHaveBeenCalledOnce());
    settings.patchSettingsState('presets', []);
    expect(existsSync(file)).toBe(true);
    resume();
    await wait(() => expect(existsSync(file)).toBe(false));
    expect(disk()['enso-settings'].state.presets).toEqual([]);
    expect(writeSystemPrompt(id, 'restored').ok).toBe(true);
    settings.patchSettingsState('presets', presets);
    settings.flushSettings();
    const release = Promise.withResolvers<void>();
    rename.mockImplementationOnce(async (from, to) => {
      await release.promise;
      renameSync(from, to);
    });
    settings.patchSettingsState('presets', []);
    vi.advanceTimersByTime(500);
    await wait(() => expect(rename).toHaveBeenCalledTimes(3));
    settings.patchSettingsState('presets', presets);
    release.resolve();
    await wait(() => expect(rename).toHaveBeenCalledTimes(4));
    await rename.mock.results[3].value;
    expect(disk()['enso-settings'].state.presets).toEqual(presets);
    expect(readFileSync(file, 'utf8')).toBe('restored');
  });
});
