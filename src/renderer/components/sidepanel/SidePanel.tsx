import type {
  DockviewApi,
  DockviewReadyEvent,
  IDockviewHeaderActionsProps,
  IDockviewPanelHeaderProps,
  IDockviewPanelProps,
  IWatermarkPanelProps,
} from 'dockview-react';
import { DockviewReact, themeDark, themeLight } from 'dockview-react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AppWindow,
  BookOpen,
  Bot,
  FileCode2,
  FolderOpen,
  GitCompare,
  Globe,
  Layers,
  Maximize2,
  MessageCircle,
  Minimize2,
  PanelRightClose,
  PanelsTopLeft,
  Plus,
  Puzzle,
  Smartphone,
  SquareTerminal,
  X,
} from 'lucide-react';
import {
  createContext,
  memo,
  type ReactElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { PanelDrag } from '@/components/app/usePanelDrag';
import { PluginAuthoringPane } from '@/components/extensions/PluginAuthoringPane';
import { PixelBee } from '@/components/swarm/PixelBee';
import { SWARM_COORDINATOR_COLOR } from '@/components/swarm/pixelBeeData';
import { SwarmSidePanel } from '@/components/swarm/SwarmSidePanel';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '@/components/ui/menu';
import { viewedDesignSessionId } from '@/features/design/host/activity-route';
import { useDesignRegistry } from '@/features/design/host/registry';
import { DesignPanel } from '@/features/design/mounts/DesignPanel';
import { useOpenDesignWindow } from '@/features/design/mounts/DesignWindowControls';
import { useDesignCwd } from '@/features/design/mounts/useDesignCwd';
import { CANVAS_TAB_ID } from '@/features/design/vetta/src/tab-ids';
import { DevicesPane } from '@/features/devices/devices-pane';
import { useI18n } from '@/i18n';
import {
  addSidePanelBrowser,
  addSidePanelDesign,
  bindSidePanelDock,
  closeSidePanelBrowser,
  disposeConversationResources,
  getPinnedDockIds,
  hasPendingReveal,
  observeSidePanelDock,
  type PluginAuthoringPanelParams,
  pinSidePanelDock,
  requestSidePanelTabClose,
  revealMobileDevicesPanel,
  subscribeDockPins,
} from '@/lib/sidePanelDock';
import { toggleSidePanelExpand } from '@/lib/sidePanelExpand';
import { cn } from '@/lib/utils';
import { PluginIcon } from '@/plugins/PluginIcon';
import { PluginView } from '@/plugins/PluginView';
import { type PluginViewRef, usePluginViews } from '@/plugins/viewBridge';
import { activitybarPluginViews, sidebarPluginViews } from '@/plugins/workspaceViews';
import { updateBrowserProgress } from '@/stores/browserProgress';
import { useSessionsStore } from '@/stores/sessions';
import { directoryRevision } from '@/stores/sessions/directoryRevision';
import { useSettingsStore } from '@/stores/settings';
import { isSidePanelExpanded, useSidePanelStore } from '@/stores/sidePanel';
import { sanitizeSidePanelLayout } from '@/stores/sidePanel/layoutSanitize';
import {
  FILE_CITATION_PANEL,
  isFileCitationPanel,
  isSubagentPanel,
  PLUGIN_AUTHORING_PANEL,
  SWARM_PANEL,
  TURN_DIFF_PANEL,
} from '@/stores/sidePanel/transientPanels';
import {
  CHAT_MIN_WIDTH,
  resolveSidePanelWidth,
  SIDE_PANEL_HANDLE_WIDTH,
} from '@/stores/sidePanel/width';
import { BrowserView } from './BrowserView';
import { BtwView } from './BtwView';
import { ChangesView } from './ChangesView';
import { ContextSideView } from './ContextSideView';
import { FileCitationView } from './FileCitationView';
import { FilesView } from './FilesView';
import { FileTypeIcon } from './fileIcons';
import { GitWorkbench, useOpenGitTab } from './GitWorkbench';
import { MemorySideView } from './MemorySideView';
import { pluginViewLabel } from './pluginViewLabel';
import { SubagentSessionView } from './SubagentSessionView';
import { updateSidePanelMountPool } from './sidePanelMountPool';
import { shouldSkipSidePanelWidthAnim, sidePanelWidthTransition } from './sidePanelWidthAnim';
import { TerminalView } from './TerminalView';
import { TurnDiffPanel } from './TurnDiffView';
import { idsToClose, type TabCloseKind } from './tabCloseActions';
import 'dockview-react/dist/styles/dockview.css';
import './sidepanel-dock.css';

/** dockview 的 part 组件在独立渲染树中,cwd 等上下文经 context 注入 */
const PanelContext = createContext<{
  conversationId?: string;
  designSessionId?: string;
  projectId?: string;
  visible?: boolean;
}>({});

function useDockPanelVisible(api: IDockviewPanelProps['api']): boolean {
  const { visible: dockVisible } = useContext(PanelContext);
  const [panelVisible, setPanelVisible] = useState(api.isActive && api.isVisible);
  useEffect(() => {
    const update = () => setPanelVisible(api.isActive && api.isVisible);
    update();
    const active = api.onDidActiveChange(update);
    const visibility = api.onDidVisibilityChange(update);
    return () => {
      active.dispose();
      visibility.dispose();
    };
  }, [api]);
  return Boolean(dockVisible && panelVisible);
}

function SubagentPanel(
  props: IDockviewPanelProps<{ parentConversationId: string; childConversationId: string }>
) {
  const visible = useDockPanelVisible(props.api);
  return <SubagentSessionView {...props.params} visible={visible} />;
}

function SwarmPanel(props: IDockviewPanelProps<{ conversationId?: string }>) {
  const { visible: dockVisible, conversationId: fallbackId } = useContext(PanelContext);
  const [panelVisible, setPanelVisible] = useState(props.api.isActive && props.api.isVisible);
  useEffect(() => {
    const update = () => setPanelVisible(props.api.isActive && props.api.isVisible);
    update();
    const active = props.api.onDidActiveChange(update);
    const visibility = props.api.onDidVisibilityChange(update);
    return () => {
      active.dispose();
      visibility.dispose();
    };
  }, [props.api]);
  const targetId = props.params.conversationId ?? fallbackId;
  if (!targetId) return null;
  return (
    <SwarmSidePanel conversationId={targetId} visible={Boolean(dockVisible && panelVisible)} />
  );
}

function nextTerminalTitle(api: DockviewApi, label: string): string {
  const count = api.panels.length;
  return count === 0 ? label : `${label} ${count + 1}`;
}

function addTerminalPanel(
  api: DockviewApi,
  conversationId: string | undefined,
  projectId: string | undefined,
  label: string
): void {
  api.addPanel({
    id: crypto.randomUUID(),
    component: 'terminal',
    title: nextTerminalTitle(api, label),
    params: { conversationId, projectId },
  });
}

function addChangesPanel(
  api: DockviewApi,
  conversationId: string | undefined,
  projectId: string | undefined,
  label: string
): void {
  const existing = api.getPanel('changes');
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id: 'changes',
    component: 'changes',
    title: label,
    params: { conversationId, projectId },
  });
}

function TerminalPanel(
  props: IDockviewPanelProps<{ conversationId?: string; projectId?: string }>
) {
  return (
    <TerminalView
      termId={props.api.id}
      conversationId={props.params.conversationId}
      projectId={props.params.projectId}
      onTitle={(title) => props.api.setTitle(title)}
    />
  );
}

function ChangesPanel(props: IDockviewPanelProps<{ conversationId?: string; projectId?: string }>) {
  const { conversationId, projectId } = props.params;
  const visible = useDockPanelVisible(props.api);
  const open = useOpenGitTab(props.containerApi, conversationId, projectId);
  if (!conversationId || !projectId) return null;
  return (
    <ChangesView
      conversationId={conversationId}
      projectId={projectId}
      visible={visible}
      onOpen={open}
    />
  );
}

function addFilesPanel(
  api: DockviewApi,
  conversationId: string | undefined,
  projectId: string | undefined,
  label: string
): void {
  const existing = api.getPanel('files');
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id: 'files',
    component: 'files',
    title: label,
    params: { conversationId, projectId },
  });
}

function FilesPanel(props: IDockviewPanelProps<{ conversationId?: string; projectId?: string }>) {
  const visible = useDockPanelVisible(props.api);
  const { conversationId, projectId } = props.params;
  if (!conversationId || !projectId) return null;
  return <FilesView conversationId={conversationId} projectId={projectId} visible={visible} />;
}

/** 移动设备：设备标签 + 实时画面；面板可见且属于当前会话时才挂载（视频流不白跑）。 */
function MobileDevicesPanel({ api }: IDockviewPanelProps) {
  const { visible, conversationId } = useContext(PanelContext);
  const [active, setActive] = useState(api.isVisible && api.isActive);
  useEffect(() => {
    const update = () => setActive(api.isVisible && api.isActive);
    const visibility = api.onDidVisibilityChange(update);
    const activation = api.onDidActiveChange(update);
    update();
    return () => {
      visibility.dispose();
      activation.dispose();
    };
  }, [api]);
  if (!visible || !active || !conversationId) return null;
  return <DevicesPane key={conversationId} conversationId={conversationId} />;
}

function addBtwPanel(
  api: DockviewApi,
  conversationId: string | undefined,
  projectId: string | undefined,
  label: string
): void {
  const count = api.panels.filter((panel) => panel.id.startsWith('btw:')).length;
  api.addPanel({
    id: `btw:${crypto.randomUUID()}`,
    component: 'btw',
    title: count === 0 ? label : `${label} ${count + 1}`,
    params: { conversationId, projectId },
  });
}

function BtwPanel(props: IDockviewPanelProps<{ conversationId?: string; projectId?: string }>) {
  const { conversationId } = props.params;
  if (!conversationId) return null;
  return <BtwView conversationId={conversationId} panelApi={props.api} />;
}

function addContextPanel(
  api: DockviewApi,
  conversationId: string | undefined,
  projectId: string | undefined,
  label: string
): void {
  const existing = api.getPanel('context');
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id: 'context',
    component: 'context',
    title: label,
    params: { conversationId, projectId },
  });
}

function ContextPanel(props: IDockviewPanelProps<{ conversationId?: string; projectId?: string }>) {
  const { conversationId } = props.params;
  if (!conversationId) return null;
  return <ContextSideView conversationId={conversationId} />;
}

function addMemoryPanel(
  api: DockviewApi,
  conversationId: string | undefined,
  projectId: string | undefined,
  label: string
): void {
  const existing = api.getPanel('memory');
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id: 'memory',
    component: 'memory',
    title: label,
    params: { conversationId, projectId },
  });
}

function MemoryPanel(props: IDockviewPanelProps<{ conversationId?: string; projectId?: string }>) {
  return <MemorySideView projectId={props.params.projectId} />;
}

function addBrowserPanel(
  api: DockviewApi,
  conversationId: string | undefined,
  projectId: string | undefined,
  label: string,
  tabId?: string
): void {
  const id = tabId ?? `browser:${crypto.randomUUID()}`;
  const existing = api.getPanel(id);
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id,
    component: 'browser',
    title: label,
    params: { conversationId, projectId },
  });
}

function BrowserPanel(props: IDockviewPanelProps<{ conversationId?: string; projectId?: string }>) {
  const { conversationId, projectId } = props.params;
  const visible = useDockPanelVisible(props.api);
  if (!conversationId) return null;
  return (
    <BrowserView
      conversationId={conversationId}
      projectId={projectId}
      panelApi={props.api}
      active={visible}
    />
  );
}

function DesignDockPanel(props: IDockviewPanelProps<{ conversationId: string }>) {
  const { visible, designSessionId } = useContext(PanelContext);
  const [active, setActive] = useState(props.api.isActive && props.api.isVisible);
  useEffect(() => {
    const update = () => setActive(props.api.isActive && props.api.isVisible);
    update();
    const a = props.api.onDidActiveChange(update);
    const v = props.api.onDidVisibilityChange(update);
    return () => {
      a.dispose();
      v.dispose();
    };
  }, [props.api]);
  return (
    <DesignPanel
      conversationId={designSessionId ?? props.params.conversationId}
      active={Boolean(visible && active)}
    />
  );
}

function useDesignAvailable(conversationId?: string, sessionId = conversationId): boolean {
  const cwd = useDesignCwd(sessionId);
  const available = useDesignRegistry((state) =>
    Boolean(state.ui[`visible:${cwd}:${CANVAS_TAB_ID}`])
  );
  const attached = useSidePanelStore((state) =>
    Boolean(state.layouts[conversationId ?? '']?.panels?.design)
  );
  return Boolean(cwd && (available || attached));
}

/** 设计 tab 上的「在新窗口打开画布」：多个项目各占一个画布，互不排队。 */
function DesignPopOutButton({ active, sessionId }: { active: boolean; sessionId?: string }) {
  const { t } = useI18n();
  const open = useOpenDesignWindow();
  if (!sessionId) return null;
  return (
    <button
      type="button"
      data-slot="design-pop-out"
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-control hover:text-foreground focus-visible:opacity-100',
        !active && 'opacity-0 group-hover/tab:opacity-100'
      )}
      aria-label={t('Open canvas in new window')}
      title={t('Open canvas in new window')}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        open(sessionId);
      }}
    >
      <AppWindow className="h-3 w-3" />
    </button>
  );
}

function closeGroupTabs(
  api: IDockviewPanelHeaderProps['api'],
  kind: Exclude<TabCloseKind, 'saved'>
): void {
  const ordered = api.group.panels.map((panel) => panel.id);
  const closing = new Set(idsToClose(ordered, api.id, kind));
  for (const panel of [...api.group.panels]) {
    if (closing.has(panel.id)) requestSidePanelTabClose(panel.api);
  }
}

function addPluginViewPanel(
  api: DockviewApi,
  conversationId: string | undefined,
  view: PluginViewRef,
  group?: IDockviewHeaderActionsProps['group']
): void {
  if (view.location === 'activitybar') return;
  const id = `plugin:${view.pluginId}:${view.id}`;
  const existing = api.getPanel(id);
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id,
    component: 'plugin',
    title: view.title,
    params: {
      conversationId,
      pluginId: view.pluginId,
      ...(view.icon ? { pluginIcon: view.icon } : {}),
      viewId: view.id,
    },
    ...(group ? { position: { referenceGroup: group } } : {}),
  });
}

function PluginViewPanel(
  props: IDockviewPanelProps<{ conversationId?: string; pluginId?: string; viewId?: string }>
) {
  const { conversationId, pluginId, viewId } = props.params;
  return pluginId && viewId ? (
    <PluginView pluginId={pluginId} viewId={viewId} sessionId={conversationId ?? null} />
  ) : null;
}

function PluginAuthoringPanel({ api, params }: IDockviewPanelProps<PluginAuthoringPanelParams>) {
  const { conversationId, visible } = useContext(PanelContext);
  useLayoutEffect(
    () => (conversationId ? pinSidePanelDock(conversationId) : undefined),
    [conversationId]
  );
  const { t } = useI18n();
  const projectPath = useSettingsStore(
    (s) => s.projects.find((project) => project.id === params.projectId)?.path
  );
  const current = useSessionsStore((s) => {
    const session = s.conversations[params.sessionId];
    return (
      !!session &&
      session.projectId === params.projectId &&
      !session.worktreeMissing &&
      (session.worktree?.path ?? projectPath) === params.cwd
    );
  });
  const [active, setActive] = useState(api.isActive && api.isVisible);
  useEffect(() => {
    const update = () => setActive(api.isActive && api.isVisible);
    update();
    const visibility = api.onDidVisibilityChange(update);
    const activation = api.onDidActiveChange(update);
    return () => {
      visibility.dispose();
      activation.dispose();
    };
  }, [api]);
  const [openedId, setOpenedId] = useState<string>();
  const showing = visible && active && params.sessionId === conversationId;
  if (showing && openedId !== params.id) setOpenedId(params.id);
  if (params.sessionId !== conversationId || (!showing && openedId !== params.id)) return null;
  return current ? (
    <div className="h-full" hidden={!showing}>
      <PluginAuthoringPane key={params.id} {...params} />
    </div>
  ) : (
    <p role="status" className="p-5 text-muted-foreground text-sm">
      {t(
        'This plugin draft belongs to a different workspace. Open plugin authoring again from Extensions.'
      )}
    </p>
  );
}

/** 与 CoworkerTabs 同款 chip:圆角、selection 激活、hover 出关闭 */
function SidePanelTab(
  props: IDockviewPanelHeaderProps<{
    favicon?: string | null;
    pluginId?: string;
    pluginIcon?: string;
  }>
) {
  const { t } = useI18n();
  const { conversationId, designSessionId } = useContext(PanelContext);
  const [active, setActive] = useState(props.api.isActive);
  const [title, setTitle] = useState(props.api.title ?? '');
  const [favicon, setFavicon] = useState<string | null>(props.params.favicon ?? null);
  const [faviconBroken, setFaviconBroken] = useState(false);
  useEffect(() => {
    const a = props.api.onDidActiveChange(() => setActive(props.api.isActive));
    const t = props.api.onDidTitleChange(() => setTitle(props.api.title ?? ''));
    const p = props.api.onDidParametersChange((params) => {
      const next =
        params && typeof params === 'object' && 'favicon' in params
          ? ((params as { favicon?: string | null }).favicon ?? null)
          : (props.api.getParameters()?.favicon ?? null);
      setFavicon(next ?? null);
      setFaviconBroken(false);
    });
    return () => {
      a.dispose();
      t.dispose();
      p.dispose();
    };
  }, [props.api]);
  const isBrowser = props.api.id === 'browser' || props.api.id.startsWith('browser:');
  const tab = (
    <div
      className={cn(
        'group/tab relative flex h-[calc(28rem/14)] min-w-0 items-center gap-[calc(6rem/14)] rounded-[calc(6rem/14)] pr-1.5 pl-2.5 text-[calc(12rem/14)] transition-colors',
        active
          ? 'bg-secondary font-medium text-foreground'
          : 'text-muted-foreground hover:bg-secondary/50 hover:text-foreground'
      )}
    >
      {props.api.id === 'changes' ||
      props.api.id === TURN_DIFF_PANEL ||
      props.api.id.startsWith('git:') ? (
        <GitCompare className="h-3 w-3 shrink-0" />
      ) : props.api.id === 'files' ? (
        <FolderOpen className="h-3 w-3 shrink-0" />
      ) : props.api.id === PLUGIN_AUTHORING_PANEL ? (
        <FileCode2 className="h-3 w-3 shrink-0" />
      ) : isFileCitationPanel(props.api.id) ? (
        <FileTypeIcon name={title} className="h-3 w-3 shrink-0" />
      ) : props.api.id === 'mobile-devices' ? (
        <Smartphone className="h-3 w-3 shrink-0" />
      ) : props.api.id.startsWith('btw:') ? (
        <MessageCircle className="h-3 w-3 shrink-0" />
      ) : props.api.id === 'context' ? (
        <Layers className="h-3 w-3 shrink-0" />
      ) : props.api.id === 'memory' ? (
        <BookOpen className="h-3 w-3 shrink-0" />
      ) : isSubagentPanel(props.api.id) ? (
        <Bot className="h-3 w-3 shrink-0" />
      ) : props.api.id === SWARM_PANEL ? (
        <PixelBee kind="queen" color={SWARM_COORDINATOR_COLOR} staticIcon size={14} />
      ) : props.api.id === 'design' ? (
        <PanelsTopLeft className="h-3 w-3 shrink-0" />
      ) : props.api.id.startsWith('plugin:') && props.params.pluginId ? (
        <PluginIcon
          pluginId={props.params.pluginId}
          icon={props.params.pluginIcon}
          className="h-3 w-3 shrink-0 object-contain"
        />
      ) : props.api.id.startsWith('plugin:') ? (
        <Puzzle className="h-3 w-3 shrink-0" />
      ) : isBrowser && favicon && !faviconBroken ? (
        <img
          src={favicon}
          alt=""
          className="h-3 w-3 shrink-0"
          onError={() => setFaviconBroken(true)}
        />
      ) : isBrowser ? (
        <Globe className="h-3 w-3 shrink-0" />
      ) : (
        <SquareTerminal className="h-3 w-3 shrink-0" />
      )}
      <span className="max-w-32 truncate">
        {props.api.id === 'design'
          ? t('Design')
          : props.api.id === 'mobile-devices'
            ? t('Mobile devices')
            : props.api.id === TURN_DIFF_PANEL
              ? t('Turn Diff')
              : props.api.id === SWARM_PANEL
                ? t('Swarm')
                : title}
      </span>
      {props.api.id === 'design' && (
        <DesignPopOutButton
          active={active}
          sessionId={
            designSessionId ??
            (props.params as { conversationId?: string }).conversationId ??
            conversationId
          }
        />
      )}
      <button
        type="button"
        className={cn(
          'flex size-[calc(18rem/14)] shrink-0 items-center justify-center rounded-[calc(4rem/14)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:opacity-100',
          !active && 'opacity-0 group-hover/tab:opacity-100'
        )}
        aria-label={t('Close')}
        title={t('Close')}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          requestSidePanelTabClose(props.api);
        }}
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
  return (
    <ContextMenu>
      <ContextMenuTrigger render={tab as ReactElement<Record<string, unknown>>} />
      <ContextMenuPopup className="min-w-40">
        <ContextMenuItem onClick={() => closeGroupTabs(props.api, 'self')}>
          {t('Close')}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => closeGroupTabs(props.api, 'others')}>
          {t('Close others')}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => closeGroupTabs(props.api, 'right')}>
          {t('Close tabs to the right')}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => closeGroupTabs(props.api, 'all')}>
          {t('Close all')}
        </ContextMenuItem>
      </ContextMenuPopup>
    </ContextMenu>
  );
}

function NewTabMenu({
  onNewTerminal,
  onNewChanges,
  onNewFiles,
  onNewBrowser,
  onNewMobileDevices,
  onNewBtw,
  onNewContext,
  onNewMemory,
  onNewDesign,
  onNewPluginView,
  compact,
}: {
  onNewTerminal: () => void;
  onNewChanges: () => void;
  onNewFiles: () => void;
  onNewBrowser: () => void;
  onNewMobileDevices: () => void;
  onNewBtw: () => void;
  onNewContext: () => void;
  onNewMemory: () => void;
  onNewDesign?: () => void;
  onNewPluginView?: (view: PluginViewRef) => void;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const pluginViews = sidebarPluginViews(usePluginViews());
  return (
    <Menu>
      <MenuTrigger
        className={cn(
          'flex items-center justify-center rounded-[calc(6rem/14)] text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground',
          compact
            ? 'size-[calc(26rem/14)]'
            : 'h-8 gap-1.5 rounded-md border border-dashed px-3 text-sm hover:border-solid'
        )}
        aria-label={t('New tab')}
      >
        <Plus className={compact ? 'size-[calc(14rem/14)]' : 'h-4 w-4'} />
        {!compact && <span>{t('New tab')}</span>}
      </MenuTrigger>
      <MenuPopup align={compact ? 'end' : 'center'} className="min-w-36">
        <MenuItem onClick={onNewTerminal}>
          <SquareTerminal className="h-4 w-4" />
          {t('Terminal')}
        </MenuItem>
        <MenuItem onClick={onNewChanges}>
          <GitCompare className="h-4 w-4" />
          {t('Changes')}
        </MenuItem>
        <MenuItem onClick={onNewFiles}>
          <FolderOpen className="h-4 w-4" />
          {t('Files')}
        </MenuItem>
        <MenuItem onClick={onNewBrowser}>
          <Globe className="h-4 w-4" />
          {t('Browser')}
        </MenuItem>
        <MenuItem onClick={onNewMobileDevices}>
          <Smartphone className="h-4 w-4" />
          {t('Mobile devices')}
        </MenuItem>
        {onNewDesign && (
          <MenuItem onClick={onNewDesign}>
            <PanelsTopLeft className="h-4 w-4" />
            {t('Design')}
          </MenuItem>
        )}
        <MenuItem onClick={onNewBtw}>
          <MessageCircle className="h-4 w-4" />
          {t('Btw')}
        </MenuItem>
        <MenuItem onClick={onNewContext}>
          <Layers className="h-4 w-4" />
          {t('Context & todos')}
        </MenuItem>
        <MenuItem onClick={onNewMemory}>
          <BookOpen className="h-4 w-4" />
          {t('Memory')}
        </MenuItem>
        {onNewPluginView &&
          pluginViews.map((view) => (
            <MenuItem key={`${view.pluginId}:${view.id}`} onClick={() => onNewPluginView(view)}>
              <PluginIcon
                pluginId={view.pluginId}
                icon={view.icon}
                className="h-4 w-4 shrink-0 object-contain"
              />
              {pluginViewLabel(view)}
            </MenuItem>
          ))}
      </MenuPopup>
    </Menu>
  );
}

function SidePanelHeaderActions({
  containerApi,
  group,
}: {
  containerApi: DockviewApi;
  group?: IDockviewHeaderActionsProps['group'];
}) {
  const { t } = useI18n();
  const { conversationId, designSessionId, projectId } = useContext(PanelContext);
  const fullscreen = useSidePanelStore((s) => s.fullscreen);
  // 常驻 Dock 只关心自己会话的宽度，切换其它会话不应刷新隐藏的标题栏。
  const expanded = useSidePanelStore((s) =>
    conversationId ? isSidePanelExpanded(s.uiByConversation[conversationId]) : false
  );
  // 「展开」= 面板拉满 + 收起项目栏，会话区保留；真正的全屏只走快捷键
  const expandLabel = fullscreen
    ? t('Exit side panel fullscreen')
    : expanded
      ? t('Restore side panel width')
      : t('Widen side panel');
  const designAvailable = useDesignAvailable(conversationId, designSessionId);
  return (
    <div className="flex h-full items-center gap-0.5 pl-1">
      <button
        type="button"
        className="flex size-[calc(26rem/14)] items-center justify-center rounded-[calc(6rem/14)] text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
        onClick={toggleSidePanelExpand}
        aria-label={expandLabel}
        title={expandLabel}
      >
        {fullscreen || expanded ? (
          <Minimize2 className="h-3.5 w-3.5" />
        ) : (
          <Maximize2 className="h-3.5 w-3.5" />
        )}
      </button>
      <NewTabMenu
        compact
        onNewDesign={
          designAvailable
            ? () =>
                addSidePanelDesign({
                  conversationId: designSessionId ?? conversationId,
                  title: t('Design'),
                  width: 'max',
                })
            : undefined
        }
        onNewPluginView={(view) => addPluginViewPanel(containerApi, conversationId, view, group)}
        onNewTerminal={() => {
          if (group) {
            containerApi.addPanel({
              id: crypto.randomUUID(),
              component: 'terminal',
              title: nextTerminalTitle(containerApi, t('Terminal')),
              params: { conversationId, projectId },
              position: { referenceGroup: group },
            });
            return;
          }
          addTerminalPanel(containerApi, conversationId, projectId, t('Terminal'));
        }}
        onNewChanges={() => addChangesPanel(containerApi, conversationId, projectId, t('Changes'))}
        onNewFiles={() => addFilesPanel(containerApi, conversationId, projectId, t('Files'))}
        onNewBrowser={() => addBrowserPanel(containerApi, conversationId, projectId, t('Browser'))}
        onNewMobileDevices={() =>
          revealMobileDevicesPanel(containerApi, group ? { referenceGroup: group } : undefined)
        }
        onNewBtw={() => {
          if (group) {
            const count = containerApi.panels.filter((panel) => panel.id.startsWith('btw:')).length;
            containerApi.addPanel({
              id: `btw:${crypto.randomUUID()}`,
              component: 'btw',
              title: count === 0 ? t('Btw') : `${t('Btw')} ${count + 1}`,
              params: { conversationId, projectId },
              position: { referenceGroup: group },
            });
            return;
          }
          addBtwPanel(containerApi, conversationId, projectId, t('Btw'));
        }}
        onNewContext={() =>
          addContextPanel(containerApi, conversationId, projectId, t('Context & todos'))
        }
        onNewMemory={() => addMemoryPanel(containerApi, conversationId, projectId, t('Memory'))}
      />
      <button
        type="button"
        className="flex size-[calc(26rem/14)] items-center justify-center rounded-[calc(6rem/14)] text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
        onClick={() => {
          const store = useSidePanelStore.getState();
          if (store.fullscreen) store.setFullscreen(false);
          store.toggleOpen();
        }}
        aria-label={t('Collapse side panel')}
        title={t('Collapse side panel')}
      >
        <PanelRightClose className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** 空态水印:无任何 tab 时的新建入口 */
function Watermark(props: IWatermarkPanelProps) {
  const { t } = useI18n();
  const { conversationId, designSessionId, projectId } = useContext(PanelContext);
  const designAvailable = useDesignAvailable(conversationId, designSessionId);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[var(--workbench-header-height)] shrink-0 items-center justify-end border-b border-line bg-background px-2.5">
        <div aria-hidden="true" className="side-panel-empty-drag flex-1" />
        <SidePanelHeaderActions containerApi={props.containerApi} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-background px-6 text-center">
        <p className="text-sm text-muted-foreground">
          {t('No tabs yet. Create one to get started.')}
        </p>
        <NewTabMenu
          onNewDesign={
            designAvailable
              ? () =>
                  addSidePanelDesign({
                    conversationId: designSessionId ?? conversationId,
                    title: t('Design'),
                    width: 'max',
                  })
              : undefined
          }
          onNewPluginView={(view) => addPluginViewPanel(props.containerApi, conversationId, view)}
          onNewTerminal={() =>
            addTerminalPanel(props.containerApi, conversationId, projectId, t('Terminal'))
          }
          onNewChanges={() =>
            addChangesPanel(props.containerApi, conversationId, projectId, t('Changes'))
          }
          onNewFiles={() =>
            addFilesPanel(props.containerApi, conversationId, projectId, t('Files'))
          }
          onNewBrowser={() =>
            addBrowserPanel(props.containerApi, conversationId, projectId, t('Browser'))
          }
          onNewMobileDevices={() => revealMobileDevicesPanel(props.containerApi)}
          onNewBtw={() => addBtwPanel(props.containerApi, conversationId, projectId, t('Btw'))}
          onNewContext={() =>
            addContextPanel(props.containerApi, conversationId, projectId, t('Context & todos'))
          }
          onNewMemory={() =>
            addMemoryPanel(props.containerApi, conversationId, projectId, t('Memory'))
          }
        />
      </div>
    </div>
  );
}

/** 每个分组 tab 条右侧的 + 按钮:新 tab 落在该组 */
function GroupRightActions(props: IDockviewHeaderActionsProps) {
  return <SidePanelHeaderActions containerApi={props.containerApi} group={props.group} />;
}

const DOCK_COMPONENTS = {
  terminal: TerminalPanel,
  changes: ChangesPanel,
  'git-view': GitWorkbench,
  files: FilesPanel,
  [FILE_CITATION_PANEL]: FileCitationView,
  [TURN_DIFF_PANEL]: TurnDiffPanel,
  [SWARM_PANEL]: SwarmPanel,
  [PLUGIN_AUTHORING_PANEL]: PluginAuthoringPanel,
  'mobile-devices': MobileDevicesPanel,
  browser: BrowserPanel,
  design: DesignDockPanel,
  btw: BtwPanel,
  context: ContextPanel,
  memory: MemoryPanel,
  'subagent-session': SubagentPanel,
  plugin: PluginViewPanel,
};

const themeListeners = new Set<() => void>();
let themeObserver: MutationObserver | undefined;

function subscribeTheme(listener: () => void) {
  themeListeners.add(listener);
  if (!themeObserver) {
    themeObserver = new MutationObserver(() => {
      for (const notify of themeListeners) notify();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }
  return () => {
    themeListeners.delete(listener);
    if (themeListeners.size === 0) {
      themeObserver?.disconnect();
      themeObserver = undefined;
    }
  };
}

/** applyAppTheme 切换根元素的 dark class；同一窗口的常驻 Dock 共用观察器。 */
function useIsDark(): boolean {
  return useSyncExternalStore(subscribeTheme, () =>
    document.documentElement.classList.contains('dark')
  );
}

const MountedConversationDock = memo(function MountedConversationDock({
  conversationId,
  hidden,
  visible,
}: {
  conversationId: string;
  hidden: boolean;
  visible: boolean;
}) {
  const projectId = useSessionsStore((s) => s.conversations[conversationId]?.projectId);
  if (!projectId) return null;
  return (
    <div className={cn('absolute inset-0', hidden && 'hidden')}>
      <ConversationDock conversationId={conversationId} projectId={projectId} visible={visible} />
    </div>
  );
});

const ConversationDock = memo(function ConversationDock({
  conversationId,
  projectId,
  visible,
}: {
  conversationId: string;
  projectId: string;
  visible: boolean;
}) {
  const isDark = useIsDark();
  const designSessionId =
    useSessionsStore((state) => viewedDesignSessionId(state.conversations, conversationId)) ??
    conversationId;
  const context = useMemo(
    () => ({ conversationId, designSessionId, projectId, visible }),
    [conversationId, designSessionId, projectId, visible]
  );
  const [dockApi, setDockApi] = useState<DockviewApi | null>(null);
  const cleanupDock = useRef<(() => void) | null>(null);
  // DockviewReact 在 passive cleanup 中 dispose；必须更早屏蔽它触发的 remove/layout。
  useLayoutEffect(
    () => () => {
      cleanupDock.current?.();
      cleanupDock.current = null;
    },
    []
  );
  const pluginViews = usePluginViews();
  // Updating a plugin's location also removes its previously persisted right-hand tabs.
  useEffect(() => {
    for (const view of activitybarPluginViews(pluginViews)) {
      dockApi?.getPanel(`plugin:${view.pluginId}:${view.id}`)?.api.close();
    }
  }, [dockApi, pluginViews]);

  const onReady = (event: DockviewReadyEvent) => {
    cleanupDock.current?.();
    bindSidePanelDock(conversationId, event.api);
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__dockviewApi = event.api;
    }
    const saved = useSidePanelStore.getState().layouts[conversationId];
    const layout = sanitizeSidePanelLayout(saved, new Set(Object.keys(DOCK_COMPONENTS)));
    let ignoreEmptySave = Boolean(saved) && !layout;
    if (layout) {
      try {
        event.api.fromJSON(layout);
      } catch {
        // 布局与当前版本不兼容:从空态开始，且不要把空 dock 写回把旧布局盖掉
        ignoreEmptySave = true;
      }
    }
    const stop = observeSidePanelDock(conversationId, event.api, ignoreEmptySave);
    cleanupDock.current = () => {
      stop();
      if (import.meta.env.DEV) {
        const debug = window as unknown as Record<string, unknown>;
        if (debug.__dockviewApi === event.api) delete debug.__dockviewApi;
      }
    };
    setDockApi(event.api);
  };

  return (
    <PanelContext.Provider value={context}>
      <div className="enso-side-dock h-full">
        <DockviewReact
          components={DOCK_COMPONENTS}
          defaultTabComponent={SidePanelTab}
          watermarkComponent={Watermark}
          rightHeaderActionsComponent={GroupRightActions}
          theme={isDark ? themeDark : themeLight}
          onReady={onReady}
        />
      </div>
    </PanelContext.Provider>
  );
});

export function SidePanel({
  width: preferredWidth,
  drag,
  workspaceHidden = false,
}: {
  width: number;
  drag?: PanelDrag;
  /** Workspace pages hide the dock without dropping browser subscriptions or layout. */
  workspaceHidden?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const { t } = useI18n();
  const conversationId = useSessionsStore((s) => s.activeId);
  const open = useSidePanelStore((s) =>
    conversationId ? Boolean(s.uiByConversation[conversationId]?.open) : false
  );
  const fullscreen = useSidePanelStore((s) => s.fullscreen);
  useEffect(() => {
    const stopProgress = window.electronAPI.browser.onState?.(
      ({ conversationId, tabId, state }) => {
        updateBrowserProgress(conversationId, tabId, state.automation);
      }
    );
    const stopReveal = window.electronAPI.browser.onReveal((event) => {
      addSidePanelBrowser({
        conversationId: event.conversationId,
        tabId: event.tabId,
        background: true,
      });
    });
    const stopClosed = window.electronAPI.browser.onTabClosed((event) => {
      updateBrowserProgress(event.conversationId, event.tabId);
      closeSidePanelBrowser(event.conversationId, event.tabId);
    });
    void window.electronAPI.browser.restoreTabs();
    return () => {
      stopProgress?.();
      stopReveal();
      stopClosed();
    };
  }, []);
  useEffect(
    () =>
      useSessionsStore.subscribe((state, prev) => {
        if (directoryRevision(state.conversations) === directoryRevision(prev.conversations))
          return;
        for (const id of Object.keys(prev.conversations)) {
          if (!state.conversations[id]) disposeConversationResources(id);
        }
      }),
    []
  );
  const [mountedIds, setMountedIds] = useState<string[]>([]);
  const pins = useSyncExternalStore(subscribeDockPins, getPinnedDockIds);
  const missing = useSessionsStore((s) => mountedIds.some((id) => !s.conversations[id]));
  const [cover, setCover] = useState(fullscreen);
  const [workspaceW, setWorkspaceW] = useState(0);
  const width = resolveSidePanelWidth(preferredWidth, workspaceW);
  const asideRef = useRef<HTMLElement>(null);
  const [widthAnim, setWidthAnim] = useState({
    id: conversationId,
    from: conversationId,
  });
  if (conversationId !== widthAnim.id) {
    setWidthAnim({ id: conversationId, from: widthAnim.id });
  }
  if (fullscreen && !cover) setCover(true);
  useEffect(() => {
    const parent = asideRef.current?.parentElement;
    if (!parent) return;
    const update = () => setWorkspaceW(parent.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(parent);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (widthAnim.from === widthAnim.id) return;
    setWidthAnim((s) => (s.from === s.id ? s : { ...s, from: s.id }));
  }, [widthAnim.from, widthAnim.id]);
  /**
   * 内容层固定为目标宽度、左对齐，而不是 w-full 跟随 aside：
   * dockview 的 resize 回调在 ResizeObserver 里又套了一层 rAF，至少滞后一帧；
   * aside 展开态是透明的（给 Browser 挖孔），若内容跟着 aside 逐帧重排，
   * 弹簧过冲/打开首帧时 aside 比内容宽出来的那一条就会露出没有面板遮罩的裸壁纸。
   * 全屏 cover 态 aside 本身是实底，内容照常铺满。border-l 占 1px，内容按 content-box 扣掉。
   */
  const contentW = cover ? undefined : Math.max(0, width - 2);
  const activeId = conversationId;
  const skipWidthAnim = shouldSkipSidePanelWidthAnim({
    resizing: drag === 'resize',
    conversationId: widthAnim.id ?? undefined,
    previousConversationId: widthAnim.from ?? undefined,
  });
  const targetW = fullscreen ? workspaceW || width : open ? width : 0;
  const live = missing
    ? mountedIds.filter((id) => useSessionsStore.getState().conversations[id])
    : mountedIds;
  const visibleIds = updateSidePanelMountPool(live, {
    activeId: activeId && useSessionsStore.getState().conversations[activeId] ? activeId : null,
    open,
    pending: !!activeId && !open && hasPendingReveal(activeId),
    pinnedIds: pins,
  });
  if (visibleIds !== mountedIds) setMountedIds(visibleIds);

  return (
    <>
      {cover && !workspaceHidden ? (
        <div className="shrink-0" style={{ width }} aria-hidden />
      ) : null}
      <motion.aside
        ref={asideRef}
        data-slot="side-panel"
        data-enso="side-panel"
        data-workbench-pane={open || cover ? '' : undefined}
        initial={false}
        animate={{ width: targetW }}
        style={
          cover
            ? undefined
            : {
                flexBasis: drag === 'resize' && open ? width : undefined,
                maxWidth: `max(0px, calc(100% - ${CHAT_MIN_WIDTH + SIDE_PANEL_HANDLE_WIDTH}px))`,
              }
        }
        transition={sidePanelWidthTransition({
          skip: skipWidthAnim || !!reducedMotion,
          cover,
          snap: drag === 'snap',
        })}
        onAnimationComplete={() => {
          if (!fullscreen) setCover(false);
        }}
        className={cn(
          'min-h-0 flex-col overflow-hidden',
          workspaceHidden ? 'hidden' : 'flex',
          // 平时透明让底层挖孔透出 guest；全屏盖在 ChatView 上、收起动画中必须实底
          open && !cover ? 'bg-transparent' : 'bg-panel',
          cover ? 'absolute inset-0 z-10' : 'relative shrink-0'
        )}
      >
        {open && !cover && contentW !== undefined ? (
          // 过冲补条：只盖 [内容右边缘, aside 右边缘]，稳态宽度为 0，不会压到 Browser 挖孔
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 bg-panel"
            style={{ left: contentW }}
          />
        ) : null}
        <div
          data-workbench-panel-content=""
          inert={!open}
          className={cn('relative flex h-full min-h-0 flex-col', cover && 'w-full')}
          style={contentW !== undefined ? { width: contentW } : undefined}
        >
          {visibleIds.length > 0 ? (
            <div className="relative min-h-0 flex-1">
              {visibleIds.map((id) => (
                <MountedConversationDock
                  key={id}
                  conversationId={id}
                  hidden={id !== activeId}
                  visible={id === activeId && open && !workspaceHidden}
                />
              ))}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
              {t('Select a conversation to use the side panel.')}
            </div>
          )}
        </div>
      </motion.aside>
    </>
  );
}
