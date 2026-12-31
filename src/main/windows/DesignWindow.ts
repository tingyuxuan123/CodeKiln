import type { DesignWindowLaunch } from '@shared/types/design';
import { IPC_CHANNELS } from '@shared/types/ipc';
import type { BrowserWindow } from 'electron';
import { createAppWindow } from './createAppWindow';

/** Project and session ids are separate namespaces; binding a chat must not rekey a project. */
interface Entry {
  win: BrowserWindow;
  sessionId: string | null;
  projectId: string | null;
  /** Only for Code pop-outs. Project windows are scoped via the project authority instead. */
  openedRoot?: string;
  launch?: DesignWindowLaunch;
  drafts?: Set<string>;
}
const windows = new Set<Entry>();
const live = () =>
  [...windows].filter(({ win }) => !win.isDestroyed() && !win.webContents.isDestroyed());
const bySender = (id: number) => live().find(({ win }) => win.webContents.id === id);
const listeners = new Set<(sessions: string[]) => void>();
const CASCADE_PX = 28;

function notify(): void {
  const sessions = designWindowSessions();
  for (const listener of listeners) listener(sessions);
}

/** 已存在则聚焦；会话合法性由调用方（IPC）先按 Main 权威记录校验。 */
export function openDesignWindow(sessionId: string, openedRoot: string): BrowserWindow {
  return openWindow(sessionId, null, undefined, openedRoot);
}

export function openDesignProjectWindow(
  projectId: string,
  launch?: DesignWindowLaunch
): BrowserWindow {
  return openWindow(null, projectId, launch);
}

/** A wake-up may predate preload or be duplicated by a reload. Only the live owner takes it. */
export function takeDesignWindowLaunch(senderId: number): DesignWindowLaunch | null {
  const entry = bySender(senderId);
  if (!entry?.projectId || !entry.launch) return null;
  const launch = entry.launch;
  delete entry.launch;
  return launch;
}

function openWindow(
  sessionId: string | null,
  projectId: string | null,
  launch?: DesignWindowLaunch,
  openedRoot?: string
) {
  const current = live().find((entry) =>
    sessionId ? entry.sessionId === sessionId : entry.projectId === projectId
  );
  if (current) {
    const existing = current.win;
    if (current.openedRoot && openedRoot && current.openedRoot !== openedRoot)
      throw new Error('This conversation moved. Close the old design window and open it again.');
    if (launch) {
      // A slow renderer can coalesce file switches, never discard or redirect an unsent brief.
      if (current.launch && current.launch.kind !== 'document')
        throw new Error('The design window is still opening an AI brief');
      if (launch.kind !== 'document' && current.sessionId)
        throw new Error('This project already has an active design conversation');
      current.launch = launch;
      existing.webContents.send(IPC_CHANNELS.DESIGN_WINDOW_LAUNCH);
    }
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing;
  }
  const others = live().length;
  const win = createAppWindow({
    entry: 'design',
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    stateFile: 'design-window-state.json',
  });
  if (others > 0) {
    const [x, y] = win.getPosition();
    win.setPosition(x + CASCADE_PX * others, y + CASCADE_PX * others);
  }
  // 该 renderer 持有设计服务权限：主 frame 不得被导航成别的文档而保留同一 webContents。
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  const entry = { win, sessionId, projectId, launch, openedRoot };
  windows.add(entry);
  win.on('closed', () => {
    windows.delete(entry);
    notify();
  });
  notify();
  return win;
}

/** 该 webContents 是否为独立设计窗口；是则返回它绑定的根会话。 */
export function designWindowSession(webContentsId: number): string | null {
  return bySender(webContentsId)?.sessionId ?? null;
}

export function designWindowProject(webContentsId: number): string | null {
  return bySender(webContentsId)?.projectId ?? null;
}

export function designWindowOpenedRoot(webContentsId: number): string | null {
  return bySender(webContentsId)?.openedRoot ?? null;
}

export function bindDesignProjectSession(
  webContentsId: number,
  sessionId: string,
  expected: string | null = null,
  keepDraft = false
): boolean {
  const entry = bySender(webContentsId);
  if (!entry?.projectId || entry.sessionId !== expected || designWindowFor(sessionId)) return false;
  if (expected && keepDraft) {
    entry.drafts ??= new Set();
    entry.drafts.add(expected);
  }
  entry.drafts?.delete(sessionId);
  entry.sessionId = sessionId;
  notify();
  return true;
}

export function designWindowFor(sessionId: string): BrowserWindow | null {
  return live().find((entry) => entry.sessionId === sessionId)?.win ?? null;
}

export function designWindowSessions(): string[] {
  return live()
    .flatMap(({ sessionId }) => (sessionId ? [sessionId] : []))
    .sort();
}

export function designWindowDrafts(): string[] {
  return live()
    .flatMap(({ drafts }) => (drafts ? [...drafts] : []))
    .sort();
}

export function onDesignWindowsChanged(listener: (sessions: string[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 进托盘时一并关闭：主窗口销毁后设计窗口既收不到会话状态，也无法派活。 */
export function closeAllDesignWindows(): void {
  for (const { win } of live()) win.close();
}
