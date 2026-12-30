import {
  type CollisionDetection,
  DndContext,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { extensionEntryIdForRow, extensionKindForCategory } from '@shared/settingsDeepLink';
import { PanelRight, Search } from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';
import { AppRail } from '@/components/app/AppRail';
import { BackgroundLayer } from '@/components/app/BackgroundLayer';
import { SidebarToggleIcon } from '@/components/app/NavIcons';
import { TitleBar } from '@/components/app/TitleBar';
import { UpdateRailItem } from '@/components/app/UpdateRailItem';
import { usePanelDrag } from '@/components/app/usePanelDrag';
import { requestOpenChatFind } from '@/components/chat/ChatFindBar';
import { ChatView } from '@/components/chat/ChatView';
import { composerDrafts } from '@/components/chat/composerDraft';
import { bindComposerDraftCleanup } from '@/components/chat/composerDraftCleanup';
import { requestFocusComposer } from '@/components/chat/composerMentionBridge';
import { ResizeHandle } from '@/components/chat/ResizeHandle';
import { Sidebar } from '@/components/chat/Sidebar';
import { type ExtensionPageRequest, ExtensionsPage } from '@/components/extensions/ExtensionsPage';
import { isExtensionsSessionNavigation } from '@/components/extensions/extensionNavigation';
import { MemoryWorkspace } from '@/components/memory/MemoryWorkspace';
import { OauthCredentialBootstrap } from '@/components/oauth/OauthCredentialBootstrap';
import { Onboarding } from '@/components/onboarding/Onboarding';
import { WorkspaceSearchDialog } from '@/components/search/WorkspaceSearchDialog';
import { SidePanel } from '@/components/sidepanel/SidePanel';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { ToastProvider } from '@/components/ui/toast';
import { DesignRuntimeHost } from '@/features/design/DesignRuntimeHost';
import { DesignWindowRelay } from '@/features/design/DesignWindowRelay';
import { useDesignRegistry } from '@/features/design/host/registry';
import { useTranslation as useDesignTranslation } from '@/features/design/host/translation';
import {
  closeDesignGallery,
  isDesignGalleryAvailable,
  isDesignSessionSelection,
  openDesignGallery,
} from '@/features/design/host/workspace-view';
import { DesignGallery, DesignGalleryHeader } from '@/features/design/mounts/DesignGallery';
import { DesignGlobalSlots } from '@/features/design/mounts/DesignGlobalSlots';
import { GALLERY_VIEW_ID } from '@/features/design/vetta/src/tab-ids';
import { ImageStudio } from '@/features/imageStudio/ImageStudio';
import { useImageStudioStore } from '@/features/imageStudio/store';
import { useAutoArchiveScan } from '@/hooks/useAutoArchiveScan';
import { useBackgroundImage } from '@/hooks/useBackgroundImage';
import { useDockBadge } from '@/hooks/useDockBadge';
import { useGenerationStallTimeout } from '@/hooks/useGenerationStallTimeout';
import { useWindowsWindowChrome } from '@/hooks/useWindowsWindowChrome';
import { useI18n } from '@/i18n';
import { effectiveKeybindings, eventToBinding, isEventInSidePanel } from '@/lib/keybindings';
import {
  addSidePanelBtw,
  addSidePanelMobileDevices,
  addSidePanelTerminal,
  closeActiveSidePanelTab,
} from '@/lib/sidePanelDock';
import { cn } from '@/lib/utils';
import { PluginNotices } from '@/plugins/PluginNotices';
import { PluginThemeHost } from '@/plugins/PluginThemeHost';
import { PluginUiHost } from '@/plugins/PluginUiHost';
import { PluginWorkspacePage } from '@/plugins/PluginWorkspacePage';
import { SessionActivityAttributes } from '@/plugins/SessionActivityAttributes';
import { usePluginViews } from '@/plugins/viewBridge';
import {
  activitybarPluginViews,
  closePluginWorkspace,
  openPluginWorkspace,
  usePluginWorkspace,
} from '@/plugins/workspaceViews';
import { initDevices } from '@/stores/devices';
import { bindPairCatalogSync } from '@/stores/pairCatalog';
import { useSessionsStore } from '@/stores/sessions';
import {
  newSidebarConversationProjectId,
  type SidebarView,
} from '@/stores/sessions/sidebarDirectory';
import { runSessionClean } from '@/stores/sessions/storageClean';
import { useSettingsStore } from '@/stores/settings';
import { flushElectronPersist } from '@/stores/settings/storage';
import { sidebarDragState, useSidebarStore } from '@/stores/sidebar';
import { useSidePanelStore } from '@/stores/sidePanel';
import {
  CHAT_MIN_WIDTH,
  resolveSidePanelWidth,
  SIDE_PANEL_HANDLE_WIDTH,
  SIDE_PANEL_MIN_WIDTH,
  sidePanelDragSidebar,
} from '@/stores/sidePanel/width';

/** 碰撞策略:光标所在的落点优先(否则会话行的大矩形会把置顶条/输入框让给重叠面积更大的项目块) */
const dndCollision: CollisionDetection = (args) => {
  const withPointer = pointerWithin(args);
  return withPointer.length > 0 ? withPointer : rectIntersection(args);
};

const WIDTH_KEY = 'enso-sidebar-width';
const MIN_WIDTH = 200;
const MAX_WIDTH = 420;

export default function App() {
  const onboarded = useSettingsStore((s) => s.onboarded);
  const workspaceLayout = useSettingsStore((s) => s.workspaceLayout);
  useBackgroundImage();
  useGenerationStallTimeout();
  useAutoArchiveScan();
  useDockBadge();
  useEffect(() => bindComposerDraftCleanup(useSessionsStore.subscribe, composerDrafts.delete), []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [extensionRequest, setExtensionRequest] = useState<ExtensionPageRequest>();
  const extensionRequestSerial = useRef(0);
  const extensionNavigationMounted = useRef(false);
  const closeWorkspacePage = useCallback(() => {
    closePluginWorkspace();
    setExtensionsOpen(false);
    setMemoryOpen(false);
    setExtensionRequest(undefined);
    closeDesignGallery();
    useImageStudioStore.getState().setOpen(false);
  }, []);
  useEffect(() => {
    const api = window.electronAPI.window;
    // Renderer HMR 可能先于 Main/preload 重启，旧实例不订阅尚未提供的导航能力。
    if (
      typeof api.onExtensionsDeepLink !== 'function' ||
      typeof api.consumeExtensionsDeepLink !== 'function'
    )
      return;
    extensionNavigationMounted.current = true;
    const consume = () => {
      void api.consumeExtensionsDeepLink().then((link) => {
        // StrictMode 会清理后立即重订阅；首个异步消费结果仍属于这次挂载，不能丢掉。
        if (!link || !extensionNavigationMounted.current) return;
        closeDesignGallery();
        closePluginWorkspace();
        setMemoryOpen(false);
        useImageStudioStore.getState().setOpen(false);
        setExtensionRequest({
          serial: ++extensionRequestSerial.current,
          pluginId: link.pluginId,
          pluginInstallUrl: link.pluginInstallUrl,
          // 旧设置深链（技能 / MCP / 插件）改投扩展页：带上类型与条目，落在对应筛选和详情上。
          kind: extensionKindForCategory(link.category) ?? undefined,
          entryId: extensionEntryIdForRow(link.category, link.rowId) ?? undefined,
        });
        setExtensionsOpen(true);
      });
    };
    const off = api.onExtensionsDeepLink(consume);
    consume();
    return () => {
      extensionNavigationMounted.current = false;
      off();
    };
  }, []);
  const [closeRequestId, setCloseRequestId] = useState<string | null>(null);
  useWindowsWindowChrome();
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(saved) && saved >= MIN_WIDTH ? Math.min(saved, MAX_WIDTH) : 264;
  });
  const collapsed = useSidebarStore((s) => s.collapsed);
  const sidebarAuto = useSidebarStore((s) => s.auto);
  const toggleSidebar = useSidebarStore((s) => s.toggle);
  const [sidebarView, setSidebarView] = useState<SidebarView>('projects');
  const { t } = useI18n();
  const activeConversationId = useSessionsStore((s) => s.activeId);
  const pluginViews = usePluginViews();
  const pluginWorkspace = usePluginWorkspace();
  const activeTabId = useSessionsStore((s) =>
    s.activeId ? s.conversations[s.activeId]?.activeTabId : undefined
  );
  const lastSessionSelection = useRef({ id: activeConversationId, tab: activeTabId });
  // Explicit session navigation leaves the workspace view; stream/status updates do not.
  useEffect(() => {
    const previous = lastSessionSelection.current;
    if (previous.id !== activeConversationId || previous.tab !== activeTabId) closeDesignGallery();
    if (isExtensionsSessionNavigation(previous, { id: activeConversationId, tab: activeTabId })) {
      closePluginWorkspace();
      setExtensionsOpen(false);
      setMemoryOpen(false);
      setExtensionRequest(undefined);
    }
    lastSessionSelection.current = { id: activeConversationId, tab: activeTabId };
  }, [activeConversationId, activeTabId]);
  const activeProjectId = useSessionsStore((s) =>
    s.activeId ? s.conversations[s.activeId]?.projectId : undefined
  );
  const scratchProjectId = useSettingsStore(
    (s) => s.projects.find((project) => project.kind === 'scratch')?.id
  );
  // 搜索、通知等选到另一类会话时跟随选中项；手动切页和 切换工作台保留当前页。
  useEffect(() => {
    if (!activeConversationId || !activeProjectId) return;
    setSidebarView(activeProjectId === scratchProjectId ? 'conversations' : 'projects');
  }, [activeConversationId, activeProjectId, scratchProjectId]);
  const sideOpen = useSidePanelStore((s) =>
    activeConversationId ? Boolean(s.uiByConversation[activeConversationId]?.open) : false
  );
  const sideWidth = useSidePanelStore(
    (s) => s.uiByConversation[activeConversationId ?? '']?.width ?? s.lastWidth
  );
  const sideFullscreen = useSidePanelStore((s) => s.fullscreen);
  const toggleSidePanel = useSidePanelStore((s) => s.toggleOpen);
  useEffect(() => {
    if (sideFullscreen && !sideOpen) useSidePanelStore.getState().setFullscreen(false);
  }, [sideOpen, sideFullscreen]);
  useEffect(() => {
    document.documentElement.classList.add('enso-main-shell');
    return () => document.documentElement.classList.remove('enso-main-shell');
  }, []);
  useEffect(() => window.electronAPI.app.onCloseRequest(setCloseRequestId), []);
  // 移动设备列表由设备主机推送；没有设备桥时这里什么都不订阅。
  // agent 打开设备时把它所在的会话面板摆到前面，工具承诺的「就在对话旁边」才成立。
  useEffect(() => initDevices((sessionId) => addSidePanelMobileDevices(sessionId)), []);
  useEffect(
    () =>
      window.electronAPI.app.onFlushPersist((requestId) => {
        void flushElectronPersist().finally(() => {
          window.electronAPI.app.respondFlushPersist(requestId);
        });
      }),
    []
  );
  const respondClose = (action: 'cancel' | 'quit' | 'tray') => {
    const requestId = closeRequestId;
    if (!requestId) return;
    setCloseRequestId(null);
    window.electronAPI.app.respondCloseRequest(requestId, { action });
  };
  const sidebarDrag = usePanelDrag();
  const { motion: sideDrag, move: moveSide, onResizingChange: setSideResizing } = usePanelDrag();
  const workspaceRef = useRef<HTMLDivElement>(null);
  const projectSidebarRef = useRef<HTMLDivElement>(null);
  const sidebarWidthRef = useRef(width);
  /** 面板已到上限后继续往左拖的累计距离；一次拖拽结束清零 */
  const sideOverflowRef = useRef(0);
  const handleSideResize = useCallback(
    (deltaX: number) => {
      const workspace = workspaceRef.current;
      if (!workspace) return;
      const side = useSidePanelStore.getState();
      const studio = useImageStudioStore.getState();
      const id = useSessionsStore.getState().activeId;
      const preferred = studio.open
        ? studio.historyWidth
        : ((id ? side.uiByConversation[id]?.width : undefined) ?? side.lastWidth);
      const nudgeWidth = studio.open ? studio.nudgeHistoryWidth : side.nudgeWidth;
      const sidebar = useSidebarStore.getState();
      // 项目栏收起 / 展开带宽度动画：按动画结束后的工作区宽度算，拖动不被半途的宽度截住
      const aside =
        projectSidebarRef.current ??
        document.querySelector<HTMLElement>('[data-slot="image-studio-sidebar"]');
      const settle = (collapsed: boolean) =>
        workspace.clientWidth +
        (aside?.getBoundingClientRect().width ?? 0) -
        (collapsed ? 0 : sidebarWidthRef.current);
      const workspaceWidth = settle(sidebar.collapsed);
      const visible = resolveSidePanelWidth(preferred, workspaceWidth);
      // 图片历史栏只复用原来的上限联动，不参与会话面板的拖拽收展。
      const step = studio.open
        ? { delta: -deltaX, toggle: false }
        : moveSide(
            visible,
            Math.min(visible, SIDE_PANEL_MIN_WIDTH),
            -deltaX,
            Boolean(id && side.uiByConversation[id]?.open)
          );
      if (step.toggle) side.toggleOpen();
      if (step.delta === 0) return;
      const drag = sidePanelDragSidebar({
        visible,
        delta: step.delta,
        workspaceWidth,
        overflow: sideOverflowRef.current,
        sidebar: sidebarDragState(sidebar),
        sidebarWidth: sidebarWidthRef.current,
      });
      sideOverflowRef.current = drag.overflow;
      if (drag.action === 'collapse') {
        sidebar.autoCollapse();
        // 手柄补到鼠标位置：旧上限 + 越界总距离
        const grown = settle(true);
        const target = resolveSidePanelWidth(
          workspaceWidth - CHAT_MIN_WIDTH - SIDE_PANEL_HANDLE_WIDTH + (drag.catchUp ?? 0),
          grown
        );
        nudgeWidth(target - resolveSidePanelWidth(preferred, grown), grown);
        return;
      }
      if (drag.action === 'restore') sidebar.autoRestore();
      nudgeWidth(step.delta, workspaceWidth);
    },
    [moveSide]
  );
  const handleSideResizing = useCallback(
    (resizing: boolean) => {
      sideOverflowRef.current = 0;
      setSideResizing(resizing);
    },
    [setSideResizing]
  );

  useEffect(() => {
    localStorage.setItem(WIDTH_KEY, String(width));
  }, [width]);

  useEffect(
    () =>
      window.electronAPI.window.onAgentComposerPrefill((prefill) => {
        closeWorkspacePage();
        useSessionsStore.getState().prefillAgent(prefill.typeKey, prefill.prompt);
      }),
    [closeWorkspacePage]
  );

  useEffect(
    () =>
      window.electronAPI.resources.onSessionsCleanRequest(({ requestId, request }) => {
        void runSessionClean(request)
          .catch(() => 0)
          .then((removed) => window.electronAPI.resources.sessionsCleanDone(requestId, removed));
      }),
    []
  );

  // 手机第二屏：会话目录/项目/provider 只在 renderer，绑定后 debounce 同步给 main
  useEffect(() => {
    bindPairCatalogSync();
  }, []);

  const activePluginView = pluginWorkspace
    ? activitybarPluginViews(pluginViews).find(
        (view) => view.pluginId === pluginWorkspace.pluginId && view.id === pluginWorkspace.viewId
      )
    : undefined;
  const pluginActive = !!activePluginView;
  const designEnabled = useSettingsStore((s) => s.designEnabled);
  const galleryAvailable = isDesignGalleryAvailable({
    designEnabled,
  });
  const workspaceView = useDesignRegistry((s) => s.ui.workspaceView);
  const galleryActive = galleryAvailable && workspaceView === GALLERY_VIEW_ID && !pluginActive;
  const studioOpen = useImageStudioStore((s) => s.open);
  const studioHistoryOpen = useImageStudioStore((s) => s.historyOpen);
  const studioTitle = useImageStudioStore((s) =>
    s.activeId ? s.sessions[s.activeId]?.title : undefined
  );
  const studioActive = studioOpen && !galleryActive && !pluginActive;
  const extensionsActive = extensionsOpen && !galleryActive && !studioActive && !pluginActive;
  const memoryActive =
    memoryOpen && !galleryActive && !studioActive && !pluginActive && !extensionsActive;
  const splitWorkspace = workspaceLayout === 'panes';
  const activePanelOpen = studioActive ? studioHistoryOpen : sideOpen;
  // 与 Code 共用自动收放：只恢复为当前面板临时收起的侧栏，不覆盖用户手动收起。
  useEffect(() => {
    if (!activePanelOpen && sidebarAuto) useSidebarStore.getState().autoRestore();
  }, [activePanelOpen, sidebarAuto]);
  const integratedNavigation = splitWorkspace && !collapsed;
  const macSplitWorkspace = splitWorkspace && window.electronAPI.env.platform === 'darwin';
  const sidebarTitleBar = macSplitWorkspace && !collapsed;
  const inlineTitleBar =
    macSplitWorkspace &&
    collapsed &&
    !galleryActive &&
    !extensionsActive &&
    !memoryActive &&
    !pluginActive &&
    (studioActive || !sideFullscreen);
  useEffect(() => {
    if (!pluginWorkspace) return;
    setExtensionsOpen(false);
    setMemoryOpen(false);
    setExtensionRequest(undefined);
    closeDesignGallery();
    useImageStudioStore.getState().setOpen(false);
  }, [pluginWorkspace]);
  useEffect(() => {
    if (galleryActive) useImageStudioStore.getState().setOpen(false);
  }, [galleryActive]);
  useEffect(() => {
    if (galleryActive) {
      closePluginWorkspace();
      setExtensionsOpen(false);
      setMemoryOpen(false);
      setExtensionRequest(undefined);
    }
  }, [galleryActive]);
  const { t: designT } = useDesignTranslation();
  useEffect(() => {
    if (!galleryAvailable) closeDesignGallery();
  }, [galleryAvailable]);
  // Code 会话通知点击：当前在远程节点时先切回本机，会话由 sessions store 选中
  useEffect(
    () =>
      window.electronAPI.agent.onFocusSession((sessionId) => {
        if (useSessionsStore.getState().conversations[sessionId]) {
          closeWorkspacePage();
        }
      }),
    [closeWorkspacePage]
  );

  const handleResize = useCallback((deltaX: number) => {
    const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, sidebarWidthRef.current + deltaX));
    sidebarWidthRef.current = next;
    setWidth(next);
  }, []);

  const handleSidebarResize = (deltaX: number) => {
    const sidebar = useSidebarStore.getState();
    const step = sidebarDrag.move(sidebarWidthRef.current, MIN_WIDTH, deltaX, !sidebar.collapsed);
    if (step.delta !== 0) handleResize(step.delta);
    if (step.toggle) sidebar.toggle();
  };

  // 全局快捷键(可在设置中改绑):折叠侧栏 / 打开设置 / 新对话 / coworker 标签切换
  const keybindings = useSettingsStore((s) => s.keybindings);
  useEffect(() => {
    const bindings = effectiveKeybindings(keybindings);
    // 主会话 + coworker 循环切换;无 coworker 时不动
    const cycleTab = (direction: 1 | -1) => {
      closeWorkspacePage();
      const sessions = useSessionsStore.getState();
      const parent = sessions.activeId ? sessions.conversations[sessions.activeId] : null;
      if (!parent) return;
      const tabs: (string | undefined)[] = [undefined, ...(parent.coworkerIds ?? [])];
      if (tabs.length <= 1) return;
      // activeTabId 指向已删 coworker 时 indexOf = -1,+1 后回落主会话
      const current = tabs.indexOf(parent.activeTabId);
      sessions.selectTab(parent.id, tabs[(current + direction + tabs.length) % tabs.length]);
    };
    const startNewConversation = () => {
      closeWorkspacePage();
      const sessions = useSessionsStore.getState();
      const active = sessions.activeId ? sessions.conversations[sessions.activeId] : null;
      const projectId = newSidebarConversationProjectId(
        useSettingsStore.getState().projects,
        active?.projectId,
        sidebarView
      );
      if (projectId) void sessions.newConversation(projectId);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const pressed = eventToBinding(e);
      if (!pressed) return;
      // 图片工作台接管自己的新建、输入和右侧栏快捷键，不能落到隐藏的 Code 会话。
      if (
        useImageStudioStore.getState().open &&
        [
          'new-conversation',
          'new-side-tab',
          'next-tab',
          'prev-tab',
          'toggle-side-panel',
          'toggle-side-panel-fullscreen',
          'new-btw-tab',
          'close-side-tab',
          'find-in-chat',
          'focus-composer',
        ].some((key) => pressed === bindings[key as keyof typeof bindings])
      )
        return;
      if (
        (extensionsActive ||
          pluginActive ||
          useDesignRegistry.getState().ui.workspaceView === GALLERY_VIEW_ID) &&
        [
          'toggle-side-panel',
          'toggle-side-panel-fullscreen',
          'new-btw-tab',
          'close-side-tab',
          'find-in-chat',
          'focus-composer',
        ].some((key) => pressed === bindings[key as keyof typeof bindings])
      )
        return;
      if (pressed === bindings['toggle-sidebar']) {
        e.preventDefault();
        useSidebarStore.getState().toggle();
      } else if (pressed === bindings['open-settings']) {
        e.preventDefault();
        void window.electronAPI.window.openSettings();
      } else if (pressed === bindings['new-conversation']) {
        e.preventDefault();
        startNewConversation();
      } else if (pressed === bindings['new-side-tab']) {
        e.preventDefault();
        if (isEventInSidePanel(e.target)) addSidePanelTerminal();
        else startNewConversation();
      } else if (pressed === bindings['new-btw-tab']) {
        e.preventDefault();
        addSidePanelBtw();
      } else if (pressed === bindings['next-tab']) {
        e.preventDefault();
        cycleTab(1);
      } else if (pressed === bindings['prev-tab']) {
        e.preventDefault();
        cycleTab(-1);
      } else if (pressed === bindings['toggle-side-panel']) {
        e.preventDefault();
        useSidePanelStore.getState().toggleOpen();
      } else if (pressed === bindings['toggle-side-panel-fullscreen']) {
        e.preventDefault();
        useSidePanelStore.getState().toggleFullscreen();
      } else if (pressed === bindings['close-side-tab']) {
        e.preventDefault();
        closeActiveSidePanelTab();
      } else if (pressed === bindings['focus-composer']) {
        e.preventDefault();
        requestFocusComposer();
      } else if (pressed === bindings['find-in-chat']) {
        e.preventDefault();
        requestOpenChatFind();
      } else if (pressed === bindings['search-workspace']) {
        e.preventDefault();
        closeWorkspacePage();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeWorkspacePage, extensionsActive, pluginActive, keybindings, sidebarView]);

  useEffect(() => {
    if (
      !sideOpen ||
      !sideFullscreen ||
      galleryActive ||
      extensionsActive ||
      memoryActive ||
      studioActive ||
      pluginActive
    )
      return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      useSidePanelStore.getState().setFullscreen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [
    sideOpen,
    sideFullscreen,
    galleryActive,
    extensionsActive,
    memoryActive,
    studioActive,
    pluginActive,
  ]);

  // 拖拽：侧栏项目排序 / 会话拖入 Composer / 拖到 Pinned 区。
  // 6px 启动阈值：行点击与行内按钮不受影响。onDragEnd 在 Sidebar 的 useDndMonitor 里。
  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  );

  // 从其他工作台回到普通会话。
  const codeRail = splitWorkspace
    ? undefined
    : {
        active:
          !studioActive && !galleryActive && !extensionsActive && !memoryActive && !pluginActive,
        onToggle: () => {
          closeWorkspacePage();
        },
      };
  const openWorkspaceSearch = () => {
    closeWorkspacePage();
    setSearchOpen(true);
  };
  const sidebarLabel = t(collapsed ? 'Expand sidebar' : 'Collapse sidebar');
  const sidebarTitleActions = splitWorkspace ? (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={sidebarLabel}
        title={sidebarLabel}
        aria-pressed={!collapsed}
        onClick={toggleSidebar}
      >
        <SidebarToggleIcon className="size-[18px]" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t('Search anything')}
        title={t('Search anything')}
        onClick={openWorkspaceSearch}
      >
        <Search />
      </Button>
    </div>
  ) : undefined;
  // 图片历史、画廊标题操作和 Code 右侧面板开关。
  const viewActions = studioActive ? (
    <button
      type="button"
      className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      aria-label={t('Image history')}
      title={t('Image history')}
      aria-pressed={studioHistoryOpen}
      onClick={() => useImageStudioStore.getState().toggleHistory()}
    >
      <PanelRight className="size-4" />
    </button>
  ) : galleryActive ? (
    <DesignGalleryHeader side="right" />
  ) : extensionsActive || pluginActive ? undefined : (
    <button
      type="button"
      className={cn(
        'flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-accent/50',
        sideOpen ? 'text-foreground' : 'text-muted-foreground'
      )}
      onClick={toggleSidePanel}
      aria-label={t('Toggle side panel')}
      title={t('Toggle side panel')}
      aria-pressed={sideOpen}
    >
      <PanelRight className="h-4 w-4" />
    </button>
  );

  const appRail = (
    <AppRail
      placement={splitWorkspace ? 'sidebar-links' : 'rail'}
      sidebarCollapsed={pluginActive || splitWorkspace ? undefined : collapsed}
      onToggleSidebar={pluginActive || splitWorkspace ? undefined : toggleSidebar}
      onOpenSearch={openWorkspaceSearch}
      designGallery={
        galleryAvailable
          ? {
              label: designT('gallery.nav.label'),
              active: galleryActive,
              onToggle: () => {
                if (galleryActive) closeDesignGallery();
                else {
                  closeWorkspacePage();
                  openDesignGallery();
                }
              },
            }
          : undefined
      }
      imageStudio={{
        active: studioActive,
        onToggle: () => {
          const next = !studioActive;
          closeWorkspacePage();
          useImageStudioStore.getState().setOpen(next);
        },
      }}
      memoryWorkspace={{
        active: memoryActive,
        onToggle: () => {
          const next = !memoryActive;
          closeWorkspacePage();
          setMemoryOpen(next);
        },
      }}
      codeWorkspace={codeRail}
      pluginViews={activitybarPluginViews(pluginViews).map((view) => ({
        ...view,
        active:
          pluginActive &&
          activePluginView?.pluginId === view.pluginId &&
          activePluginView?.id === view.id,
        onToggle: () => {
          const selected =
            pluginActive &&
            activePluginView?.pluginId === view.pluginId &&
            activePluginView?.id === view.id;
          closeWorkspacePage();
          if (!selected) openPluginWorkspace(view, activeConversationId);
        },
      }))}
    />
  );

  return (
    // 不能给外壳刷实底：浏览器 guest 沉到 workbench 之下时，这里任何不透明像素都会盖住挖孔
    <div
      data-enso="canvas"
      data-workspace-layout={splitWorkspace ? 'panes' : 'classic'}
      data-workbench-inline-title={inlineTitleBar ? '' : undefined}
      className="relative isolate flex h-screen flex-col text-foreground"
      style={{ '--workspace-sidebar-width': `${width}px` } as CSSProperties}
    >
      <PluginThemeHost />
      <PluginUiHost />
      <SessionActivityAttributes />
      <PluginNotices />
      <DesignRuntimeHost />
      <DesignWindowRelay />
      <DesignGlobalSlots />
      {/* 全局 toast 出口（addToast 依赖；不挂则静默失效） */}
      <ToastProvider />
      <BackgroundLayer />
      <OauthCredentialBootstrap />
      <TitleBar
        alignTrafficLights={macSplitWorkspace}
        className={cn(
          macSplitWorkspace &&
            'absolute inset-s-[var(--workbench-card-gap)] top-(--workbench-title-top) z-20 h-[var(--workbench-header-height)] pl-(--workbench-corner-inset)',
          sidebarTitleBar && 'w-[calc(var(--workspace-sidebar-width)-var(--workbench-card-gap))]',
          macSplitWorkspace && collapsed && 'w-(--workbench-corner-width)'
        )}
        leading={
          sidebarTitleActions ?? (galleryActive ? <DesignGalleryHeader side="left" /> : undefined)
        }
        heading={
          // 标题栏不再重复品牌字；只有图片工作台 / 扩展页给出自己的标题
          studioActive ? (
            <span className="truncate text-[calc(13rem/14)] font-medium">
              {studioTitle || t('Image studio')}
            </span>
          ) : pluginActive ? (
            <span className="truncate font-medium text-sm">{activePluginView?.title}</span>
          ) : extensionsActive ? (
            <span className="truncate font-medium text-sm">{t('Extensions')}</span>
          ) : undefined
        }
        actions={splitWorkspace ? <UpdateRailItem placement="title-bar" /> : viewActions}
      />
      {/* 外壳：图标轨 + 侧栏铺在外壳底色上，工作区是浮在外壳里的一块圆角卡片
          （留缝、圆角与裁切见 globals.css 的 workbench-card 规则）。 */}
      <div
        className={cn(
          'flex min-h-0 flex-1',
          macSplitWorkspace && collapsed && !inlineTitleBar && 'pt-(--workbench-title-bottom)'
        )}
      >
        {!splitWorkspace && appRail}
        <DndContext sensors={dndSensors} collisionDetection={dndCollision}>
          {/* 分栏工作台共用项目栏；经典布局的工作台仍可接管整块内容区。 */}
          {(splitWorkspace || (!galleryActive && !pluginActive && !studioActive)) && (
            <>
              <div
                ref={projectSidebarRef}
                className={cn(
                  'flex min-h-0 shrink-0',
                  macSplitWorkspace && 'pt-(--workbench-title-bottom)'
                )}
                onClickCapture={(event) => {
                  if (isDesignSessionSelection(event.target)) closeWorkspacePage();
                }}
              >
                <Sidebar
                  width={collapsed ? undefined : width}
                  collapsed={collapsed}
                  drag={sidebarDrag.motion ?? (sideDrag && 'snap')}
                  view={sidebarView}
                  onViewChange={(view) => {
                    closeWorkspacePage();
                    setSidebarView(view);
                  }}
                  extensionsActive={extensionsActive}
                  onToggleExtensions={() => {
                    closeWorkspacePage();
                    setExtensionRequest(undefined);
                    setExtensionsOpen(!extensionsActive);
                  }}
                  onOpenChat={closeWorkspacePage}
                  onOpenSearch={splitWorkspace ? undefined : openWorkspaceSearch}
                  workspaceLinks={splitWorkspace ? appRail : undefined}
                  navigationFooter={
                    integratedNavigation ? <AppRail placement="sidebar-footer" /> : undefined
                  }
                />
              </div>
              {/* 收起后隐藏但保留本次手势，直到松手或失焦。 */}
              {(!collapsed || sidebarDrag.motion) && (
                <ResizeHandle
                  onResize={handleSidebarResize}
                  onResizingChange={sidebarDrag.onResizingChange}
                  className={collapsed ? 'hidden' : 'ml-[3px] -mr-[3px]'}
                />
              )}
            </>
          )}
          {/* 卡片底色由子面板各自提供，外层保持透明以便浏览器挖孔。 */}
          {studioActive ? (
            <ImageStudio
              collapsed={collapsed}
              sidebarWidth={width}
              onResize={handleResize}
              onHistoryResize={handleSideResize}
              onHistoryResizingChange={handleSideResizing}
              workspaceRef={workspaceRef}
              headerActions={splitWorkspace ? viewActions : undefined}
            />
          ) : (
            <div
              ref={workspaceRef}
              data-slot="workbench-main"
              data-enso="main"
              data-workbench-card=""
              data-workbench-split={galleryActive || pluginActive ? undefined : ''}
              data-side-panel-window-drag={macSplitWorkspace && sideOpen ? '' : undefined}
              className={cn(
                'relative flex min-h-0 min-w-0 flex-1 overflow-hidden',
                galleryActive && splitWorkspace && 'flex-col'
              )}
            >
              {galleryActive ? (
                <>
                  {splitWorkspace && <DesignGalleryHeader side="workspace" />}
                  <DesignGallery />
                </>
              ) : (
                <>
                  <div
                    data-workbench-pane=""
                    className={cn(
                      'min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
                      extensionsActive || pluginActive || memoryActive ? 'hidden' : 'flex'
                    )}
                  >
                    <ChatView
                      headerActions={splitWorkspace ? viewActions : undefined}
                      windowDragRegion={macSplitWorkspace}
                    />
                  </div>
                  {extensionsActive && (
                    <div
                      data-workbench-pane=""
                      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
                    >
                      <ExtensionsPage
                        onBack={closeWorkspacePage}
                        request={extensionRequest}
                        projectId={activeProjectId ?? null}
                      />
                    </div>
                  )}
                  {memoryActive && (
                    <div
                      data-workbench-pane=""
                      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
                    >
                      <MemoryWorkspace
                        onBack={closeWorkspacePage}
                        initialProjectId={activeProjectId ?? null}
                      />
                    </div>
                  )}
                  {pluginActive && activePluginView && pluginWorkspace && (
                    <PluginWorkspacePage
                      view={activePluginView}
                      sessionId={pluginWorkspace.sessionId}
                      onBack={closeWorkspacePage}
                    />
                  )}
                  {(sideOpen || sideDrag) &&
                    !sideFullscreen &&
                    !extensionsActive &&
                    !memoryActive &&
                    !pluginActive && (
                      <ResizeHandle
                        key={activeConversationId}
                        onResize={handleSideResize}
                        onResizingChange={handleSideResizing}
                        className={sideOpen ? 'w-[var(--workbench-card-gap)]' : 'hidden'}
                      />
                    )}
                  <SidePanel
                    width={sideWidth}
                    drag={sideDrag}
                    workspaceHidden={extensionsActive || pluginActive || memoryActive}
                  />
                </>
              )}
            </div>
          )}
        </DndContext>
      </div>
      {!onboarded && <Onboarding />}
      {searchOpen && <WorkspaceSearchDialog open={searchOpen} onOpenChange={setSearchOpen} />}
      <AlertDialog
        open={closeRequestId !== null}
        onOpenChange={(open) => {
          if (!open && closeRequestId) respondClose('cancel');
        }}
      >
        <AlertDialogPopup className="sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base">{t('Confirm exit')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                'Exit closes the app completely, so your phone can no longer connect. Minimize to tray keeps the app running in the background so your phone can still connect.'
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="bare">
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              {t('Cancel')}
            </AlertDialogClose>
            <Button size="sm" onClick={() => respondClose('tray')}>
              {t('Minimize to tray')}
            </Button>
            <Button variant="destructive" size="sm" onClick={() => respondClose('quit')}>
              {t('Exit')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
