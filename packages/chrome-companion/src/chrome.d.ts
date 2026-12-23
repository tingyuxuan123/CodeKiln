interface ChromeEvent<T extends (...args: never[]) => unknown> {
  addListener(callback: T): void;
  removeListener(callback: T): void;
}

interface ChromePort {
  name: string;
  sender?: ChromeMessageSender;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: ChromeEvent<(message: unknown) => void>;
  onDisconnect: ChromeEvent<() => void>;
}

interface ChromeTab {
  id?: number;
  windowId: number;
  groupId: number;
  title?: string;
  url?: string;
  pendingUrl?: string;
  active: boolean;
  status?: string;
  favIconUrl?: string;
  openerTabId?: number;
}

interface ChromeMessageSender {
  tab?: ChromeTab;
  id?: string;
  url?: string;
}

interface ChromeStorageArea {
  setAccessLevel?(options: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void>;
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

type ChromeTabGroupColor =
  | 'grey'
  | 'blue'
  | 'red'
  | 'yellow'
  | 'green'
  | 'pink'
  | 'purple'
  | 'cyan'
  | 'orange';

interface ChromeTabGroup {
  id: number;
  windowId: number;
  title?: string;
  color: ChromeTabGroupColor;
  collapsed: boolean;
}

interface ChromeDebuggerTarget {
  tabId?: number;
}

declare namespace chrome {
  namespace runtime {
    type Port = ChromePort;
    type MessageSender = ChromeMessageSender;
  }
  namespace tabs {
    type Tab = ChromeTab;
  }
  namespace tabGroups {
    type TabGroup = ChromeTabGroup;
  }
}

declare const chrome: {
  runtime: {
    id: string;
    lastError: { message?: string } | undefined;
    getURL(path: string): string;
    connect(connectInfo?: { name?: string }): ChromePort;
    sendMessage(message: unknown): Promise<unknown>;
    onConnect: ChromeEvent<(port: ChromePort) => void>;
    onMessage: ChromeEvent<
      (
        message: unknown,
        sender: ChromeMessageSender,
        sendResponse: (response?: unknown) => void
      ) => boolean | undefined
    >;
  };
  storage: {
    local: ChromeStorageArea;
    session: ChromeStorageArea;
  };
  tabs: {
    get(tabId: number): Promise<ChromeTab>;
    query(queryInfo: {
      active?: boolean;
      currentWindow?: boolean;
      groupId?: number;
      windowId?: number;
    }): Promise<ChromeTab[]>;
    create(createProperties: {
      url?: string;
      active?: boolean;
      windowId?: number;
    }): Promise<ChromeTab>;
    update(tabId: number, updateProperties: { url?: string; active?: boolean }): Promise<ChromeTab>;
    remove(tabIds: number | number[]): Promise<void>;
    group(options: { groupId?: number; tabIds: number | number[] }): Promise<number>;
    goBack(tabId?: number): Promise<void>;
    goForward(tabId?: number): Promise<void>;
    reload(tabId?: number): Promise<void>;
    sendMessage(tabId: number, message: unknown): Promise<unknown>;
    onCreated: ChromeEvent<(tab: ChromeTab) => void>;
    onUpdated: ChromeEvent<
      (
        tabId: number,
        changeInfo: { status?: string; url?: string; groupId?: number },
        tab: ChromeTab
      ) => void
    >;
    onRemoved: ChromeEvent<(tabId: number, removeInfo: { windowId: number }) => void>;
    onActivated: ChromeEvent<(activeInfo: { tabId: number; windowId: number }) => void>;
  };
  tabGroups: {
    TAB_GROUP_ID_NONE: number;
    get(groupId: number): Promise<ChromeTabGroup>;
    query(queryInfo: { title?: string; windowId?: number }): Promise<ChromeTabGroup[]>;
    update(
      groupId: number,
      updateProperties: { title?: string; color?: ChromeTabGroupColor; collapsed?: boolean }
    ): Promise<ChromeTabGroup>;
    onRemoved: ChromeEvent<(group: ChromeTabGroup) => void>;
  };
  windows: {
    update(windowId: number, updateInfo: { focused?: boolean }): Promise<unknown>;
  };
  debugger: {
    attach(target: ChromeDebuggerTarget, requiredVersion: string): Promise<void>;
    detach(target: ChromeDebuggerTarget): Promise<void>;
    sendCommand(
      target: ChromeDebuggerTarget,
      method: string,
      commandParams?: Record<string, unknown>
    ): Promise<unknown>;
    onDetach: ChromeEvent<(source: ChromeDebuggerTarget, reason: string) => void>;
  };
  sidePanel: {
    setPanelBehavior(behavior: { openPanelOnActionClick?: boolean }): Promise<void>;
  };
  scripting: {
    executeScript(injection: { target: { tabId: number }; files?: string[] }): Promise<unknown[]>;
  };
};

declare module '*.css';
