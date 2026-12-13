import {
  agentInstanceDisplayName,
  agentTypeDisplayName,
  effectiveDisabledBuiltinAgentTypes,
} from '@shared/builtinAgents';
import { coworkerTabTone } from '@shared/conversationDotTone';
import { BUILTIN_AGENT_TYPES } from '@shared/types/assets';
import {
  Bot,
  ChevronDown,
  Ellipsis,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import * as React from 'react';
import { ConversationTitleEdit } from '@/components/chat/ConversationTitleEdit';
import { reloadConversationFromMenu } from '@/components/chat/reloadConversationAction';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '@/components/ui/menu';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip';
import { useSubagentDirectory } from '@/hooks/useSubagentDirectory';
import { useI18n } from '@/i18n';
import { addSidePanelSubagent } from '@/lib/sidePanelDock';
import type { SubagentDirectoryEntry } from '@/lib/subagentTargets';
import { cn } from '@/lib/utils';
import { Z_INDEX } from '@/lib/z-index';
import { useSessionsStore } from '@/stores/sessions';
import { selectCoworkerTabConversations } from '@/stores/sessions/sidebarDirectory';
import { useSettingsStore } from '@/stores/settings';
import { ConfirmDialog } from './ConfirmDialog';
import {
  AgentStatusLabel,
  AgentTabIcon,
  agentTabState,
  SubagentPreview,
} from './SubagentObservation';
import { agentCardTitle, isDockAgentRunning } from './taskDock';

/** deltaMode=1 表示按行上报；取实际行高，取不到时用 16px 的常规行高。 */
function wheelLineHeightPx(el: HTMLElement): number {
  const parsed = Number.parseFloat(getComputedStyle(el).lineHeight);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16;
}

/** 观察页只改变本窗口的视图，不把 task / 已结束实例设为可发送的 activeTabId。 */
export function CoworkerTabs({
  parentId,
  displayedId,
  onObserve,
  windowDragRegion,
  trailing,
}: {
  parentId: string;
  displayedId: string;
  onObserve?: (id?: string) => void;
  windowDragRegion?: boolean;
  trailing?: React.ReactNode;
}) {
  const { t } = useI18n();
  const parentTitle = useSessionsStore((state) => state.conversations[parentId]?.title ?? '');
  const parentStarted = useSessionsStore(
    (state) => state.conversations[parentId]?.started === true
  );
  const parentReloading = useSessionsStore(
    (state) => state.conversations[parentId]?.reloading === true
  );
  const parentSpawning = useSessionsStore((state) =>
    Boolean(state.conversations[parentId]?.spawning)
  );
  const coworkers = useSessionsStore((state) =>
    selectCoworkerTabConversations(state.conversations, parentId)
  );
  const allCoworkers = useSessionsStore((state) =>
    selectCoworkerTabConversations(state.conversations, parentId, true)
  );
  const directory = useSubagentDirectory(parentId, Boolean(onObserve));
  const agentTypes = useSettingsStore((state) => state.agentTypes);
  const [hiddenTasks, setHiddenTasks] = React.useState<string[]>([]);
  const byId = new Map(directory.map((entry) => [entry.childConversationId, entry]));
  const interactiveIds = new Set(allCoworkers.map((item) => item.id));
  const visibleIds = new Set(coworkers.map((item) => item.id));
  const tabs = [
    ...allCoworkers.map((item) => {
      const entry = byId.get(item.id);
      const renamed = item.title && item.title !== item.child?.agentInstanceName;
      const name = item.title || item.child?.agentInstanceName || item.coworkerName || item.id;
      return {
        id: item.id,
        entry,
        interactive: true,
        canObserve: item.canObserve,
        reloading: item.reloading,
        spawning: item.spawning,
        label: renamed
          ? name
          : agentInstanceDisplayName(item.child?.agentTypeKey, agentCardTitle(name)),
        state: agentTabState(entry, coworkerTabTone(item)),
      } as const;
    }),
    ...directory
      .filter((entry) => !interactiveIds.has(entry.childConversationId))
      .map(
        (entry) =>
          ({
            id: entry.childConversationId,
            entry,
            interactive: false,
            canObserve: true,
            reloading: false,
            spawning: entry.status === 'starting',
            label: agentInstanceDisplayName(entry.agentTypeKey, agentCardTitle(entry.title)),
            state: agentTabState(entry),
          }) as const
      ),
  ];
  // 先排除手动关闭和后台维护，再为普通任务保留最近两项；活动、异常和当前页不占名额。
  const candidates = tabs.filter(({ id, entry, interactive, state }) => {
    if (displayedId === id) return true;
    if (interactive ? !visibleIds.has(id) : hiddenTasks.includes(id)) return false;
    if (!entry || state === 'attention' || state === 'waiting' || state === 'failed') return true;
    const role = agentTypeDisplayName(entry.agentTypeKey ?? '', agentTypes);
    return (
      entry.origin !== 'agent-tool' || (role !== 'llmdoc:reflector' && role !== 'llmdoc:recorder')
    );
  });
  const recent = candidates
    .filter(
      ({ entry, state }) =>
        entry?.mode === 'task' &&
        (state === 'completed' || state === 'stopped' || (entry.closed && state === 'idle'))
    )
    .slice(-2);
  const visible = candidates.filter(
    (tab) =>
      tab.id === displayedId ||
      tab.interactive ||
      tab.state === 'attention' ||
      tab.state === 'waiting' ||
      tab.state === 'failed' ||
      isDockAgentRunning(tab.entry) ||
      recent.includes(tab)
  );
  const hiddenAlert = tabs.find(
    (tab) => (tab.state === 'attention' || tab.state === 'waiting') && !visible.includes(tab)
  );
  const select = (tab?: (typeof tabs)[number]) => {
    if (tab && !tab.interactive) {
      setHiddenTasks((ids) => ids.filter((id) => id !== tab.id));
      onObserve?.(tab.id);
      return;
    }
    onObserve?.();
    useSessionsStore.getState().selectTab(parentId, tab?.id);
  };
  const close = (tab: (typeof tabs)[number]) => {
    if (tab.interactive) return useSessionsStore.getState().closeCoworkerTab(parentId, tab.id);
    setHiddenTasks((ids) => [...ids, tab.id]);
    if (displayedId === tab.id) select();
  };
  const [hiring, setHiring] = React.useState(false);
  const [dismissId, setDismissId] = React.useState<string | null>(null);
  const dismissTarget = allCoworkers.find((item) => item.id === dismissId);

  // 页签条横向溢出时，普通鼠标纵向滚轮也转成横向滚动，否则右侧页签被裁掉又发现不了。
  // React 的 onWheel 走 passive 监听无法 preventDefault，这里挂原生非 passive 监听；
  // 触控板横滑（deltaX）、Shift+滚轮和 Ctrl+滚轮缩放都保持原生，不重复映射。
  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (displayedId)
      scrollerRef.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [displayedId]);
  React.useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey) return;
      const { deltaX, deltaY, deltaMode } = event;
      // 只接管以纵向为主的滚轮；横向手势交给浏览器。
      if (deltaY === 0 || Math.abs(deltaX) >= Math.abs(deltaY)) return;
      const maxScrollLeft = scroller.scrollWidth - scroller.clientWidth;
      if (maxScrollLeft <= 0) return;
      const unit =
        deltaMode === 1 ? wheelLineHeightPx(scroller) : deltaMode === 2 ? scroller.clientWidth : 1;
      const next = Math.min(Math.max(scroller.scrollLeft + deltaY * unit, 0), maxScrollLeft);
      // 已到该方向的边界就放行，继续滚页面，不吞事件。
      if (next === scroller.scrollLeft) return;
      event.preventDefault();
      scroller.scrollLeft = next;
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, []);

  // 与上游一致的浅色胶囊页签：选中项用中性 secondary 底 + 前景色文字，未选中只在悬停出更淡的底。
  // 不用 muted：cloud-light 的 muted 与 background 几乎同色，胶囊会整体消失。
  const tabClass = (active: boolean) =>
    cn(
      'relative flex h-[calc(28rem/14)] min-w-0 shrink-0 items-center gap-[calc(6rem/14)] rounded-[calc(6rem/14)] px-[calc(9rem/14)] text-[calc(12rem/14)] transition-colors',
      active
        ? 'bg-secondary font-medium text-foreground'
        : 'text-muted-foreground hover:bg-secondary/50 hover:text-foreground'
    );

  return (
    <div
      data-slot="conversation-tabs"
      className="flex h-[var(--workbench-header-height)] shrink-0 items-center gap-[calc(4rem/14)] border-b border-line bg-background ps-[var(--workbench-header-start,calc(var(--spacing)*2.5))] pe-2.5"
    >
      <div
        data-slot="conversation-tab-scroller"
        ref={scrollerRef}
        className={cn(
          'flex min-w-0 items-center gap-[calc(4rem/14)] overflow-x-auto [scrollbar-width:none]',
          !windowDragRegion && 'flex-1'
        )}
      >
        <div
          role="tablist"
          aria-label={t('Conversations')}
          className="flex shrink-0 items-center gap-[calc(4rem/14)]"
        >
          <RenameableTab
            id={parentId}
            active={displayedId === parentId}
            // 会话标题只在页签里出现（标题栏只留品牌），双击仍可重命名
            label={parentTitle || t('New conversation')}
            className={tabClass(displayedId === parentId)}
            leading={<MessageCircle className="size-[calc(12rem/14)] shrink-0" />}
            reloadDisabled={parentReloading || parentSpawning}
            reloading={parentReloading}
            onSelect={() => select()}
          />
          {visible.map((coworker) => {
            const actionLabel = coworker.interactive
              ? t('Collaborator actions')
              : t('Subagent actions');
            const split = coworker.canObserve
              ? () =>
                  addSidePanelSubagent({
                    parentConversationId: parentId,
                    childConversationId: coworker.id,
                  })
              : undefined;
            return (
              <div key={coworker.id} className="group/tab relative shrink-0">
                <RenameableTab
                  id={coworker.id}
                  active={displayedId === coworker.id}
                  label={coworker.label}
                  preview={coworker.entry}
                  parentId={parentId}
                  readOnly={!coworker.interactive}
                  className={cn(
                    tabClass(displayedId === coworker.id),
                    displayedId !== coworker.id && 'group-hover/tab:text-foreground'
                  )}
                  leading={<Bot className="size-[calc(12rem/14)] shrink-0" />}
                  trailing={
                    // 预留操作位：状态点与悬停操作（⋯ / ×）共用同一条右缘槽位，
                    // 悬停时只换内容不拉宽页签，也不会压住标题文字。
                    <span
                      data-slot="tab-action-lane"
                      className="flex h-3 w-[calc(35rem/14)] shrink-0 items-center justify-end"
                    >
                      <span className="inline-flex items-center justify-center group-hover/tab:invisible group-focus-within/tab:invisible">
                        <AgentTabIcon state={coworker.state} />
                      </span>
                    </span>
                  }
                  reloadDisabled={coworker.reloading || coworker.spawning}
                  reloading={coworker.reloading}
                  onSelect={() => select(coworker)}
                  onViewProcess={split}
                  onCloseConversation={() => close(coworker)}
                  onDismiss={coworker.interactive ? () => setDismissId(coworker.id) : undefined}
                />
                <div
                  data-slot="tab-actions"
                  className="absolute top-1/2 right-[calc(2rem/14)] flex -translate-y-1/2 items-center gap-[calc(1rem/14)] opacity-0 transition-opacity focus-within:opacity-100 group-hover/tab:opacity-100"
                >
                  <Menu>
                    <MenuTrigger
                      aria-label={actionLabel}
                      title={actionLabel}
                      className="flex size-[calc(16rem/14)] items-center justify-center rounded-[calc(4rem/14)] text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <Ellipsis className="size-[calc(12rem/14)]" />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      {split && <MenuItem onClick={split}>{t('Open in side panel')}</MenuItem>}
                      <MenuItem onClick={() => close(coworker)}>
                        {t('Close conversation view')}
                      </MenuItem>
                      {coworker.interactive && (
                        <MenuItem variant="destructive" onClick={() => setDismissId(coworker.id)}>
                          {t('Dismiss collaborator')}
                        </MenuItem>
                      )}
                    </MenuPopup>
                  </Menu>
                  <button
                    type="button"
                    title={t('Close conversation view')}
                    aria-label={t('Close conversation view')}
                    data-coworker-close={coworker.id}
                    className="flex size-[calc(16rem/14)] items-center justify-center rounded-[calc(4rem/14)] text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={() => close(coworker)}
                  >
                    <X className="size-[calc(12rem/14)]" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <Menu>
        <MenuTrigger
          aria-label={t('Subagents')}
          title={t('Subagents')}
          className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          {hiddenAlert && <AgentTabIcon state={hiddenAlert.state} />}
          {tabs.length > visible.length && (
            <span className="tabular-nums">+{tabs.length - visible.length}</span>
          )}
          <ChevronDown className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end" className="w-72">
          <div className="max-h-[50vh] overflow-y-auto">
            {tabs.map((tab) => (
              <MenuItem key={tab.id} onClick={() => select(tab)}>
                <AgentTabIcon state={tab.state} />
                <span className="min-w-0 flex-1 truncate">{tab.label}</span>
                {tab.entry && (
                  <span className="text-[calc(11rem/14)] text-muted-foreground">
                    <AgentStatusLabel entry={tab.entry} />
                  </span>
                )}
              </MenuItem>
            ))}
          </div>
          <MenuItem disabled={!parentStarted} onClick={() => setHiring(true)}>
            <Plus className="size-3.5" />
            {t('Add collaborator')}
          </MenuItem>
        </MenuPopup>
      </Menu>
      {/* 窗口拖动只占剩余留白；页签溢出时此区缩为零，不拦截滚动或点击。 */}
      {windowDragRegion && <div aria-hidden="true" className="drag-region flex-1 self-stretch" />}
      {trailing}
      {hiring && <HireCoworkerDialog parentId={parentId} onClose={() => setHiring(false)} />}
      <ConfirmDialog
        open={Boolean(dismissTarget)}
        onOpenChange={(open) => {
          if (!open) setDismissId(null);
        }}
        title={t('Dismiss {{name}}?', {
          name: dismissTarget?.title || dismissTarget?.coworkerName || '',
        })}
        description={t(
          'This ends the collaborator session and stops its work. Closing a tab only hides the view.'
        )}
        confirmLabel={t('Dismiss collaborator')}
        onConfirm={() => {
          if (dismissTarget)
            void useSessionsStore.getState().dismissCoworkerFromUI(parentId, dismissTarget.id);
        }}
      />
    </div>
  );
}

function RenameableTab({
  id,
  active,
  label,
  renameTitle,
  readOnly,
  preview,
  parentId,
  className,
  leading,
  trailing,
  reloadDisabled,
  reloading,
  onSelect,
  onViewProcess,
  onCloseConversation,
  onDismiss,
}: {
  id: string;
  /** 当前正在显示的页签；选中态同时由 aria-selected 暴露给辅助技术 */
  active: boolean;
  label: string;
  /** 重命名时编辑的标题；缺省与 label 相同 */
  renameTitle?: string;
  readOnly?: boolean;
  preview?: SubagentDirectoryEntry;
  parentId?: string;
  className: string;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  /** 重读在途 / spawn 中禁用菜单项，避免与在途读取叠加 */
  reloadDisabled: boolean;
  reloading: boolean;
  onSelect: () => void;
  onViewProcess?: () => void;
  onCloseConversation?: () => void;
  onDismiss?: () => void;
}) {
  const { t } = useI18n();
  const [renaming, setRenaming] = React.useState(false);
  const tab = (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      className={className}
      onClick={() => {
        if (!renaming) onSelect();
      }}
      onDoubleClick={(e) => {
        if (readOnly) return;
        e.preventDefault();
        e.stopPropagation();
        setRenaming(true);
      }}
    >
      {leading}
      {renaming ? (
        <ConversationTitleEdit
          title={renameTitle ?? label}
          className="max-w-48 text-[calc(11rem/14)]"
          onCommit={(title) => {
            useSessionsStore.getState().renameConversation(id, title);
            setRenaming(false);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <span className="max-w-48 truncate">{label}</span>
      )}
      {trailing}
    </button>
  );
  return (
    <ContextMenu>
      {preview && !renaming ? (
        <Tooltip>
          <ContextMenuTrigger render={<TooltipTrigger delay={350} render={tab} />} />
          <TooltipPopup
            side="bottom"
            sideOffset={7}
            className="max-w-[min(22rem,90vw)] shadow-float motion-reduce:transition-none"
          >
            <SubagentPreview label={label} entry={preview} parentId={parentId} />
          </TooltipPopup>
        </Tooltip>
      ) : (
        <ContextMenuTrigger render={tab as React.ReactElement<Record<string, unknown>>} />
      )}
      <ContextMenuPopup className="min-w-36">
        {onViewProcess && (
          <ContextMenuItem onClick={onViewProcess}>{t('Open in side panel')}</ContextMenuItem>
        )}
        {!readOnly && (
          <ContextMenuItem onClick={() => setRenaming(true)}>
            <Pencil />
            {t('Rename')}
          </ContextMenuItem>
        )}
        {onCloseConversation && (
          <ContextMenuItem onClick={onCloseConversation}>
            {t('Close conversation view')}
          </ContextMenuItem>
        )}
        {onDismiss && (
          <ContextMenuItem variant="destructive" onClick={onDismiss}>
            {t('Dismiss collaborator')}
          </ContextMenuItem>
        )}
        <ContextMenuItem
          disabled={reloadDisabled}
          onClick={() => void reloadConversationFromMenu(id, t)}
        >
          <RefreshCw className={reloading ? 'animate-spin' : undefined} />
          {t('Reload conversation')}
        </ContextMenuItem>
      </ContextMenuPopup>
    </ContextMenu>
  );
}

/** 手动雇佣弹窗：名字 + agent 类型;主 agent 经 worker 通知感知新同事 */
function HireCoworkerDialog({ parentId, onClose }: { parentId: string; onClose: () => void }) {
  const { t } = useI18n();
  const agentTypes = useSettingsStore((state) => state.agentTypes);
  const disabledBuiltinAgentTypes = useSettingsStore((state) => state.disabledBuiltinAgentTypes);
  const designEnabled = useSettingsStore((state) => state.designEnabled);
  const disabledBuiltins = effectiveDisabledBuiltinAgentTypes({
    disabledBuiltinAgentTypes,
    designEnabled,
  });
  const [name, setName] = React.useState('');
  const [agentType, setAgentType] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [hiring, setHiring] = React.useState(false);
  // 与 main 下发口径一致：内置(过滤已关闭)+ 自定义(同名覆盖内置，trim+小写同口径)
  const customNames = new Set(agentTypes.map((entry) => entry.name.trim().toLowerCase()));
  const typeNames = [
    ...BUILTIN_AGENT_TYPES.filter(
      (type) => !disabledBuiltins.includes(type.name) && !customNames.has(type.name)
    ).map((type) => type.name),
    ...agentTypes.map((entry) => entry.name),
  ];
  const typeItems = [
    { value: '', label: t('General purpose') },
    ...typeNames.map((typeName) => ({ value: typeName, label: typeName })),
  ];

  const hire = async () => {
    if (hiring || !name.trim()) return;
    setHiring(true);
    setError(null);
    try {
      const failed = await useSessionsStore
        .getState()
        .hireCoworker(parentId, name.trim(), agentType || undefined);
      if (failed) setError(failed);
      else onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setHiring(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !hiring && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('Add collaborator')}</DialogTitle>
          <DialogDescription>
            {t(
              'You can give collaborators further instructions. One-off tasks open in read-only tabs.'
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <Field>
            <FieldLabel>{t('Collaborator name')}</FieldLabel>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="reviewer"
              disabled={hiring}
              autoFocus
            />
            <p className="text-[calc(11rem/14)] text-muted-foreground">
              {t('The name is a label; choose the role separately below.')}
            </p>
          </Field>
          <Field>
            <FieldLabel>{t('Role')}</FieldLabel>
            <Select
              items={typeItems}
              value={agentType}
              onValueChange={(value) => setAgentType(value ?? '')}
              disabled={hiring}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup zIndex={Z_INDEX.DROPDOWN_IN_MODAL}>
                {typeItems.map((item) => (
                  <SelectItem key={item.value || 'general'} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
          {error && <p className="text-destructive text-[calc(11rem/14)]">{error}</p>}
          <div className="h-1" />
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={hiring}>
            {t('Cancel')}
          </Button>
          <Button onClick={() => void hire()} disabled={hiring || !name.trim()}>
            {hiring ? t('Adding collaborator…') : t('Add collaborator')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
