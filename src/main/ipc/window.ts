import { isExtensionsCategory } from '@shared/settingsDeepLink';
import { IPC_CHANNELS } from '@shared/types';
import { parseAgentSummonRequest } from '@shared/types/mentions';
import {
  parseTitleBarAppearance,
  WINDOWS_CAPTION_BACKGROUND,
  type WindowActivity,
} from '@shared/windowControls';
import { BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import { agentTypeRegistrySnapshot } from '../services/agentHost';
import {
  getWindowWebContents,
  sendToWindow,
  TRAFFIC_LIGHT_POSITION,
} from '../windows/createAppWindow';
import { focusMainWindow, getMainWindow, isMainWebContents } from '../windows/MainWindow';
import { openSettingsWindow } from '../windows/SettingsWindow';
import { parseOpenSettingsRequest } from './searchAnything';

let pendingDeepLink: ReturnType<typeof parseOpenSettingsRequest> = null;
let pendingExtensionsLink: ReturnType<typeof parseOpenSettingsRequest> = null;
const trafficLightTopByWindow = new WeakMap<BrowserWindow, number>();
const hiddenTrafficLights = new WeakSet<BrowserWindow>();
// Electron positions the top of the native 14px capsule, not its center.
const MAC_TRAFFIC_LIGHT_RADIUS = 7;

function applyTrafficLightPosition(win: BrowserWindow): void {
  if (hiddenTrafficLights.has(win) || win.isFullScreen()) return;
  win.setWindowButtonPosition({
    x: TRAFFIC_LIGHT_POSITION.x,
    y: trafficLightTopByWindow.get(win) ?? TRAFFIC_LIGHT_POSITION.y,
  });
}

export function openSettingsDeepLink(raw: unknown): void {
  const link = parseOpenSettingsRequest(raw);
  // 技能 / MCP / 插件（含原生插件安装与定位）已迁到主窗口「扩展」页：整类深链改投扩展页。
  if (link && isExtensionsCategory(link.category)) {
    pendingExtensionsLink = link;
    sendToWindow(focusMainWindow(), IPC_CHANNELS.EXTENSIONS_DEEP_LINK);
    return;
  }
  const win = openSettingsWindow();
  if (!link) return;
  pendingDeepLink = link;
  sendToWindow(win, IPC_CHANNELS.SETTINGS_DEEP_LINK, link);
}

// 聊天和内置网页是同一宿主下的兄弟视图，焦点在两者间切换不代表窗口失焦。
function windowActivity(win: BrowserWindow): WindowActivity {
  if (win.isMinimized() || !win.isVisible()) return 'hidden';
  return win.isFocused() ? 'focused' : 'blurred';
}

/** 窗口控制：所有 handler 作用于发起 IPC 的窗口，天然支持多窗口 */
export function registerWindowHandlers(): void {
  const senderWindow = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win && !win.isDestroyed() ? win : null;
  };

  ipcMain.handle(IPC_CHANNELS.DIALOG_SELECT_DIRECTORY, async (event): Promise<string | null> => {
    const win = senderWindow(event);
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  // 选单个文件；可选扩展名过滤（不带点，如 ['png','jpg']）
  ipcMain.handle(
    IPC_CHANNELS.DIALOG_SELECT_FILE,
    async (event, extensions: unknown): Promise<string | null> => {
      const win = senderWindow(event);
      if (!win) return null;
      const exts = Array.isArray(extensions)
        ? extensions.filter((ext): ext is string => typeof ext === 'string' && ext.length > 0)
        : [];
      const result = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: exts.length > 0 ? [{ name: 'Media', extensions: exts }] : undefined,
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    }
  );

  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, (event) => {
    senderWindow(event)?.minimize();
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_MAXIMIZE, (event) => {
    const win = senderWindow(event);
    if (!win) return;
    if (win.isMaximized()) {
      win.restore();
    } else {
      win.maximize();
    }
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, (event) => {
    senderWindow(event)?.close();
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_IS_MAXIMIZED, (event) => {
    return senderWindow(event)?.isMaximized() ?? false;
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_IS_FULLSCREEN, (event) => {
    return senderWindow(event)?.isFullScreen() ?? false;
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_GET_ACTIVITY, (event): WindowActivity => {
    const win = getMainWindow();
    return win && isMainWebContents(event.sender.id) ? windowActivity(win) : 'hidden';
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_SET_TITLE_BAR_APPEARANCE, (event, raw: unknown) => {
    const appearance = parseTitleBarAppearance(raw);
    const win = senderWindow(event);
    if (!appearance || !win || process.platform !== 'win32') {
      return { ok: false, error: 'Invalid native title bar appearance' };
    }
    if (getWindowWebContents(win).id !== event.sender.id) {
      return { ok: false, error: 'Only the window renderer may update its title bar' };
    }
    try {
      win.setTitleBarOverlay({
        color: WINDOWS_CAPTION_BACKGROUND,
        symbolColor: appearance.symbolColor,
      });
      win.setBackgroundColor(appearance.color);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_SET_TRAFFIC_LIGHTS_VISIBLE, (event, visible: unknown) => {
    if (typeof visible !== 'boolean' || process.platform !== 'darwin') return;
    const win = isMainWebContents(event.sender.id) ? getMainWindow() : senderWindow(event);
    if (!win) return;
    if (visible) hiddenTrafficLights.delete(win);
    else hiddenTrafficLights.add(win);
    win.setWindowButtonVisibility(visible);
    // 恢复显示会重置原生位置，重新应用当前标题栏的对齐值。
    if (visible) applyTrafficLightPosition(win);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_SET_TRAFFIC_LIGHTS_CENTER, (event, center: unknown) => {
    if (process.platform !== 'darwin' || !isMainWebContents(event.sender.id)) return;
    const win = getMainWindow();
    if (!win) return;
    if (center === null) {
      trafficLightTopByWindow.delete(win);
    } else {
      if (typeof center !== 'number' || !Number.isFinite(center) || center < 16 || center > 56)
        return;
      trafficLightTopByWindow.set(win, Math.round(center - MAC_TRAFFIC_LIGHT_RADIUS));
    }
    applyTrafficLightPosition(win);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_OPEN_SETTINGS, (_event, raw: unknown) => {
    openSettingsDeepLink(raw);
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS_DEEP_LINK_CONSUME, () => {
    const link = pendingDeepLink;
    pendingDeepLink = null;
    return link;
  });

  ipcMain.handle(IPC_CHANNELS.EXTENSIONS_DEEP_LINK_CONSUME, (event) => {
    if (!isMainWebContents(event.sender.id)) return null;
    const link = pendingExtensionsLink;
    pendingExtensionsLink = null;
    return link;
  });

  ipcMain.handle(
    IPC_CHANNELS.WINDOW_POPUP_MENU,
    async (event, rawItems: unknown, x: unknown, y: unknown) => {
      const win = senderWindow(event);
      if (!win || !Array.isArray(rawItems)) return null;
      const items = rawItems.flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const rec = item as Record<string, unknown>;
        if (typeof rec.id !== 'string' || typeof rec.label !== 'string' || !rec.id || !rec.label) {
          return [];
        }
        return [{ id: rec.id, label: rec.label }];
      });
      if (items.length === 0) return null;
      const px = typeof x === 'number' && Number.isFinite(x) ? Math.round(x) : undefined;
      const py = typeof y === 'number' && Number.isFinite(y) ? Math.round(y) : undefined;
      return await new Promise<string | null>((resolve) => {
        let chosen: string | null = null;
        const menu = Menu.buildFromTemplate(
          items.map((item) => ({
            label: item.label,
            click: () => {
              chosen = item.id;
            },
          }))
        );
        menu.popup({
          window: win,
          ...(px !== undefined && py !== undefined ? { x: px, y: py } : {}),
          callback: () => resolve(chosen),
        });
      });
    }
  );

  ipcMain.handle(IPC_CHANNELS.AGENT_SUMMON, (_event, request: unknown) => {
    const snapshot = agentTypeRegistrySnapshot();
    const parsed = parseAgentSummonRequest(
      request,
      new Set(snapshot.candidates.map((candidate) => candidate.typeKey))
    );
    if (!parsed) return { ok: false, error: 'invalid Agent summon request' };
    const window = focusMainWindow();
    sendToWindow(window, IPC_CHANNELS.AGENT_COMPOSER_PREFILL, {
      typeKey: parsed.typeKey,
      ...(parsed.prompt ? { prompt: parsed.prompt } : {}),
    });
    return { ok: true };
  });
}

/** 向渲染层同步窗口活动、最大化和全屏状态变化 */
export function attachWindowStateEvents(win: BrowserWindow): void {
  const syncActivity = () => {
    if (win !== getMainWindow() || win.isDestroyed()) return;
    sendToWindow(win, IPC_CHANNELS.WINDOW_ACTIVITY_CHANGED, windowActivity(win));
  };
  win.on('focus', syncActivity);
  win.on('blur', syncActivity);
  win.on('show', syncActivity);
  win.on('hide', syncActivity);
  win.on('minimize', syncActivity);
  win.on('restore', syncActivity);

  const send = (channel: string, value: boolean) => {
    sendToWindow(win, channel, value);
  };

  win.on('maximize', () => send(IPC_CHANNELS.WINDOW_MAXIMIZED_CHANGED, true));
  win.on('unmaximize', () => send(IPC_CHANNELS.WINDOW_MAXIMIZED_CHANGED, false));
  win.on('enter-full-screen', () => send(IPC_CHANNELS.WINDOW_FULLSCREEN_CHANGED, true));
  win.on('leave-full-screen', () => {
    if (process.platform === 'darwin') applyTrafficLightPosition(win);
    send(IPC_CHANNELS.WINDOW_FULLSCREEN_CHANGED, false);
  });
}
