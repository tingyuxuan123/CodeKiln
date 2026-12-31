import { useDroppable } from '@dnd-kit/core';
import { unbindImages } from '@shared/browser/designMode';
import {
  PASTED_TEXT_FILE_NAME,
  type PastedTextFileResult,
  pastedTextFileContent,
} from '@shared/pastedText';
import { parseLeadingSkillCommands } from '@shared/skillCommands';
import type { AttachedImage } from '@shared/types/agent';
import type {
  AgentTypeMentionCandidate,
  ChatMentionCandidate,
  MentionCandidate,
  UiElementMentionCandidate,
} from '@shared/types/mentions';
import { ArrowUp, CircleStop, Paperclip, Plus, Square, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from '@/components/ui/dialog';
import { addToast } from '@/components/ui/toast';
import { useI18n } from '@/i18n';
import { effectiveKeybindings, eventToBinding, formatBinding } from '@/lib/keybindings';
import { cn } from '@/lib/utils';
import { pluginCommands, runPluginCommand } from '@/plugins/commands';
import { resolvePluginKeybindings } from '@/plugins/keybindings';
import { PluginStatusItems } from '@/plugins/statusItems';
import { hasPendingDeviceAccess, usePendingDeviceAccess } from '@/stores/deviceAccess';
import { useSettingsStore } from '@/stores/settings';
import { registerDraftTarget } from '../../plugins/draftBridge';
import { PluginComposerSlots } from '../../plugins/slots';
import { type PluginCandidate, pickPluginCandidate } from '../../plugins/triggers';
import { ComposerCommandIcon } from './ComposerCommandIcon';
import { commandLabel } from './ComposerCommandTray';
import {
  COMMAND_PROMPTS,
  type ComposerCommand,
  type ComposerCommandPrompt,
} from './composerCommands';
import { composerDrafts, DESIGN_STYLE_SKILL } from './composerDraft';
import {
  registerComposerFocus,
  registerComposerInsert,
  registerComposerInsertBlocker,
  registerComposerInsertImage,
  registerComposerInsertText,
  registerComposerInsertUiElement,
  registerComposerInsertUiElements,
} from './composerMentionBridge';
import {
  ComposerSuggestions,
  createEditorState,
  type EditorState,
  emptyQueries,
  type SuggestionHandle,
  type SuggestionStatus,
} from './composerSuggestions';
import { COMPOSER_DROP_ID } from './dragDrop';
import { applyInjectedDraft } from './injectedDraft';
import { MentionChip } from './MentionChip';
import {
  type EditorQueries,
  MentionEditor,
  type MentionEditorHandle,
  type MentionEditorState,
} from './MentionEditor';
import type { SwarmWorkerMentionOption } from './MentionPicker';
import { requestOpenChatModelPicker } from './ModelPicker';
import type { ComposerPayload, MentionSegment, SwarmRecipient } from './mentionComposer';
import { acceptsComposerContext, createEditorPayload } from './mentionComposer';
import type { ChatMentionMeta } from './mentionPickerDisplay';
import { SlashChip } from './SlashChip';
import { foldLeadingSkills, removeSlash, slashChain } from './slashChain';

interface DraftDesignStyle {
  canSend?: boolean;
  render(props: {
    selectedId: string | null;
    disabled: boolean;
    onSelect(id: string | null): void;
  }): React.ReactNode;
  prepare(id: string, isCurrent: () => boolean): Promise<string>;
}

export interface ComposerProps {
  /** Phone keeps the shared draft/command pipeline, with a separate round send action. */
  appearance?: 'default' | 'phone';
  cwd?: string;
  commands: ComposerCommand[];
  commandPrompts?: readonly ComposerCommandPrompt[];
  running: boolean;
  busy: boolean;
  focusKey?: string;
  /** Independent windows may supply an in-memory cache rather than sharing localStorage. */
  drafts?: typeof composerDrafts;
  /** A projected conversation cannot dispatch to a different agent. */
  allowAgentMentions?: boolean;
  /** A host-owned context chip; its metadata is validated by the host on send. */
  contextSlot?: React.ReactNode;
  /** Local session only. Remote and bot draft keys are not device-access identities. */
  deviceAccessSessionId?: string;
  presetId?: string;
  /** 挂载/切会话时是否自动聚焦。移动端置 false，否则一进会话就弹出键盘挡住内容 */
  autoFocus?: boolean;
  /**
   * Enter 是否发送（默认 true，桌面习惯）。移动端置 false：软键盘的「换行」
   * 也是 Enter keydown，默认行为会把换行变成误发送；此时只能点发送按钮。
   */
  enterToSend?: boolean;
  /** 底部工具行左侧插槽（模型选择器等） */
  toolbar?: React.ReactNode;
  locked?: boolean;
  /** Host-owned, single prompt reference; sent only after the normal composer gate. */
  attachment?: { label: string; text: string; onRemove(): void; onConsumed(): void };
  /** Desktop first prompt only; files must exist before the store can echo or dispatch the turn. */
  designStyle?: DraftDesignStyle;
  injectedDraft?: string;
  injectedImages?: AttachedImage[];
  injectedDraftAppend?: boolean;
  onDraftConsumed?: () => void;
  initialRecipient?: AgentTypeMentionCandidate;
  onInitialRecipientConsumed?: () => void;
  /** @ 弹窗的过去会话候选（宿主从 sessions store 算好传入，保持本组件与 store 解耦） */
  chatCandidates?: ChatMentionCandidate[];
  /** 过去会话辅助元信息（相对时间与跨项目归属，供 @ 弹窗展示） */
  chatMeta?: ReadonlyMap<string, ChatMentionMeta>;
  /** 当前运行中 Swarm 的活跃工蜂列表，展示在 @ 弹窗顶部以供直发 */
  swarmWorkers?: readonly SwarmWorkerMentionOption[];
  /** 浏览不自动 spawn：用户开始打字/聚焦输入框时再拉 worker */
  onActivate?: () => void;
  onSend: (payload: ComposerPayload) => boolean | undefined | Promise<boolean | undefined>;
  onAbort: () => void;
  /** 排队消息数；运行中且输入为空时，发送快捷键改为 steer 队首一条 */
  queuedCount?: number;
  onSteerQueued?: () => void;
  /**
   * 侧栏旁路等第二输入框：不抢主 Composer 的 insert/focus 桥，也不吃侧栏拖放。
   * 主会话必须保持默认 false。
   */
  isolated?: boolean;
  /** 覆盖默认「Type @ …」占位；slash / locked / agent 文案仍优先 */
  placeholder?: string;
  /** Plan 模式：边框提示当前只读规划 */
  planMode?: boolean;
  /** 超长纯文本粘贴落盘为 txt；不传（如 ssh 项目）则保持插入正文 */
  savePastedText?: (text: string) => Promise<PastedTextFileResult>;
}

export function Composer({
  appearance = 'default',
  cwd,
  commands,
  commandPrompts = [],
  running,
  busy,
  focusKey,
  drafts = composerDrafts,
  allowAgentMentions,
  contextSlot,
  deviceAccessSessionId,
  presetId,
  autoFocus = true,
  enterToSend = true,
  toolbar,
  locked: approvalLocked = false,
  attachment,
  designStyle,
  injectedDraft,
  injectedImages,
  injectedDraftAppend,
  onDraftConsumed,
  initialRecipient,
  onInitialRecipientConsumed,
  chatCandidates,
  chatMeta,
  swarmWorkers,
  onActivate,
  onSend,
  onAbort,
  queuedCount = 0,
  onSteerQueued,
  isolated = false,
  placeholder: placeholderText,
  planMode = false,
  savePastedText,
}: ComposerProps) {
  const { t } = useI18n();
  const useCommandTray = appearance === 'default' && !isolated;
  const pendingAccess = usePendingDeviceAccess(deviceAccessSessionId);
  const locked = approvalLocked || pendingAccess;
  // Each unlocked interval belongs to one draft. Retained callbacks (file reads,
  // plugin picks) must not write after a lock or session switch.
  const scope = useMemo(
    () => ({ focusKey, deviceAccessSessionId, pendingAccess, cwd }),
    [focusKey, deviceAccessSessionId, pendingAccess, cwd]
  );
  const activeScope = useRef<typeof scope | null>(scope);
  useLayoutEffect(() => {
    activeScope.current = scope;
    return () => {
      activeScope.current = null;
    };
  }, [scope]);
  const editBlocked = useCallback(
    () =>
      approvalLocked ||
      activeScope.current !== scope ||
      scope.pendingAccess ||
      Boolean(scope.deviceAccessSessionId && hasPendingDeviceAccess(scope.deviceAccessSessionId)),
    [approvalLocked, scope]
  );
  useLayoutEffect(() => {
    if (!isolated) return registerComposerInsertBlocker(editBlocked);
  }, [isolated, editBlocked]);
  const keybindings = useSettingsStore((s) => s.keybindings);
  const sendBinding = effectiveKeybindings(keybindings)['send-message'];
  const [images, setImages] = useState<AttachedImage[]>([]);
  // Restoring a draft must restore this pair together. A post-render cleanup
  // based on the initial empty slash would erase the restored selection.
  const [{ slash, styleId }, setDraftCommand] = useState<{
    slash: string | null;
    styleId: string | null;
  }>({ slash: null, styleId: null });
  const setSlash = useCallback(
    (next: string | null | ((current: string | null) => string | null)) => {
      setDraftCommand((current) => {
        const slash = typeof next === 'function' ? next(current.slash) : next;
        if (slash === current.slash) return current;
        return {
          slash,
          styleId: slashChain(slash).includes(DESIGN_STYLE_SKILL) ? current.styleId : null,
        };
      });
    },
    []
  );
  const [preparingStyle, setPreparingStyle] = useState(false);
  const designSkillSelected = slashChain(slash).includes(DESIGN_STYLE_SKILL);
  const draftStateRef = useRef({ images, slash });
  draftStateRef.current = { images, slash };
  const [recipient, setRecipient] = useState<AgentTypeMentionCandidate>();
  const swarmRecipient = useRef<SwarmRecipient | undefined>(undefined);
  const prevFocusKeyRef = useRef<string | undefined>(undefined);
  const restoringDraft = useRef(false);
  const sendingRef = useRef(false);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);

  // 侧栏拖入(dnd-kit):会话/项目行落到输入区插 mention chip。
  // 与 OS 文件拖入(HTML5 dnd)互不干扰:两套事件体系独立。
  const { setNodeRef: setDropRef, isOver: dndOver } = useDroppable({
    id: isolated ? `isolated-composer:${focusKey ?? 'side'}` : COMPOSER_DROP_ID,
    disabled: isolated,
  });
  const [preview, setPreview] = useState<UiElementMentionCandidate | null>(null);
  const [imagePreview, setImagePreview] = useState<AttachedImage | null>(null);
  const boundIds = useRef(new Set<string>());
  useEffect(() => {
    if (isolated) return;
    const unsubInsert = registerComposerInsert((candidate) =>
      editorRef.current?.insertMention(candidate)
    );
    const unsubText = registerComposerInsertText((text) => editorRef.current?.insertText(text));
    const unsubFocus = registerComposerFocus(() => editorRef.current?.focus());
    const unsubUi = registerComposerInsertUiElement((candidate, image) => {
      if (image) setImages((current) => [...current, { ...image, id: candidate.imageId }]);
      editorRef.current?.insertMention(candidate);
      editorRef.current?.focus();
    });
    const unsubBatch = registerComposerInsertUiElements((items, owner) => {
      const editor = editorRef.current;
      if (!editor || pluginStateRef.current.focusKey !== owner || sendingRef.current) return false;
      const segments = editor.getSegments();
      if (segments.length) segments.push({ type: 'text', text: '\n\n' });
      for (const { candidate, note } of items) {
        const { kind: _kind, ...fields } = candidate;
        segments.push({ type: 'ui-element', ...fields });
        segments.push({ type: 'text', text: note?.trim() ? `\n${note.trim()}\n` : '\n' });
      }
      const attachments = items.flatMap(({ candidate, image }) =>
        image ? [{ ...image, id: candidate.imageId }] : []
      );
      editor.setSegments(segments);
      if (attachments.length) setImages((current) => [...current, ...attachments]);
      return true;
    });
    const unsubImage = registerComposerInsertImage((image) => {
      setImages((current) => [...current, { data: image.data, mimeType: image.mimeType }]);
      editorRef.current?.focus();
    });
    return () => {
      unsubInsert();
      unsubText();
      unsubFocus();
      unsubUi();
      unsubBatch();
      unsubImage();
    };
  }, [isolated]);
  const editorRef = useRef<MentionEditorHandle>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const pluginState = {
    busy,
    locked,
    images,
    slash,
    recipient,
    focusKey,
    attachment,
    styleId,
    designStyle,
  };
  const pluginStateRef = useRef(pluginState);
  pluginStateRef.current = pluginState;
  const pluginEditRevision = useRef(0);
  useEffect(() => {
    if (isolated || !focusKey) return;
    return registerDraftTarget({
      key: focusKey,
      segments: () => editorRef.current?.getSegments() ?? [],
      insertText: (text) => editorRef.current?.insertText(text, true),
      setText: (text) => editorRef.current?.setSegments(text ? [{ type: 'text', text }] : [], true),
      revision: () => pluginEditRevision.current,
      busy: () =>
        composingRef.current ||
        pluginStateRef.current.busy ||
        pluginStateRef.current.locked ||
        hasPendingDeviceAccess(deviceAccessSessionId) ||
        !editorRef.current,
      hasReferences: () =>
        pluginStateRef.current.images.length > 0 ||
        Boolean(
          pluginStateRef.current.slash ||
            pluginStateRef.current.recipient ||
            pluginStateRef.current.attachment
        ),
    });
  }, [isolated, focusKey, deviceAccessSessionId]);

  const [editorState] = useState(createEditorState);
  const editorHasContent = useStore(editorState, (state) => state.hasContent);
  const suggestions = useRef<SuggestionHandle>(null);
  const [popup, setPopup] = useState<SuggestionStatus>({ expanded: false, command: 'closed' });
  const commandTrayOpen = popup.command !== 'closed';
  const handleQueries = useCallback(
    (queries: EditorQueries) => {
      editorState.setState({ queries });
    },
    [editorState]
  );

  const handleEditorState = useCallback(
    (state: MentionEditorState) => {
      pluginEditRevision.current++;
      // 明确点选的收件人绑定当时的轮次。只改正文保留绑定，删改开头的 @名字 则解除。
      if (
        swarmRecipient.current &&
        /^\s*@(\S+)/.exec(state.plainText)?.[1] !== swarmRecipient.current.name
      ) {
        swarmRecipient.current = undefined;
      }
      const first = state.segments[0];
      const folded =
        !restoringDraft.current && !composingRef.current && first?.type === 'text'
          ? foldLeadingSkills(first.text, pluginStateRef.current.slash)
          : null;
      if (folded && first?.type === 'text') {
        const selection = window.getSelection();
        const offset =
          selection?.anchorNode?.nodeType === Node.TEXT_NODE ? selection.anchorOffset : undefined;
        pluginStateRef.current.slash = folded.slash;
        setSlash(folded.slash);
        editorRef.current?.setSegments([
          { type: 'text', text: folded.rest },
          ...state.segments.slice(1),
        ]);
        const node = composerRef.current?.querySelector('[contenteditable]')?.firstChild;
        if (selection && offset !== undefined && node?.nodeType === Node.TEXT_NODE) {
          const range = document.createRange();
          range.setStart(
            node,
            Math.min(
              folded.rest.length,
              Math.max(0, offset - (first.text.length - folded.rest.length))
            )
          );
          range.collapse(true);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        return;
      }
      if (!restoringDraft.current && focusKey && prevFocusKeyRef.current === focusKey) {
        const current = pluginStateRef.current;
        drafts.set(focusKey, {
          segments: state.segments,
          images: current.images,
          slash: current.slash,
          recipient: current.recipient,
          swarmRecipient: swarmRecipient.current,
          designStyleId: current.styleId ?? undefined,
        });
      }
      if (state.plainText.trim() || state.hasMentions) onActivate?.();
      editorState.setState({
        plainText: state.plainText,
        hasContent: state.hasMentions || Boolean(state.plainText.replaceAll('\uFFFC', '').trim()),
      });
      const nextBound = new Set(
        state.segments
          .filter((segment) => segment.type === 'ui-element' && segment.imageId)
          .map((segment) => (segment.type === 'ui-element' ? segment.imageId : ''))
      );
      const dropped = [...boundIds.current].filter((id) => !nextBound.has(id));
      boundIds.current = nextBound;
      if (dropped.length > 0) {
        setImages((current) => unbindImages(current, dropped));
        setPreview((current) => (current && dropped.includes(current.imageId) ? null : current));
      }
    },
    [editorState, onActivate, focusKey, setSlash, drafts]
  );

  // Metadata changes also write through; text is saved synchronously by handleEditorState.
  useLayoutEffect(() => {
    if (!focusKey || prevFocusKeyRef.current !== focusKey) return;
    drafts.set(focusKey, {
      segments: editorRef.current?.getSegments() ?? [],
      images,
      slash,
      recipient,
      swarmRecipient: swarmRecipient.current,
      designStyleId: styleId ?? undefined,
    });
  }, [images, slash, recipient, focusKey, styleId, drafts]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusKey is a switch signal; values are captured at switch time.
  useLayoutEffect(() => {
    const previous = prevFocusKeyRef.current;
    if (previous !== focusKey) {
      const draft = focusKey ? drafts.get(focusKey) : undefined;
      restoringDraft.current = true;
      prevFocusKeyRef.current = focusKey;
      swarmRecipient.current = draft?.swarmRecipient;
      editorRef.current?.setSegments(draft?.segments ?? []);
      restoringDraft.current = false;
      boundIds.current = new Set(
        (draft?.segments ?? [])
          .filter((segment) => segment.type === 'ui-element' && segment.imageId)
          .map((segment) => (segment.type === 'ui-element' ? segment.imageId : ''))
      );
      setImages(draft?.images ?? []);
      setDraftCommand({ slash: draft?.slash ?? null, styleId: draft?.designStyleId ?? null });
      setRecipient(draft?.recipient);
      editorState.setState({ queries: emptyQueries });
    }
    if (autoFocus) editorRef.current?.focus();
    return () => {
      if (focusKey) drafts.flush(focusKey);
    };
  }, [focusKey, drafts]);

  useEffect(() => {
    if (!initialRecipient || editBlocked()) return;
    setRecipient(initialRecipient);
    onInitialRecipientConsumed?.();
  }, [initialRecipient, onInitialRecipientConsumed, editBlocked]);

  useEffect(() => {
    if (editBlocked() || (!injectedDraft && !injectedImages?.length)) return;
    const { images: currentImages, slash: currentSlash } = draftStateRef.current;
    const draft = applyInjectedDraft(
      {
        segments: editorRef.current?.getSegments() ?? [],
        images: currentImages,
        slash: currentSlash,
      },
      { text: injectedDraft, images: injectedImages },
      injectedDraftAppend
    );
    setSlash(draft.slash);
    setImages(draft.images);
    editorRef.current?.setSegments(draft.segments);
    onDraftConsumed?.();
    window.setTimeout(() => editorRef.current?.focus(), 0);
  }, [injectedDraft, injectedImages, injectedDraftAppend, editBlocked, onDraftConsumed, setSlash]);

  useEffect(() => {
    if (isolated) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || editBlocked() || busy)
        return;
      const overrides = useSettingsStore.getState().keybindings;
      const binding = eventToBinding(event);
      const command = binding
        ? resolvePluginKeybindings(
            pluginCommands(),
            overrides,
            effectiveKeybindings(overrides)
          ).byBinding.get(binding)
        : undefined;
      if (!command) return;
      event.preventDefault();
      void runPluginCommand(command, focusKey ?? null).then((error) => {
        if (error) addToast({ title: error });
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isolated, busy, editBlocked, focusKey]);
  const pickSwarmWorker = useCallback(
    ({ swarmId, name }: SwarmRecipient) => {
      if (editBlocked() || sendingRef.current) return;
      editorRef.current?.consumeToken('@');
      swarmRecipient.current = { swarmId, name };
      editorRef.current?.insertText(`@${name} `);
      editorState.setState({ queries: emptyQueries });
    },
    [editBlocked, editorState]
  );

  const pickMention = useCallback(
    (candidate: MentionCandidate) => {
      if (candidate.kind === 'agent-type') {
        editorRef.current?.consumeToken('@');
        setRecipient(candidate);
        editorState.setState({ queries: emptyQueries });
        return;
      }
      // 文件/会话都是内联原子卡片：替换当前 @token，位置/顺序语义天然保留
      editorRef.current?.insertMention(candidate);
      editorState.setState({ queries: emptyQueries });
    },
    [editorState]
  );

  const pickPlugin = useCallback(
    (candidate: PluginCandidate) => {
      const revision = pluginEditRevision.current;
      const sessionId = focusKey;
      editorState.setState({ queries: emptyQueries });
      void pickPluginCandidate(candidate, sessionId ?? null).then((text) => {
        const state = pluginStateRef.current;
        const editor = editorRef.current;
        if (
          text === null ||
          !editor ||
          revision !== pluginEditRevision.current ||
          // 等待插件返回时若光标已离开原 token，不在新位置插入。
          editorState.getState().queries !== emptyQueries ||
          sessionId !== state.focusKey ||
          state.busy ||
          state.locked ||
          composingRef.current ||
          state.images.length ||
          state.slash ||
          state.recipient ||
          editor.getSegments().some((segment) => segment.type !== 'text')
        )
          return;
        editor.consumeToken('#');
        editor.insertText(text, true);
        editorState.setState({ queries: emptyQueries });
      });
    },
    [focusKey, editorState]
  );

  const applySlashSubcommand = useCallback(
    async (name: string, sendNow: boolean) => {
      if (editBlocked() || sendingRef.current) return;
      const segments: MentionSegment[] = [{ type: 'text', text: name }];
      editorRef.current?.setSegments(segments);
      if (!sendNow) return;
      const payload = createEditorPayload({
        segments,
        slash,
        images,
        recipient,
      });
      sendingRef.current = true;
      setSending(true);
      let accepted = false;
      try {
        accepted = (await onSend(payload)) !== false;
      } catch {
        /* Keep the draft for retry. */
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
      if (!accepted) return;
      if (focusKey) drafts.delete(focusKey);
      if (prevFocusKeyRef.current !== focusKey) return;
      editorRef.current?.clear();
      setImages([]);
      setSlash(null);
      setRecipient(undefined);
      editorState.setState({ queries: emptyQueries });
    },
    [editorState, editBlocked, images, onSend, recipient, slash, focusKey, setSlash, drafts]
  );

  const hasExtras = Boolean(slash || images.length);
  const hasContent = editorHasContent || hasExtras;
  // input 和 Enter 可能先于下一次渲染连续到达，队首路由也要看同步投影。
  const hasContentNow = () => editorState.getState().hasContent || hasExtras;
  const agentRecipient = recipient !== undefined;
  const effectiveBusy = busy && !agentRecipient;
  // 仅快捷键触发，无绑定时不提示
  const steerAvailable =
    running && queuedCount > 0 && onSteerQueued !== undefined && enterToSend && !!sendBinding;
  const steerableNow = () =>
    steerAvailable && !hasContentNow() && !agentRecipient && !editBlocked();

  const handleSend = async () => {
    if (!hasContentNow() || editBlocked() || sendingRef.current) return;
    // 能力 chip（如 /image）发送时还原成原来的提示词模板，后端协议不变。
    const promptKey = (Object.keys(COMMAND_PROMPTS) as ComposerCommandPrompt[]).find(
      (key) => COMMAND_PROMPTS[key].name === slash
    );
    const segments = editorRef.current?.getSegments() ?? [];
    const payload = createEditorPayload({
      segments: promptKey
        ? [{ type: 'text', text: t(COMMAND_PROMPTS[promptKey].template) }, ...segments]
        : segments,
      slash: promptKey ? null : slash,
      images,
      recipient,
      swarmRecipient: swarmRecipient.current,
    });
    // A draft for this session must not leak into an explicit @agent dispatch or local command.
    const attached = !recipient && acceptsComposerContext(payload.text) ? attachment : undefined;
    let outgoing = attached
      ? { ...payload, text: [payload.text, attached.text].filter(Boolean).join('\n\n') }
      : payload;
    sendingRef.current = true;
    setSending(true);
    let accepted = false;
    try {
      if (
        designStyle &&
        styleId &&
        !recipient &&
        parseLeadingSkillCommands(payload.text).commands.includes(DESIGN_STYLE_SKILL)
      ) {
        if (designStyle.canSend === false) return;
        const originalSegments = JSON.stringify(segments);
        const current = () => {
          const latest = pluginStateRef.current;
          return (
            !editBlocked() &&
            latest.designStyle !== undefined &&
            latest.designStyle.canSend !== false &&
            !latest.locked &&
            latest.styleId === styleId &&
            latest.slash === slash &&
            !latest.recipient &&
            latest.images === images &&
            JSON.stringify(editorRef.current?.getSegments() ?? []) === originalSegments
          );
        };
        setPreparingStyle(true);
        try {
          const instruction = await designStyle.prepare(styleId, current);
          if (!current()) return;
          if (!outgoing.text.trimEnd().endsWith(instruction))
            outgoing = { ...outgoing, text: `${outgoing.text}\n\n${instruction}` };
        } catch {
          if (current())
            addToast({
              type: 'error',
              title: t('Could not prepare the design style. Retry or clear the selection.'),
            });
          return;
        } finally {
          setPreparingStyle(false);
        }
      }
      accepted = (await onSend(outgoing)) !== false;
    } catch {
      /* Keep the draft for retry. */
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
    if (!accepted) return;
    if (focusKey) drafts.delete(focusKey);
    attached?.onConsumed();
    if (prevFocusKeyRef.current !== focusKey) return;
    editorRef.current?.clear();
    setImages([]);
    setSlash(null);
    setRecipient(undefined);
    editorState.setState({ queries: emptyQueries });
  };

  const ingestFiles = useCallback(
    (files: File[]) => {
      if (editBlocked()) return;
      for (const file of files) {
        if (file.type.startsWith('image/')) {
          const reader = new FileReader();
          reader.onload = () => {
            if (editBlocked()) return;
            const dataUrl = reader.result as string;
            const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
            setImages((current) => [...current, { data: base64, mimeType: file.type }]);
          };
          reader.readAsDataURL(file);
          continue;
        }
        const filePath = window.electronAPI.files.pathForFile(file);
        if (!filePath) continue;
        // 拖入的文件在光标处插原子卡片，位置/顺序语义保留
        editorRef.current?.insertFileChip(filePath);
      }
    },
    [editBlocked]
  );

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const isComposing = event.nativeEvent.isComposing || composingRef.current;
    if (editBlocked()) {
      event.preventDefault();
      return;
    }
    suggestions.current?.handleKeyDown(event, isComposing);
    if (event.defaultPrevented) return;
    if (isComposing) return;
    const pressed = eventToBinding(event);
    if (
      !isolated &&
      pressed &&
      pressed === effectiveKeybindings(useSettingsStore.getState().keybindings)['switch-model']
    ) {
      event.preventDefault();
      requestOpenChatModelPicker();
      return;
    }
    if (event.key === 'Backspace' && slash && !editorState.getState().hasContent) {
      event.preventDefault();
      setSlash(removeSlash(slash, slashChain(slash).length - 1));
      return;
    }
    // 文件/会话卡片是 cE=false 原子块，Backspace 浏览器原生整块删除；
    // 只剩 recipient（编辑器外的顶部 chip）需要在编辑器全空时兼顾
    if (event.key === 'Backspace' && recipient && editorRef.current?.isEmpty() && !slash) {
      event.preventDefault();
      setRecipient(undefined);
      return;
    }
    if (enterToSend && !popup.expanded) {
      const pressedSend = eventToBinding(event, { allowBare: true });
      if (pressedSend === sendBinding) {
        event.preventDefault();
        if (steerableNow()) onSteerQueued?.();
        else handleSend();
      }
    }
  };

  return (
    <div
      ref={composerRef}
      data-enso="composer"
      className="relative"
      onBlur={(event) => {
        if (commandTrayOpen && !event.currentTarget.contains(event.relatedTarget))
          suggestions.current?.closeCommandTray();
      }}
    >
      <ComposerSuggestions
        key={focusKey}
        ref={suggestions}
        editorState={editorState}
        editorRef={editorRef}
        composerRef={composerRef}
        onStatus={setPopup}
        cwd={cwd}
        allowAgentMentions={allowAgentMentions}
        commands={commands}
        commandPrompts={commandPrompts}
        chatCandidates={chatCandidates}
        chatMeta={chatMeta}
        swarmWorkers={swarmWorkers}
        focusKey={focusKey}
        isolated={isolated}
        recipient={recipient}
        slash={slash}
        locked={locked}
        useCommandTray={useCommandTray}
        editBlocked={editBlocked}
        pickMention={pickMention}
        pickSwarmWorker={pickSwarmWorker}
        pickPlugin={pickPlugin}
        applySlashSubcommand={applySlashSubcommand}
        setSlash={setSlash}
      />

      <div
        ref={setDropRef}
        data-slot="composer"
        data-composer-appearance={appearance}
        className={cn(
          'rounded-[14px] border border-border bg-card shadow-[var(--kiln-composer-shadow)] transition-[border-color,box-shadow] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] focus-within:border-brand/40 hover:not-focus-within:border-foreground/15 focus-within:ring-2 focus-within:ring-foreground/5 motion-reduce:transition-none',
          locked && 'border-line opacity-80',
          (dragging || dndOver) && 'border-brand/50 bg-brand/5',
          (agentRecipient || planMode) && 'border-brand/35 shadow-brand/5'
        )}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={(event) => {
          const files = Array.from(event.dataTransfer.files);
          if (files.length === 0) return;
          event.preventDefault();
          setDragging(false);
          ingestFiles(files);
        }}
      >
        {contextSlot}
        {attachment && (
          <div className="flex px-3 pt-2">
            <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-muted px-2 py-1 text-xs">
              <span className="truncate">{attachment.label}</span>
              <button
                type="button"
                aria-label={t('Remove')}
                onClick={attachment.onRemove}
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </span>
          </div>
        )}
        {images.filter((image) => !image.id).length > 0 && (
          <div data-composer-images="" className="flex flex-wrap gap-2 px-3 pt-3">
            {images
              .filter((image) => !image.id)
              .map((image, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: attachments have no stable id.
                <div key={index} className="group relative">
                  <button
                    type="button"
                    onClick={() => setImagePreview(image)}
                    className="block rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    aria-label={t('Preview')}
                  >
                    <img
                      src={`data:${image.mimeType};base64,${image.data}`}
                      alt=""
                      className="h-16 w-16 rounded-md border object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setImages((current) => current.filter((_, item) => item !== index))
                    }
                    className="absolute -top-1.5 -right-1.5 rounded-full border bg-background p-0.5 text-muted-foreground shadow-sm transition-opacity hover:text-destructive"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
          </div>
        )}
        <div
          data-composer-editor=""
          className={cn(
            'flex min-h-[calc(64rem/14)] items-start gap-2 px-[14px] pb-[4px]',
            images.length > 0 ? 'pt-1.5' : 'pt-[12px]'
          )}
        >
          {recipient && (
            <MentionChip recipient={recipient} onRemove={() => setRecipient(undefined)} />
          )}
          {slashChain(slash).map((name, index) => {
            const promptKey = (Object.keys(COMMAND_PROMPTS) as ComposerCommandPrompt[]).find(
              (key) => COMMAND_PROMPTS[key].name === name
            );
            const command: ComposerCommand =
              commands.find((item) => item.name === name) ??
              (promptKey
                ? { ...COMMAND_PROMPTS[promptKey], prompt: promptKey }
                : { name, description: '' });
            const remove = () => {
              if (editBlocked()) return;
              setSlash((current) => (current ? removeSlash(current, index) : null));
              editorRef.current?.focus();
            };
            return useCommandTray ? (
              <button
                // biome-ignore lint/suspicious/noArrayIndexKey: repeated tokens in legacy drafts use ordered identity.
                key={`${index}-${name}`}
                data-slot="composer-command-chip"
                type="button"
                aria-label={t('Remove {{name}}', { name: commandLabel(command, t) })}
                disabled={locked}
                onMouseDown={(event) => event.preventDefault()}
                onClick={remove}
                className="group/chip mt-0.5 inline-flex h-[calc(24rem/14)] max-w-[46%] shrink-0 items-center gap-1 rounded-md bg-info/10 px-1.5 text-[length:var(--composer-font-size,1rem)] font-medium leading-[calc(24rem/14)] text-info transition-colors hover:bg-info/20 focus-visible:bg-info/20 focus-visible:outline-none disabled:opacity-60"
              >
                <span className="relative grid shrink-0 place-items-center">
                  <span className="grid place-items-center group-hover/chip:opacity-0 group-focus-visible/chip:opacity-0">
                    <ComposerCommandIcon command={command} />
                  </span>
                  <X
                    aria-hidden="true"
                    className="absolute size-3.5 text-muted-foreground opacity-0 group-hover/chip:opacity-100 group-focus-visible/chip:opacity-100"
                  />
                </span>
                <span className="truncate">
                  {name.startsWith('/skill:') || command.prompt ? commandLabel(command, t) : name}
                </span>
              </button>
            ) : (
              <SlashChip
                // biome-ignore lint/suspicious/noArrayIndexKey: Identical command tokens can repeat in legacy drafts; their ordered occurrence is their identity.
                key={`${index}-${name}`}
                name={name}
                className="mt-0.5 shrink-0"
                trailing={
                  <button
                    type="button"
                    onClick={() =>
                      setSlash((current) => (current ? removeSlash(current, index) : null))
                    }
                    className="rounded-sm opacity-70 hover:opacity-100"
                    aria-label={t('Remove')}
                  >
                    <X className="h-3 w-3" />
                  </button>
                }
              />
            );
          })}
          <MentionEditor
            ref={editorRef}
            className="text-[length:var(--composer-font-size,1rem)] leading-[calc(24rem/14)]"
            placeholder={
              slash
                ? (() => {
                    const key = (Object.keys(COMMAND_PROMPTS) as ComposerCommandPrompt[]).find(
                      (item) => COMMAND_PROMPTS[item].name === slash
                    );
                    if (key) return t(COMMAND_PROMPTS[key].usage);
                    return slash.startsWith('/skill:') ? t('Describe what you need…') : '';
                  })()
                : locked
                  ? t('Resolve the pending approval to continue')
                  : agentRecipient
                    ? t('Message the selected Agent…')
                    : steerAvailable
                      ? t('Press {{key}} to steer the next queued message into this round…', {
                          key: formatBinding(sendBinding),
                        })
                      : placeholderText
                        ? placeholderText
                        : running
                          ? t('Message will queue until this round finishes…')
                          : t('Type @ to choose a file or Agent')
            }
            disabled={locked || sending}
            onStateChange={handleEditorState}
            onQueryChange={handleQueries}
            onChipActivate={(segment) => {
              if (segment.type === 'ui-element') {
                setPreview({
                  kind: 'ui-element',
                  id: segment.id,
                  label: segment.label,
                  path: segment.path,
                  text: segment.text,
                  imageId: segment.imageId,
                });
              }
            }}
            onKeyDown={handleKeyDown}
            onPasteText={(text) => {
              if (!savePastedText || !pastedTextFileContent(text)) return false;
              void savePastedText(text)
                .catch((): PastedTextFileResult => ({ ok: false, error: 'unavailable' }))
                .then((result) => {
                  const editor = editorRef.current;
                  if (!result.ok) editor?.insertText(text);
                  else
                    editor?.insertFileChip(
                      result.path,
                      `${PASTED_TEXT_FILE_NAME} · ${t('{{count}} chars', { count: result.chars.toLocaleString() })}`
                    );
                });
              return true;
            }}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files);
              if (files.length === 0) return;
              event.preventDefault();
              ingestFiles(files);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            ariaProps={{
              role: 'combobox',
              'aria-autocomplete': 'list',
              'aria-expanded': popup.expanded,
              'aria-controls': popup.controls,
              'aria-activedescendant': popup.active,
            }}
          />
        </div>
        {agentRecipient && <p className="sr-only">{t('Send only to the selected Agent')}</p>}
        <div
          data-composer-toolbar=""
          className="flex items-center justify-between gap-[4px] px-[10px] pt-[5px] pb-[10px]"
        >
          <div
            data-composer-tools=""
            className="flex min-w-0 flex-1 flex-nowrap items-center gap-[4px]"
          >
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(event) => {
                ingestFiles(Array.from(event.target.files ?? []));
                event.target.value = '';
              }}
            />
            <button
              type="button"
              data-composer-attach=""
              disabled={locked}
              onClick={() => imageInputRef.current?.click()}
              aria-label={t('Attach image')}
              title={t('Attach image')}
              className="flex size-[calc(28rem/14)] shrink-0 items-center justify-center rounded-[8px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              {appearance === 'phone' ? (
                <Plus className="size-[22px]" />
              ) : (
                <Paperclip strokeWidth={1.75} className="size-[calc(14rem/14)]" />
              )}
            </button>
            {toolbar}
            {!isolated && <PluginStatusItems sessionId={focusKey ?? null} />}
            {!isolated && (
              <DraftPluginSlots
                side="left"
                sessionId={focusKey ?? null}
                presetId={presetId}
                editorState={editorState}
                busy={busy || locked}
              />
            )}
          </div>
          {!isolated && (
            <DraftPluginSlots
              side="right"
              sessionId={focusKey ?? null}
              presetId={presetId}
              editorState={editorState}
              busy={busy || locked}
            />
          )}
          {/* 生成中且输入为空才显示停止；有草稿则保持发送，方便手机点按钮入队 */}
          {effectiveBusy && !hasContent ? (
            <Button
              variant="outline"
              data-composer-action-button="stop"
              size="icon"
              className="size-[calc(32rem/14)] shrink-0 rounded-full border-foreground bg-foreground text-inverse-foreground hover:bg-foreground/85"
              onClick={onAbort}
              aria-label={t('Stop')}
            >
              {appearance === 'phone' ? (
                <Square className="size-[22px]" />
              ) : (
                <CircleStop className="size-[calc(16rem/14)]" />
              )}
            </Button>
          ) : (
            <Button
              size="icon"
              data-composer-action-button="send"
              className="size-[calc(32rem/14)] shrink-0 rounded-full border-brand bg-brand text-brand-foreground shadow-none hover:bg-brand/90 disabled:border-transparent disabled:bg-selection disabled:text-muted-foreground disabled:opacity-100"
              onMouseDown={(event) => {
                if (commandTrayOpen) event.preventDefault();
              }}
              onClick={() => {
                if (commandTrayOpen) suggestions.current?.confirm();
                else void handleSend();
              }}
              disabled={
                (commandTrayOpen ? popup.command === 'empty' : !hasContent) || locked || sending
              }
              aria-label={
                commandTrayOpen
                  ? t('Insert command')
                  : agentRecipient
                    ? t('Send only to the selected Agent')
                    : t('Send')
              }
              title={
                commandTrayOpen
                  ? t('Insert command')
                  : agentRecipient
                    ? t('Send only to the selected Agent')
                    : enterToSend
                      ? sendBinding
                        ? `${t('Send')} ${formatBinding(sendBinding)}`
                        : t('Send')
                      : t('Send')
              }
            >
              <ArrowUp className="size-[calc(16rem/14)]" />
            </Button>
          )}
        </div>
      </div>
      {designStyle &&
        designSkillSelected &&
        !recipient &&
        appearance === 'default' &&
        !isolated &&
        designStyle.render({
          selectedId: styleId,
          disabled: locked || sending,
          onSelect: (id) => {
            if (!editBlocked() && !sendingRef.current)
              setDraftCommand((current) =>
                slashChain(current.slash).includes(DESIGN_STYLE_SKILL)
                  ? { ...current, styleId: id }
                  : current
              );
          },
        })}
      {preparingStyle && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {t('Preparing style reference…')}
        </p>
      )}
      <Dialog open={preview !== null} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{preview?.label ?? t('Selected UI element')}</DialogTitle>
          </DialogHeader>
          <DialogPanel className="space-y-2 text-[calc(11rem/14)]">
            {preview && (
              <>
                <p className="text-muted-foreground break-all">{preview.path}</p>
                {preview.text && <p>{preview.text}</p>}
                {(() => {
                  const image = images.find((item) => item.id === preview.imageId);
                  return image ? (
                    <img
                      src={`data:${image.mimeType};base64,${image.data}`}
                      alt=""
                      className="max-h-72 w-full rounded-md border object-contain"
                    />
                  ) : null;
                })()}
              </>
            )}
          </DialogPanel>
        </DialogContent>
      </Dialog>
      <Dialog open={imagePreview !== null} onOpenChange={(open) => !open && setImagePreview(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t('Preview')}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {imagePreview && (
              <img
                src={`data:${imagePreview.mimeType};base64,${imagePreview.data}`}
                alt=""
                className="max-h-[80vh] w-full rounded-md object-contain"
              />
            )}
          </DialogPanel>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DraftPluginSlots({
  editorState,
  ...props
}: Omit<React.ComponentProps<typeof PluginComposerSlots>, 'draft'> & { editorState: EditorState }) {
  const draft = useStore(editorState, (state) => state.plainText.replaceAll('\uFFFC', ''));
  return <PluginComposerSlots {...props} draft={draft} />;
}
