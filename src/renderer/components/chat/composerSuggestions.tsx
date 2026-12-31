import { filterSlashSubcommands, slashSubcommandQuery } from '@shared/slashSubcommands';
import type { AgentTypeMentionCandidate, MentionCandidate } from '@shared/types/mentions';
import { Slash } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createStore, useStore } from 'zustand';
import { addToast } from '@/components/ui/toast';
import {
  flattenMentionRoot,
  type MentionFolderId,
  useMentionSearch,
} from '@/hooks/useMentionSearch';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { pluginCommandFor, runPluginCommand, usePluginSlashCommands } from '@/plugins/commands';
import { type PluginCandidate, usePluginTriggerCandidates } from '../../plugins/triggers';
import type { ComposerProps } from './Composer';
import { ComposerCommandTray, commandLabel } from './ComposerCommandTray';
import { type ComposerCommand, desktopComposerCommands } from './composerCommands';
import type { EditorQueries, MentionEditorHandle } from './MentionEditor';
import { MentionPicker } from './MentionPicker';
import {
  mentionPopupLayout,
  mentionPopupMaxHeight,
  resolvePopupKeyAction,
  type SwarmRecipient,
} from './mentionComposer';
import { filterComposerCommands } from './skillCompletion';
import { appendSlash } from './slashChain';

// 弹窗挂在输入框上方、向上长：mb-2 的 8px 间隙 + 窗口顶部留一点呼吸空间。
const MENTION_POPUP_MARGIN = 16;
/** 与 CSS max-h-72 对齐的默认上限；屏幕再高也不做无限长的菜单。 */
const MENTION_POPUP_CAP = 288;
/** 一级与二级之间的 1px 分隔线宽度。 */
const MENTION_FLYOUT_GAP = 1;
/** 二级列的目标宽度；聊天栏窄时按需要收窄，但不低于最小可读宽度。 */
const MENTION_FLYOUT_WIDTH = 316;
const MENTION_FLYOUT_MIN_WIDTH = 180;

export const emptyQueries: EditorQueries = {
  mentionQuery: null,
  slashQuery: null,
  skillQuery: null,
  pluginQuery: null,
};

// Each Composer owns its projection. The editable DOM remains authoritative for sending.
export const createEditorState = () =>
  createStore(() => ({
    plainText: '',
    hasContent: false,
    queries: emptyQueries,
  }));
export type EditorState = ReturnType<typeof createEditorState>;

export interface SuggestionStatus {
  expanded: boolean;
  controls?: string;
  active?: string;
  command: 'closed' | 'empty' | 'ready';
}

export interface SuggestionHandle {
  handleKeyDown(event: React.KeyboardEvent, isComposing: boolean): void;
  closeCommandTray(): void;
  confirm(): void;
}

interface Props
  extends Pick<
    ComposerProps,
    | 'cwd'
    | 'allowAgentMentions'
    | 'commands'
    | 'commandPrompts'
    | 'chatCandidates'
    | 'chatMeta'
    | 'swarmWorkers'
    | 'focusKey'
    | 'isolated'
  > {
  ref: React.Ref<SuggestionHandle>;
  editorState: EditorState;
  composerRef: React.RefObject<HTMLDivElement | null>;
  editorRef: React.RefObject<MentionEditorHandle | null>;
  onStatus(status: SuggestionStatus): void;
  recipient?: AgentTypeMentionCandidate;
  slash: string | null;
  locked: boolean;
  useCommandTray: boolean;
  editBlocked(): boolean;
  pickMention(candidate: MentionCandidate): void;
  pickSwarmWorker(recipient: SwarmRecipient): void;
  pickPlugin(candidate: PluginCandidate): void;
  applySlashSubcommand(name: string, sendNow: boolean): void;
  setSlash: React.Dispatch<React.SetStateAction<string | null>>;
}

export function ComposerSuggestions({
  ref,
  editorState,
  composerRef,
  editorRef,
  onStatus,
  cwd,
  allowAgentMentions,
  commands,
  commandPrompts = [],
  chatCandidates,
  chatMeta,
  swarmWorkers,
  focusKey,
  isolated,
  recipient,
  slash,
  locked,
  useCommandTray,
  editBlocked,
  pickMention,
  pickSwarmWorker,
  pickPlugin,
  applySlashSubcommand,
  setSlash,
}: Props) {
  const { t } = useI18n();
  const { mentionQuery, slashQuery, skillQuery, pluginQuery } = useStore(
    editorState,
    (s) => s.queries
  );
  const editorPlain = useStore(editorState, (s) => (mentionQuery === null ? '' : s.plainText));
  const subQuery = useStore(editorState, (s) =>
    slash ? slashSubcommandQuery(slash, s.plainText.replaceAll('\uFFFC', '')) : null
  );
  const mentionPickerId = useId();
  const commandPickerId = useId();
  const [popupLayout, setPopupLayout] = useState<{ left: number; flyoutWidth: number }>({
    left: 0,
    flyoutWidth: MENTION_FLYOUT_WIDTH,
  });
  const [mentionMaxHeight, setMentionMaxHeight] = useState<number | undefined>(undefined);
  const mentionGroups = useMentionSearch(cwd, mentionQuery, chatCandidates, {
    agents: allowAgentMentions,
  });
  // 直发只接受开头的 @worker；正文中的 @、命令和已有代理收件人不提供误导性候选。
  const matchingSwarmWorkers = useMemo(() => {
    if (
      !swarmWorkers ||
      recipient ||
      slash ||
      mentionQuery === null ||
      editorPlain.trimStart() !== `@${mentionQuery}`
    )
      return [];
    const q = mentionQuery.trim().toLocaleLowerCase();
    return swarmWorkers.filter(
      (w) =>
        w.name.toLocaleLowerCase().includes(q) || (w.title ?? '').toLocaleLowerCase().includes(q)
    );
  }, [swarmWorkers, recipient, slash, mentionQuery, editorPlain]);
  const mentionItems = useMemo(
    () => [
      ...matchingSwarmWorkers.map((worker) => ({ type: 'swarm' as const, worker })),
      ...flattenMentionRoot(mentionGroups, mentionQuery ?? ''),
    ],
    [matchingSwarmWorkers, mentionGroups, mentionQuery]
  );
  const [subcommandsDismissed, setSubcommandsDismissed] = useState(false);
  const [commandMaxHeight, setCommandMaxHeight] = useState<number>();
  const pluginItems = usePluginTriggerCandidates(isolated ? null : pluginQuery, focusKey ?? null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [openFolderId, setOpenFolderId] = useState<MentionFolderId | null>(null);
  const [folderIndex, setFolderIndex] = useState(0);
  const slashListRef = useRef<HTMLDivElement>(null);

  const pluginSlash = usePluginSlashCommands();
  const commandQuery = skillQuery ?? slashQuery;
  const slashResults: ComposerCommand[] =
    useCommandTray && commandQuery !== null
      ? desktopComposerCommands(
          [...commands, ...pluginSlash],
          commandPrompts,
          commandQuery,
          skillQuery !== null,
          (command) => commandLabel(command, t)
        )
      : filterComposerCommands(
          isolated ? commands : [...commands, ...pluginSlash],
          slashQuery,
          skillQuery
        );
  const subResults =
    commandQuery === null && subQuery !== null && !subcommandsDismissed
      ? filterSlashSubcommands(slash, subQuery)
      : [];

  // biome-ignore lint/correctness/useExhaustiveDependencies: changing the draft or session starts a fresh subcommand picker
  useEffect(() => {
    setSubcommandsDismissed(false);
  }, [slash, subQuery, focusKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset highlight when the filter token changes
  useEffect(() => {
    setActiveIndex(0);
  }, [slashQuery, skillQuery, subQuery, pluginQuery, mentionQuery]);

  useEffect(() => {
    const item = slashListRef.current?.children[activeIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new @ token starts at the root.
  useLayoutEffect(() => {
    setOpenFolderId(null);
    setFolderIndex(0);
  }, [mentionQuery]);

  const popupKind =
    locked && useCommandTray
      ? null
      : mentionQuery !== null && mentionItems.length > 0
        ? 'mention'
        : pluginQuery !== null && pluginItems.length > 0
          ? 'plugin'
          : slashResults.length > 0 || (useCommandTray && commandQuery !== null)
            ? 'slash'
            : subResults.length > 0
              ? 'slash-sub'
              : null;
  const commandTrayOpen = useCommandTray && (popupKind === 'slash' || popupKind === 'slash-sub');

  useLayoutEffect(() => {
    if (!commandTrayOpen) return;
    const composer = composerRef.current;
    if (!composer) return;
    const measure = () => {
      const top = Math.floor(composer.getBoundingClientRect().top);
      setCommandMaxHeight(top > 0 ? Math.max(64, top - 12) : undefined);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(composer);
    if (composer.parentElement) observer.observe(composer.parentElement);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [commandTrayOpen, composerRef]);

  const closeCommandTray = () => {
    editorState.setState({ queries: emptyQueries });
    if (popupKind === 'slash-sub') setSubcommandsDismissed(true);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: 光标移动、picker 挂载、flyout 打开都要重测宽高
  useLayoutEffect(() => {
    if (popupKind !== 'mention') {
      setMentionMaxHeight(undefined);
      return;
    }
    const container = composerRef.current;
    if (!container) return;
    const sync = () => {
      const containerRect = container.getBoundingClientRect();
      // 弹窗向上长；窗口矮或条目多时只给输入框上方真实可用的高度，否则会顶出窗口被截断
      setMentionMaxHeight(
        mentionPopupMaxHeight({
          composerTop: containerRect.top,
          margin: MENTION_POPUP_MARGIN,
          cap: MENTION_POPUP_CAP,
        })
      );
      // 卡片可以铺满聊天栏（含内边距），但不能压到侧栏：按聊天栏而非输入框量宽度。
      const column = container.parentElement ?? container;
      const columnRect = column.getBoundingClientRect();
      const picker = container.querySelector('[data-slot="mention-picker"]');
      const listbox = picker?.querySelector('[role="listbox"]');
      const anchor = editorRef.current?.getMentionAnchorRect();
      const listWidth = listbox instanceof HTMLElement ? listbox.offsetWidth : 320;
      // 二级只在打开文件夹时出现；聊天栏窄时收窄二级列，让整张卡片仍留在聊天栏内。
      const folderOpen = Boolean(picker?.querySelector('[data-slot="mention-flyout"]'));
      const flyoutWidth = folderOpen
        ? Math.min(
            MENTION_FLYOUT_WIDTH,
            Math.max(
              MENTION_FLYOUT_MIN_WIDTH,
              // 卡片左右各 1px 描边，留出来才不会顶出聊天栏
              Math.floor(columnRect.width - listWidth - MENTION_FLYOUT_GAP - 2)
            )
          )
        : MENTION_FLYOUT_WIDTH;
      const cardWidth = listWidth + (folderOpen ? MENTION_FLYOUT_GAP + flyoutWidth : 0);
      const next = mentionPopupLayout({
        anchorLeft: anchor ? anchor.left - columnRect.left : 0,
        containerWidth: columnRect.width,
        cardWidth,
      });
      // 布局按聊天栏坐标算；picker 的定位父级是输入框容器，换算回它的坐标，且不越过聊天栏左缘。
      const offset = containerRect.left - columnRect.left;
      const left = Math.max(next.left - offset, -offset);
      setPopupLayout((previous) =>
        previous.left === left && previous.flyoutWidth === flyoutWidth
          ? previous
          : { left, flyoutWidth }
      );
    };
    sync();
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, [mentionQuery, editorPlain, openFolderId, popupKind]);
  const popupLength =
    popupKind === 'mention'
      ? mentionItems.length
      : popupKind === 'plugin'
        ? pluginItems.length
        : popupKind === 'slash-sub'
          ? subResults.length
          : slashResults.length;

  const pickActive = useCallback(
    (submitSubcommand = false, index = activeIndex) => {
      if (editBlocked()) return;
      if (popupKind === 'mention') {
        if (openFolderId) {
          const candidate = mentionGroups[openFolderId][folderIndex];
          if (candidate) pickMention(candidate);
          return;
        }
        const item = mentionItems[activeIndex];
        if (item?.type === 'swarm') pickSwarmWorker(item.worker);
        if (item?.type === 'item') pickMention(item.candidate);
      } else if (popupKind === 'plugin') {
        const item = pluginItems[activeIndex];
        if (item) pickPlugin(item);
      } else if (popupKind === 'slash') {
        const item = slashResults[index];
        if (!item) return;
        const trigger = skillQuery !== null ? '$' : slashQuery !== null ? '/' : null;
        if (item.prompt) {
          if (trigger) editorRef.current?.consumeToken(trigger);
          editorState.setState({ queries: emptyQueries });
          setSlash((current) => appendSlash(current, item.name));
          return;
        }
        const command = !isolated && pluginCommandFor(item.name);
        if (command) {
          if (trigger) editorRef.current?.consumeToken(trigger);
          editorState.setState({ queries: emptyQueries });
          void runPluginCommand(command, focusKey ?? null).then((error) => {
            if (error) addToast({ title: error });
          });
          return;
        }
        if (trigger) editorRef.current?.consumeToken(trigger);
        editorState.setState({ queries: emptyQueries });
        setSlash((current) => appendSlash(current, item.name));
      } else if (popupKind === 'slash-sub') {
        const item = subResults[index];
        if (!item) return;
        applySlashSubcommand(item.name, submitSubcommand);
      }
    },
    [
      editorState,
      editorRef,
      activeIndex,
      folderIndex,
      openFolderId,
      mentionGroups,
      mentionItems,
      pickMention,
      pickSwarmWorker,
      pickPlugin,
      pluginItems,
      popupKind,
      slashResults,
      slashQuery,
      skillQuery,
      subResults,
      applySlashSubcommand,
      editBlocked,
      focusKey,
      isolated,
      setSlash,
    ]
  );

  const handleKeyDown = (event: React.KeyboardEvent, isComposing: boolean) => {
    if (commandTrayOpen && !isComposing && event.key === 'Escape') {
      event.preventDefault();
      closeCommandTray();
      return;
    }
    if (popupKind) {
      const activeItem = popupKind === 'mention' ? mentionItems[activeIndex] : undefined;
      const action = resolvePopupKeyAction({
        key: event.key,
        shiftKey: event.shiftKey,
        isComposing,
        activeIndex: commandTrayOpen
          ? Math.min(activeIndex, Math.max(0, popupLength - 1))
          : activeIndex,
        itemCount: popupLength,
        folderOpen: popupKind === 'mention' && openFolderId !== null,
        activeIsFolder: popupKind === 'mention' && activeItem?.type === 'folder',
        folderIndex,
        folderItemCount: openFolderId ? mentionGroups[openFolderId].length : 0,
      });
      if (action.type === 'move') {
        event.preventDefault();
        setActiveIndex(action.index);
        setOpenFolderId(null);
        return;
      }
      if (action.type === 'move-folder') {
        event.preventDefault();
        setFolderIndex(action.index);
        return;
      }
      if (action.type === 'open-folder') {
        event.preventDefault();
        if (activeItem?.type === 'folder') setOpenFolderId(activeItem.id);
        setFolderIndex(0);
        return;
      }
      if (action.type === 'close-folder') {
        event.preventDefault();
        setOpenFolderId(null);
        return;
      }
      if (action.type === 'pick') {
        event.preventDefault();
        pickActive(
          popupKind === 'slash-sub' && event.key === 'Enter',
          commandTrayOpen ? Math.min(activeIndex, popupLength - 1) : activeIndex
        );
        return;
      }
      if (action.type === 'close') {
        event.preventDefault();
        editorState.setState({ queries: emptyQueries });
        setOpenFolderId(null);
        return;
      }
    }
  };
  useImperativeHandle(ref, () => ({
    handleKeyDown,
    closeCommandTray,
    confirm: () => pickActive(false, Math.min(activeIndex, popupLength - 1)),
  }));

  // 仅把输入框无障碍属性和发送按钮的模式回传外壳。
  const expanded = popupKind !== null;
  const controls =
    popupKind === 'mention' ? mentionPickerId : commandTrayOpen ? commandPickerId : undefined;
  const active =
    popupKind === 'mention'
      ? openFolderId
        ? `${mentionPickerId}-sub-${folderIndex}`
        : `${mentionPickerId}-option-${activeIndex}`
      : commandTrayOpen && popupLength
        ? `${commandPickerId}-${Math.min(activeIndex, popupLength - 1)}`
        : undefined;
  const command = commandTrayOpen ? (popupLength ? 'ready' : 'empty') : 'closed';
  useLayoutEffect(() => {
    onStatus({ expanded, controls, active, command });
  }, [onStatus, expanded, controls, active, command]);

  return (
    <>
      {popupKind === 'mention' && (
        <MentionPicker
          id={mentionPickerId}
          groups={mentionGroups}
          query={mentionQuery ?? ''}
          activeIndex={activeIndex}
          onActiveIndexChange={setActiveIndex}
          openFolderId={openFolderId}
          folderIndex={folderIndex}
          onOpenFolderIdChange={setOpenFolderId}
          onFolderIndexChange={setFolderIndex}
          onSelect={pickMention}
          swarmWorkers={matchingSwarmWorkers}
          onSelectSwarmWorker={pickSwarmWorker}
          chatMeta={chatMeta}
          left={popupLayout.left}
          flyoutWidth={popupLayout.flyoutWidth}
          maxHeight={mentionMaxHeight}
        />
      )}
      {popupKind === 'plugin' && (
        <div
          ref={slashListRef}
          role="listbox"
          aria-label={t('Plugin suggestions')}
          className="absolute bottom-full left-0 z-10 mb-1.5 max-h-64 w-full overflow-y-auto rounded-[6px] border bg-popover p-1 shadow-md"
        >
          {pluginItems.map((candidate, index) => (
            <button
              key={candidate.key}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pickPlugin(candidate)}
              onMouseMove={() => setActiveIndex(index)}
              className={cn(
                'flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[calc(12rem/14)]',
                index === activeIndex && 'bg-foreground/10'
              )}
            >
              <span className="font-medium">#{candidate.item.label}</span>
              <span className="min-w-0 truncate text-muted-foreground">
                {candidate.item.detail}
              </span>
            </button>
          ))}
        </div>
      )}
      {commandTrayOpen && (
        <ComposerCommandTray
          id={commandPickerId}
          items={popupKind === 'slash-sub' ? subResults : slashResults}
          activeIndex={Math.min(activeIndex, popupLength - 1)}
          maxHeight={commandMaxHeight}
          skillOnly={skillQuery !== null}
          parentCommand={popupKind === 'slash-sub' ? slash : null}
          onPreview={setActiveIndex}
          onConfirm={(index) => pickActive(false, index)}
          onClose={closeCommandTray}
        />
      )}
      {!useCommandTray && (popupKind === 'slash' || popupKind === 'slash-sub') && (
        <div
          ref={slashListRef}
          role="listbox"
          aria-label={t('Command suggestions')}
          className="absolute bottom-full left-0 z-10 mb-1.5 max-h-64 w-full overflow-y-auto rounded-lg border bg-popover p-1 shadow-md"
        >
          {(popupKind === 'slash' ? slashResults : subResults).map((item, index) => (
            <button
              key={item.name}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              onClick={() => {
                setActiveIndex(index);
                if (popupKind === 'slash') {
                  editorRef.current?.consumeToken(skillQuery !== null ? '$' : '/');
                  editorState.setState({ queries: emptyQueries });
                  setSlash((current) => appendSlash(current, item.name));
                } else {
                  applySlashSubcommand(item.name, false);
                }
              }}
              onMouseMove={() => setActiveIndex(index)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[calc(11rem/14)]',
                // 同 MentionPicker：浅色主题下 bg-muted 在纯白 popover 上不可见
                index === activeIndex && 'bg-foreground/10'
              )}
            >
              <Slash strokeWidth={1.75} className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="shrink-0 font-mono font-medium">
                {skillQuery !== null ? `$${item.name.slice('/skill:'.length)}` : item.name}
              </span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {t(item.description)}
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
