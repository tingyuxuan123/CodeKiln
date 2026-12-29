import { BookOpen, Layers } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '@/components/ui/menu';
import { addToast } from '@/components/ui/toast';
import { viewedDesignSessionId } from '@/features/design/host/activity-route';
import {
  getDesignListing,
  subscribeDesignListing,
} from '@/features/design/vetta/src/vetd/design-listing';
import { useI18n } from '@/i18n';
import {
  addSidePanelBtw,
  addSidePanelChanges,
  addSidePanelContext,
  addSidePanelFiles,
  addSidePanelMemory,
  addSidePanelMobileDevices,
  focusOrAddSidePanelBrowser,
  focusOrAddSidePanelTerminal,
  openSidePanelPluginView,
} from '@/lib/sidePanelDock';
import { cn } from '@/lib/utils';
import { PluginIcon } from '@/plugins/PluginIcon';
import { usePluginViews } from '@/plugins/viewBridge';
import { sidebarPluginViews } from '@/plugins/workspaceViews';
import { useSessionsStore } from '@/stores/sessions';
import { useSettingsStore } from '@/stores/settings';
import { useSidePanelStore } from '@/stores/sidePanel';
import { pluginViewLabel } from './pluginViewLabel';
import {
  RailBrowserIcon,
  RailBtwIcon,
  RailChangesIcon,
  RailDesignIcon,
  RailDevicesIcon,
  RailFilesIcon,
  RailMoreIcon,
  RailTerminalIcon,
} from './SidePanelRailIcons';
import {
  countGitChangedFiles,
  countRunningTasks,
  formatRailBadge,
  relativeDesignPaths,
  shouldShowSidePanelRail,
} from './sidePanelRailState';

const BUTTON_CLASS =
  'relative flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring active:scale-[0.96]';

function RailBadge({ count, tone }: { count: number; tone: 'warning' | 'info' }) {
  const text = formatRailBadge(count);
  if (!text) return null;
  return (
    <span
      data-rail-badge={tone}
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[calc(10rem/14)] font-semibold leading-none tabular-nums shadow-xs',
        tone === 'warning' ? 'bg-warning text-warning-foreground' : 'bg-info text-info-foreground'
      )}
    >
      {text}
    </span>
  );
}

/**
 * 右侧面板收起态的悬浮快捷条：贴在对话区右上角（标题栏下方、避开滚动条），
 * 一键展开对应面板并实时显示 Git 改动文件数与运行中命令数；右侧面板展开时自动退场。
 */
export function SidePanelRail() {
  const { t } = useI18n();
  const { activeId, projectId, status, runningTasks } = useSessionsStore(
    useShallow((state) => {
      const { activeId } = state;
      const conversation = activeId ? state.conversations[activeId] : undefined;
      return {
        activeId,
        projectId: conversation?.projectId,
        status: conversation?.status,
        runningTasks: countRunningTasks(conversation?.backgroundTasks),
      };
    })
  );
  const sideOpen = useSidePanelStore((state) =>
    activeId ? Boolean(state.uiByConversation[activeId]?.open) : false
  );
  const project = useSettingsStore((state) =>
    projectId ? state.projects.find((entry) => entry.id === projectId) : undefined
  );
  const designEnabled = useSettingsStore((state) => state.designEnabled);
  const designSessionId = useSessionsStore((state) =>
    viewedDesignSessionId(state.conversations, state.activeId)
  );
  const designListing = useSyncExternalStore(subscribeDesignListing, getDesignListing);
  const pluginViews = sidebarPluginViews(usePluginViews());

  const visible = shouldShowSidePanelRail({ sideOpen, conversationId: activeId ?? undefined });
  const canQueryGit = Boolean(
    visible &&
      activeId &&
      projectId &&
      project &&
      project.kind !== 'ssh' &&
      project.kind !== 'scratch'
  );

  const [gitChanges, setGitChanges] = useState(0);
  const prevStatusRef = useRef<string | undefined>(undefined);
  const reqSeqRef = useRef(0);

  const refreshGitCount = useCallback(async () => {
    if (!canQueryGit || !activeId || !projectId) {
      setGitChanges(0);
      return;
    }
    const seq = ++reqSeqRef.current;
    try {
      const result = await window.electronAPI?.git?.status({
        conversationId: activeId,
        projectId,
      });
      if (seq !== reqSeqRef.current) return;
      setGitChanges(countGitChangedFiles(result));
    } catch {
      if (seq === reqSeqRef.current) setGitChanges(0);
    }
  }, [canQueryGit, activeId, projectId]);

  useEffect(() => {
    if (!canQueryGit) {
      setGitChanges(0);
      return;
    }
    void refreshGitCount();
    const onFocus = () => {
      void refreshGitCount();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      reqSeqRef.current += 1;
      window.removeEventListener('focus', onFocus);
    };
  }, [canQueryGit, refreshGitCount]);

  // Agent 刚跑完一轮（running → idle/error）立即同步一次 Git 变更角标
  useEffect(() => {
    const prev = prevStatusRef.current;
    const next = status;
    prevStatusRef.current = next;
    if (canQueryGit && prev === 'running' && next && next !== 'running') {
      void refreshGitCount();
    }
  }, [canQueryGit, status, refreshGitCount]);

  if (!visible || !activeId) return null;

  const designs = relativeDesignPaths(designListing, designSessionId ?? undefined, designEnabled);
  const openDesign = (rel: string) => {
    if (!designListing) return;
    void import('@/features/design/host/preview-files')
      .then(({ openDesignDirectory }) =>
        openDesignDirectory(designListing.sessionId, rel, designListing.cwd)
      )
      .catch(() => addToast({ type: 'error', title: t('Could not open the design canvas') }));
  };

  return (
    <nav
      data-slot="side-panel-rail"
      aria-label={t('Quick panel shortcuts')}
      className="pointer-events-auto absolute top-3 right-3.5 z-20 flex w-10 flex-col items-center gap-1 rounded-xl border border-border/80 bg-card/95 p-1 shadow-sm backdrop-blur-sm"
    >
      <button
        type="button"
        className={BUTTON_CLASS}
        aria-label={t('Files')}
        title={t('Files')}
        onClick={() => addSidePanelFiles({ title: t('Files') })}
      >
        <RailFilesIcon className="size-5" />
      </button>

      <button
        type="button"
        className={BUTTON_CLASS}
        aria-label={t('Changes')}
        title={gitChanges > 0 ? `${t('Changes')} (${formatRailBadge(gitChanges)})` : t('Changes')}
        onClick={() => addSidePanelChanges({ title: t('Changes') })}
      >
        <RailChangesIcon className="size-5" />
        <RailBadge count={gitChanges} tone="warning" />
      </button>

      <button
        type="button"
        className={BUTTON_CLASS}
        aria-label={t('Terminal')}
        title={
          runningTasks > 0 ? `${t('Terminal')} (${formatRailBadge(runningTasks)})` : t('Terminal')
        }
        onClick={() => focusOrAddSidePanelTerminal({ title: t('Terminal') })}
      >
        <RailTerminalIcon className="size-5" />
        <RailBadge count={runningTasks} tone="info" />
      </button>

      <button
        type="button"
        className={BUTTON_CLASS}
        aria-label={t('Browser')}
        title={t('Browser')}
        onClick={() => focusOrAddSidePanelBrowser({ title: t('Browser') })}
      >
        <RailBrowserIcon className="size-5" />
      </button>

      {designs.length === 1 && (
        <button
          type="button"
          className={BUTTON_CLASS}
          aria-label={t('Open canvas')}
          title={designs[0]}
          onClick={() => openDesign(designs[0])}
        >
          <RailDesignIcon className="size-5" />
        </button>
      )}

      {designs.length > 1 && designListing && (
        <Menu key={`${designListing.sessionId}:${designListing.cwd}`}>
          <MenuTrigger
            className={BUTTON_CLASS}
            aria-label={t('Open canvas')}
            title={t('Open canvas')}
          >
            <RailDesignIcon className="size-5" />
          </MenuTrigger>
          <MenuPopup align="end" side="left" className="max-w-72">
            {designs.map((rel) => (
              <MenuItem key={rel} title={rel} onClick={() => openDesign(rel)}>
                <span className="truncate">{rel.replace(/\.vetd$/i, '')}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}

      <div aria-hidden="true" className="my-0.5 h-px w-5 bg-border/80" />

      <Menu>
        <MenuTrigger
          className={BUTTON_CLASS}
          aria-label={t('More panels')}
          title={t('More panels')}
        >
          <RailMoreIcon className="size-5" />
        </MenuTrigger>
        <MenuPopup align="end" side="left" className="min-w-36">
          <MenuItem onClick={() => addSidePanelMobileDevices(activeId)}>
            <RailDevicesIcon className="size-4" />
            {t('Mobile devices')}
          </MenuItem>
          <MenuItem onClick={() => addSidePanelBtw({ title: t('Btw') })}>
            <RailBtwIcon className="size-4" />
            {t('Btw')}
          </MenuItem>
          <MenuItem onClick={() => addSidePanelContext({ title: t('Context & todos') })}>
            <Layers className="size-4" />
            {t('Context & todos')}
          </MenuItem>
          <MenuItem onClick={() => addSidePanelMemory({ title: t('Memory') })}>
            <BookOpen className="size-4" />
            {t('Memory')}
          </MenuItem>
          {pluginViews.map((view) => (
            <MenuItem
              key={`${view.pluginId}:${view.id}`}
              onClick={() =>
                openSidePanelPluginView({
                  conversationId: activeId,
                  pluginId: view.pluginId,
                  viewId: view.id,
                  title: view.title,
                })
              }
            >
              <PluginIcon
                pluginId={view.pluginId}
                icon={view.icon}
                className="size-4 shrink-0 object-contain"
              />
              {pluginViewLabel(view)}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </nav>
  );
}
