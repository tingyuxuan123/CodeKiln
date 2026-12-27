import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as SettingsModule from './index';

const setProperty = vi.fn();
const read = vi.fn(async (): Promise<Record<string, unknown> | null> => null);
const writeKey = vi.fn(async () => true);
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', {
  documentElement: {
    dataset: {},
    classList: { toggle: vi.fn() },
    style: { setProperty, removeProperty: vi.fn() },
  },
});
vi.stubGlobal('window', {
  matchMedia: () => ({ matches: false, addEventListener: vi.fn() }),
  electronAPI: {
    settings: { read, writeKey, onChanged: vi.fn() },
    sourceAuthority: {
      read: vi.fn(async () => ({ projects: [], conversations: [] })),
      onChanged: vi.fn(),
    },
  },
});
let settings: typeof SettingsModule;
beforeAll(async () => {
  settings = await import('./index');
});

describe('聊天排版持久化', () => {
  it('桌面正文默认 14px，偏好只写聊天变量', () => {
    const store = settings.useSettingsStore.getState();
    expect(store).toHaveProperty('chatTypography.body.fontSize', 14);
    expect(store).toHaveProperty('chatTypography.codeBlock.fontSize', 13);
    expect(store).toHaveProperty('chatTypography.inlineCode.fontSize', 13);
    expect(store.terminalFontFamily).toBe(
      '"JetBrains Mono Variable", ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace'
    );
    setProperty.mockClear();
    store.setChatTypography({ ...store.chatTypography, body: { fontSize: 20, fontWeight: 500 } });
    expect(settings.useSettingsStore.getState().chatTypography.body.fontSize).toBe(20);
    expect(setProperty.mock.calls.every(([key]) => key.startsWith('--chat-'))).toBe(true);
    expect(writeKey).toHaveBeenCalledWith(
      'enso-settings',
      expect.objectContaining({
        state: expect.objectContaining({
          chatTypography: expect.objectContaining({ body: { fontSize: 20, fontWeight: 500 } }),
        }),
      })
    );
  });

  it('rehydrate规范化坏值，旧配置重置默认，不沿用上一个窗口状态', async () => {
    const store = settings.useSettingsStore;
    read.mockResolvedValueOnce({
      'enso-settings': {
        version: 18,
        state: { chatTypography: { body: { fontSize: 24, fontWeight: 450 } } },
      },
    });
    await store.persist.rehydrate();
    expect(store.getState()).toHaveProperty('chatTypography.body', {
      fontSize: 24,
      fontWeight: 400,
    });
    expect(setProperty).toHaveBeenCalledWith('--chat-body-scale', '1.6');
    read.mockResolvedValueOnce({ 'enso-settings': { version: 18, state: {} } });
    await store.persist.rehydrate();
    expect(store.getState()).toHaveProperty('chatTypography.body.fontSize', 14);
    expect(setProperty).toHaveBeenCalledWith('--chat-body-scale', String(14 / 15));
  });

  it('界面文字大小独立控制根字号与聊天补偿，终端字号不再改写根字号', async () => {
    const store = settings.useSettingsStore;
    expect(store.getState()).toHaveProperty('uiFontSize', 14);
    setProperty.mockClear();
    writeKey.mockClear();

    store.getState().setUiFontSize(18);
    expect(store.getState().uiFontSize).toBe(18);
    expect(setProperty).toHaveBeenCalledWith('--font-size-base', '18px');
    expect(setProperty).toHaveBeenCalledWith('--chat-font-compensation', String(14 / 18));
    expect(writeKey).toHaveBeenCalledWith(
      'enso-settings',
      expect.objectContaining({
        state: expect.objectContaining({ uiFontSize: 18 }),
      })
    );

    setProperty.mockClear();
    store.getState().setTerminalFontSize(22);
    expect(store.getState().terminalFontSize).toBe(22);
    expect(setProperty).not.toHaveBeenCalledWith('--font-size-base', expect.anything());
    expect(setProperty).not.toHaveBeenCalledWith('--chat-font-compensation', expect.anything());

    setProperty.mockClear();
    read.mockResolvedValueOnce({
      'enso-settings': {
        version: 27,
        state: { uiFontSize: 99, terminalFontSize: 20 },
      },
    });
    await store.persist.rehydrate();
    expect(store.getState().uiFontSize).toBe(14);
    expect(setProperty).toHaveBeenCalledWith('--font-size-base', '14px');
    expect(setProperty).toHaveBeenCalledWith('--chat-font-compensation', '1');
  });
});
