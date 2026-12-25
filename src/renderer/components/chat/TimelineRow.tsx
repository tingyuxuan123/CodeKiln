import { isBtwIsolationPrompt } from '@shared/btw';
import { agentInstanceDisplayName, SYSTEM_ASSISTANT_DISPLAY_NAME } from '@shared/builtinAgents';
import { chatBodyTypographyStyle } from '@shared/chatTypography';
import { type PlanNoteKind, parsePlanMessage, splitPlanPrefix } from '@shared/planMode';
import { SHELL_FAILURE_DISPLAY } from '@shared/shellFailure';
import { parseSkillInvocation } from '@shared/skillCommands';
import type {
  AgentRunProgress,
  AgentSessionCustomEntry,
  TodoItem,
  TurnPerf,
} from '@shared/types/agent';
import {
  ArrowDownToLine,
  ArrowUpRight,
  Bot,
  BoxSelect,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  ClipboardList,
  Compass,
  FilePlus,
  FileText,
  FolderOpen,
  GitBranch,
  GitCompare,
  Globe,
  History,
  Images,
  Layers,
  ListTodo,
  LoaderCircle,
  MessageCircleQuestion,
  PackageMinus,
  Pencil,
  RefreshCw,
  Search,
  Send,
  SkipForward,
  Smartphone,
  Sparkles,
  Target,
  Terminal,
  TerminalSquare,
  Undo2,
  WandSparkles,
  Wrench,
} from 'lucide-react';
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Popover, PopoverPopup, PopoverTrigger } from '@/components/ui/popover';
import { DesignToolCards } from '@/features/design/mounts/DesignToolCards';
import { useOauthAccountEmails } from '@/hooks/useOauthAccountEmails';
import { useSubagentProcess } from '@/hooks/useSubagentProcess';
import { type TFunction, useI18n } from '@/i18n';
import { diffCacheKey } from '@/lib/diffCacheKey';
import { parseMcpToolName } from '@/lib/mcpToolName';
import { addSidePanelChanges } from '@/lib/sidePanelDock';
import { stripAnsi } from '@/lib/terminalText';
import { SUBAGENT_OP_LABEL_KEYS, TOOL_LABEL_KEYS, toolLabel } from '@/lib/toolLabels';
import { cn } from '@/lib/utils';
import { PluginArtifactsCard } from '@/plugins/artifactViews';
import { PluginMessageActions, PluginThinkingBody, PluginToolCardSlot } from '@/plugins/slots';
import { useSessionsStore } from '@/stores/sessions';
import {
  canShowConversationFork,
  canShowConversationRewind,
  resolveRewindConfirm,
  userIndexFromEndForTurnKey,
} from '@/stores/sessions/conversationRewind';
import { isMissingFileRead } from '@/stores/sessions/missingFileRead';
import { canRequestSteerWithdrawal, canWithdrawMessage } from '@/stores/sessions/reducer';
import { formatDuration, formatTokens } from '@/stores/sessions/stats';
import {
  exploreStepsKey,
  type ImageRead,
  isCompletedImageRead,
  isReadOnlyTool,
  isSandboxTool,
  type SandboxView,
  shouldAutoExpandAppliedFileChanges,
  shouldShowToolOutputAfterFileChanges,
  summarizeSandboxCalls,
  summarizeToolOutcomes,
  type TimelineItem,
  thinkingRowExpanded,
  toolObservation,
} from '@/stores/sessions/timeline';
import { sameTurnWaterfall } from '@/stores/sessions/turnWaterfall';
import { useSettingsStore } from '@/stores/settings';
import { useSubagentRunsStore } from '@/stores/subagentRuns';
import { AnimatedCollapse } from './AnimatedCollapse';
import { ApprovalReviewBar } from './ApprovalReviewBar';
import { AskUserResult } from './AskUserResult';
import {
  parseAgentNotification,
  type SubagentNotice,
  type SubagentNoticeStatus,
} from './agentNotification';
import { BrowserActivityHead, BrowserActivityRow } from './BrowserActivityRow';
import { backgroundNotificationDisplay } from './backgroundNotification';
import { CodeBlock } from './CodeBlock';
import { ComposerCommandIcon } from './ComposerCommandIcon';
import { commandLabel } from './ComposerCommandTray';
import { ConfirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { ChatSessionContext, ReadImageZoomContext, useChatHost } from './chatHost';
import {
  COMMAND_PROMPTS,
  type ComposerCommandPrompt,
  VETTA_CRAFT_SKILL_COMMAND,
  VETTA_SKILL_COMMAND,
} from './composerCommands';
import { EditDiff } from './EditDiff';
import { EnsoMark } from './EnsoMark';
import { DiffCount } from './FlipMetricValue';
import { GeneratedImageCard } from './GeneratedImageCard';
import { GeneratedImageSkeleton } from './GeneratedImageSkeleton';
import { renderHighlighted, useChatSearchHighlight } from './highlightQuery';
import {
  type LocalImageSource,
  localImageErrorText,
  useLocalImageSource,
} from './localImageSource';
import { LocalFileTrigger, Markdown } from './Markdown';
import { mentionChipClass } from './MentionChip';
import { fileMentionBasename, splitInlineMentions, splitMentionRefs } from './mentionComposer';
import { ReadFileView } from './ReadFileView';
import { RtkToolStatsBar } from './RtkToolStatsBar';
import { SlashChip, slashChipClass, splitSlashCommand } from './SlashChip';
import { ScriptOrchestrationIcon, type StepIconComponent, ThinkingSparkIcon } from './StepIcons';
import { type DelegationMemory, SubagentDelegation } from './SubagentDelegation';
import { SubagentElapsed } from './SubagentElapsed';
import { SubagentResult } from './SubagentResult';
import { slashChain } from './slashChain';
import { usePacedStreamingText } from './streamPacer';
import { parseSubagentReceipt } from './subagentReceipt';
import { TerminalOutput } from './TerminalOutput';
import { TodoList } from './TodoBar';
import { ToolNotices } from './ToolNotices';
import { ToolSummaryRow } from './ToolSummaryRow';
import { TurnFilesFooter } from './TurnFilesCard';
import { TurnWaterfallDetails } from './TurnWaterfallDetails';
import { agentCardTitle } from './taskDock';
import { toolLineDelta } from './toolLineDelta';
import { shouldCollapseUserQuery, USER_QUERY_MAX_HEIGHT } from './userQueryCollapse';
import { ZoomableImage } from './ZoomableImage';

const perfEqual = (a?: TurnPerf, b?: TurnPerf): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.runMs === b.runMs &&
    a.turnMs === b.turnMs &&
    a.ttftMs === b.ttftMs &&
    a.tps === b.tps);

interface TimelineRowProps {
  item: TimelineItem;
  delegationLive?: boolean;
  delegationMemory?: DelegationMemory;
  /** tool-group 组头点击展开/收拢 */
  onToggleGroup?: (key: string) => void;
  /** 轮次（Turn）折叠/展开：行自身知道目标状态，父级不必回查 */
  onToggleTurn?: (key: string, collapsed: boolean) => void;
}

function sameImageReads(a: ImageRead[], b: ImageRead[]): boolean {
  return (
    a.length === b.length &&
    a.every((image, i) => {
      const next = b[i];
      return (
        image === next ||
        (image.key === next.key &&
          image.imagePath === next.imagePath &&
          image.imageToolCallId === next.imageToolCallId &&
          image.summary === next.summary &&
          image.output === next.output &&
          image.approvalReview === next.approvalReview &&
          image.pluginArtifacts === next.pluginArtifacts &&
          image.rtk === next.rtk &&
          image.notices === next.notices)
      );
    })
  );
}

/**
 * 按内容字段比较：buildTimeline 每次产出新 item 对象，直接 memo 无效。
 * 长对话下这层比较挡住了未变行的 markdown 重解析与 DOM 重建。
 * onToggleGroup 引用不参与比较（父级保证语义稳定）。
 */
function itemEqual(prev: TimelineRowProps, next: TimelineRowProps): boolean {
  const a = prev.item;
  const b = next.item;
  if (prev.delegationLive !== next.delegationLive) return false;
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  switch (a.kind) {
    case 'user': {
      if (b.kind !== 'user') return false;
      if (
        a.text !== b.text ||
        a.images.length !== b.images.length ||
        a.timestamp !== b.timestamp ||
        a.deliveryState !== b.deliveryState ||
        a.turnDurationMs !== b.turnDurationMs ||
        a.turnStatus !== b.turnStatus ||
        a.collapsed !== b.collapsed ||
        a.canCollapse !== b.canCollapse
      )
        return false;
      return a.images.every((image, i) => image === b.images[i]);
    }
    case 'text':
    case 'thinking':
      return (
        b.kind === a.kind &&
        a.text === b.text &&
        a.streaming === b.streaming &&
        (a.kind !== 'thinking' || (b.kind === 'thinking' && a.nested === b.nested)) &&
        (a.kind !== 'text' ||
          (b.kind === 'text' &&
            perfEqual(a.perf, b.perf) &&
            a.timestamp === b.timestamp &&
            a.turnEnd === b.turnEnd &&
            a.turnDurationMs === b.turnDurationMs &&
            sameTurnWaterfall(a.waterfall, b.waterfall))) &&
        (a.kind !== 'thinking' || (b.kind === 'thinking' && a.durationMs === b.durationMs))
      );
    case 'tool':
      if (a.delegation || (b.kind === 'tool' && b.delegation)) {
        const left = a.delegation;
        const right = b.kind === 'tool' && b.delegation;
        return (
          !!left &&
          !!right &&
          left.turnRunning === right.turnRunning &&
          left.hasFollowingText === right.hasFollowingText &&
          left.rows.length === right.rows.length &&
          left.branches.length === right.branches.length &&
          left.rows.every((row, i) => row === right.rows[i]) &&
          left.branches.every(
            (branch, i) =>
              branch.agentId === right.branches[i]?.agentId &&
              branch.runId === right.branches[i]?.runId &&
              branch.title === right.branches[i]?.title &&
              branch.model === right.branches[i]?.model &&
              branch.summary === right.branches[i]?.summary &&
              branch.text === right.branches[i]?.text &&
              branch.status === right.branches[i]?.status &&
              branch.tools === right.branches[i]?.tools &&
              branch.durationMs === right.branches[i]?.durationMs
          )
        );
      }
      if (isCompletedImageRead(a) && isCompletedImageRead(b)) {
        return sameImageReads(a.imageReads ?? [a], b.imageReads ?? [b]);
      }
      return (
        b.kind === 'tool' &&
        a.state === b.state &&
        a.name === b.name &&
        a.nested === b.nested &&
        a.summary === b.summary &&
        a.command === b.command &&
        a.output === b.output &&
        (a.browser === b.browser || JSON.stringify(a.browser) === JSON.stringify(b.browser)) &&
        a.edits === b.edits &&
        a.writeContent === b.writeContent &&
        a.fileChanges === b.fileChanges &&
        a.imagePath === b.imagePath &&
        a.imageToolCallId === b.imageToolCallId &&
        a.todos === b.todos &&
        a.durationMs === b.durationMs &&
        a.startedAt === b.startedAt &&
        a.agentMeta === b.agentMeta &&
        a.designArgs === b.designArgs &&
        (a.designCards === b.designCards ||
          JSON.stringify(a.designCards) === JSON.stringify(b.designCards)) &&
        a.source === b.source &&
        a.nestedPending === b.nestedPending &&
        (a.sandbox === b.sandbox || JSON.stringify(a.sandbox) === JSON.stringify(b.sandbox)) &&
        a.rtk === b.rtk &&
        a.shellFailure?.kind === b.shellFailure?.kind &&
        a.shellFailure?.exitCode === b.shellFailure?.exitCode &&
        a.backgroundTaskId === b.backgroundTaskId &&
        a.taskOutputId === b.taskOutputId &&
        a.callId === b.callId &&
        a.plan?.title === b.plan?.title &&
        a.plan?.text === b.plan?.text &&
        a.sentMessage === b.sentMessage &&
        a.ask?.question === b.ask?.question &&
        a.ask?.options.join('\n') === b.ask?.options.join('\n') &&
        a.ask?.answer === b.ask?.answer &&
        a.ask?.autoSelected === b.ask?.autoSelected &&
        a.subagentOp === b.subagentOp &&
        a.subagentAgentIds?.join('\0') === b.subagentAgentIds?.join('\0') &&
        (a.subagentTitles === b.subagentTitles ||
          JSON.stringify(a.subagentTitles) === JSON.stringify(b.subagentTitles)) &&
        a.waiting === b.waiting
      );
    case 'tool-group':
      return (
        b.kind === 'tool-group' &&
        a.expanded === b.expanded &&
        a.count === b.count &&
        a.stats.commands === b.stats.commands &&
        a.stats.reads === b.stats.reads &&
        a.stats.searches === b.stats.searches &&
        a.stats.others === b.stats.others &&
        a.stats.lists === b.stats.lists &&
        a.stats.fetches === b.stats.fetches &&
        a.stats.thinkingMs === b.stats.thinkingMs &&
        a.exploring === b.exploring &&
        (a.browser === b.browser || JSON.stringify(a.browser) === JSON.stringify(b.browser)) &&
        a.worklog?.status === b.worklog?.status &&
        a.worklog?.forced === b.worklog?.forced &&
        a.worklog?.durationMs === b.worklog?.durationMs &&
        a.worklog?.startedAt === b.worklog?.startedAt &&
        a.worklog?.thinking === b.worklog?.thinking &&
        a.worklog?.failed === b.worklog?.failed &&
        a.worklog?.checkFailures === b.worklog?.checkFailures &&
        a.worklog?.rechecked === b.worklog?.rechecked &&
        (!!a.worklog || !!a.browser || sameGroupOutcomes(a.children, b.children)) &&
        a.explore?.goal === b.explore?.goal &&
        a.explore?.report === b.explore?.report &&
        a.explore?.steps === b.explore?.steps
      );
    case 'error':
      return b.kind === 'error' && a.text === b.text;
    case 'task-note':
      return b.kind === 'task-note' && a.detail === b.detail;
    case 'compaction':
    case 'compaction-notice':
      return (
        (b.kind === 'compaction' || b.kind === 'compaction-notice') &&
        a.kind === b.kind &&
        a.summary === b.summary &&
        a.tokensBefore === b.tokensBefore &&
        a.verified === b.verified
      );
    case 'compaction-progress':
      return b.kind === 'compaction-progress' && a.state === b.state;
    case 'session-custom':
      return b.kind === 'session-custom' && a.entry === b.entry;
    case 'divider':
      return b.kind === 'divider' && a.text === b.text;
  }
}

/** 系统合成的整块注入消息（coworker 雇佣通知 / 后台任务提醒） */
const SYNTHETIC_BLOCK =
  /^<(agent-notification|goal-continuation|coworker-hired|coworker-dismissed|background-task-update)>\n?([\s\S]*?)\n?<\/\1>\s*$/;
/** coworker 首条的角色前缀 */
const ROLE_PREFIX = /^<role>\n?([\s\S]*?)\n?<\/role>\s*/;
/** 工作区迁移/回退提醒：前置在用户消息之前，渲染成系统事件行而非原始 XML */
const WORKSPACE_MIGRATED_PREFIX = /^<workspace-migrated>\n?([\s\S]*?)\n?<\/workspace-migrated>\s*/;

/** 迁移提醒横幅：图标 + 一句话 + 目标路径，完整原文放 hover title */
function WorkspaceMigratedBanner({ note }: { note: string }) {
  const { t } = useI18n();
  const path = /(?:moved to|main working tree): (.+)$/m.exec(note)?.[1]?.trim();
  const fallback = note.includes('main working tree');
  return (
    <div
      title={note}
      className="flex w-full items-start gap-2 rounded-lg border border-dashed border-border/60 px-3 py-2 text-[calc(11rem/14)] text-muted-foreground"
    >
      <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0">
        {fallback
          ? t('Workspace fell back to the main working tree')
          : t('Workspace moved to an isolated worktree')}
        {path && (
          <span className="ml-1.5 break-all font-mono text-[calc(11rem/14)] opacity-80">
            {path}
          </span>
        )}
      </span>
    </div>
  );
}
/** Plan 状态提示：worker 前置在用户消息之前，渲染成系统事件行 */
function PlanNoteBanner({ note }: { note: PlanNoteKind }) {
  const { t } = useI18n();
  return (
    <div className="flex w-full items-start gap-2 rounded-lg border border-dashed border-border/60 px-3 py-2 text-[calc(11rem/14)] text-muted-foreground">
      <ClipboardList className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0">
        {note === 'on'
          ? t('Plan mode on: read-only research, then a plan for your approval')
          : note === 'off'
            ? t('Plan mode off')
            : t('Context compacted: the approved plan was attached again')}
      </span>
    </div>
  );
}

/** 主 agent 发给 coworker 的消息包裹 */
const MAIN_AGENT_BLOCK =
  /^<message-from-main-agent>\n?([\s\S]*?)\n?<\/message-from-main-agent>\s*$/;

/** 是否为主 agent 发来的消息(决定气泡靠左与配色;role 前缀在前时也识别) */
function isFromMainAgent(text: string): boolean {
  const role = ROLE_PREFIX.exec(text);
  return MAIN_AGENT_BLOCK.test(role ? text.slice(role[0].length) : text);
}

/** 气泡里的 chip 与输入框同款：正文字号、24/14 行高、bg-info/10 */
const BUBBLE_CHIP_CLASS =
  'h-[calc(24rem/14)] py-0 align-top text-[calc(14rem/14)] leading-[calc(24rem/14)] bg-info/10';

function bubbleChipLabel(name: string, t: TFunction): string {
  const bundled = name === VETTA_SKILL_COMMAND || name === VETTA_CRAFT_SKILL_COMMAND;
  return commandLabel({ name, description: '', ...(bundled ? { bundled: true as const } : {}) }, t);
}

/** 识别能力提示词前缀（翻译后或英文原文，冒号全角/半角均可），还原成 chip */
function parsePromptInvocation(
  text: string,
  t: TFunction
): { prompt: ComposerCommandPrompt; rest: string } | null {
  for (const prompt of Object.keys(COMMAND_PROMPTS) as ComposerCommandPrompt[]) {
    const template = COMMAND_PROMPTS[prompt].template;
    for (const candidate of [t(template), template]) {
      const base = candidate.replace(/[:：]\s*$/, '');
      if (!base || !text.startsWith(base)) continue;
      const tail = /^[:：]\s*/.exec(text.slice(base.length));
      if (!tail) continue;
      return { prompt, rest: text.slice(base.length + tail[0].length) };
    }
  }
  return null;
}

function PromptInvocation({ prompt, rest }: { prompt: ComposerCommandPrompt; rest: string }) {
  const { t } = useI18n();
  const command = { ...COMMAND_PROMPTS[prompt], prompt };
  return (
    <ChipBubble
      chip={
        <span
          data-slot="bubble-command-chip"
          className={cn(slashChipClass('skill'), BUBBLE_CHIP_CLASS)}
        >
          <ComposerCommandIcon command={command} />
          {t(command.label)}
        </span>
      }
      extra={rest.trim()}
    />
  );
}

function SkillTag({ name, content }: { name: string; content: string }) {
  const { t } = useI18n();
  const label = bubbleChipLabel(`/skill:${name}`, t);
  return (
    <Dialog>
      <DialogTrigger
        className={cn(slashChipClass('skill', true), BUBBLE_CHIP_CLASS, 'hover:bg-info/20')}
      >
        <Sparkles className="h-3 w-3" />
        {label}
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-base">
            {t('Skill')} · {label}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel className="max-h-[50vh] text-sm">
          <Markdown text={content} />
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}

function UserBody({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      data-user-body-typography
      style={{
        ...chatBodyTypographyStyle,
        lineHeight: 'calc(24rem / 14 * var(--chat-body-scale, 1))',
      }}
      className={className}
    >
      {children}
    </span>
  );
}

function ChipBubble({ chip, extra }: { chip: ReactNode; extra?: string }) {
  return (
    <div
      data-user-bubble=""
      className="max-w-[86%] rounded-[6px] bg-muted px-[16px] py-[10px] text-[calc(14rem/14)] leading-[calc(24rem/14)]"
    >
      {chip}
      {extra ? (
        <UserBody className="ml-1.5 align-middle whitespace-pre-wrap">{extra}</UserBody>
      ) : null}
    </div>
  );
}

function SkillInvocation({ text }: { text: string }) {
  const { t } = useI18n();
  const parsed = parseSkillInvocation(text);
  if (!parsed) return null;
  return (
    <ChipBubble
      chip={
        <span className="inline-flex flex-wrap gap-1">
          {parsed.commands.map((command, index) => {
            const block = parsed.blocks.find((item) => `/skill:${item.name}` === command);
            return block ? (
              <SkillTag
                // biome-ignore lint/suspicious/noArrayIndexKey: 同一历史技能命令可重复，出现次序属于不可变消息内容。
                key={`${index}-${command}`}
                name={block.name}
                content={block.content}
              />
            ) : (
              <SlashChip
                // biome-ignore lint/suspicious/noArrayIndexKey: 重复命令按不可变消息中的出现次序区分。
                key={`${index}-${command}`}
                name={command}
                label={bubbleChipLabel(command, t)}
                className={BUBBLE_CHIP_CLASS}
              />
            );
          })}
        </span>
      }
      extra={parsed.rest.trim()}
    />
  );
}

function SlashInvocation({ text }: { text: string }) {
  const { t } = useI18n();
  const parsed = splitSlashCommand(text);
  if (!parsed.slash) return null;
  return (
    <ChipBubble
      chip={
        <span className="inline-flex flex-wrap gap-1">
          {slashChain(parsed.slash).map((name, index) => (
            <SlashChip
              // biome-ignore lint/suspicious/noArrayIndexKey: 旧草稿中的重复命令没有独立 id，消息顺序固定。
              key={`${index}-${name}`}
              name={name}
              label={bubbleChipLabel(name, t)}
              className={BUBBLE_CHIP_CLASS}
            />
          ))}
        </span>
      }
      extra={parsed.rest.trim()}
    />
  );
}

/** 内联提及卡片：与输入框编辑器的卡片完全同款（图标 + 文件名/标题），
 * 保持在句子里的原位与顺序 */
function InlineMentionCard({
  kind,
  label,
  title,
}: {
  kind: 'file' | 'chat' | 'ui-element';
  label: string;
  title: string;
}) {
  const Icon = kind === 'file' ? FileText : kind === 'chat' ? History : BoxSelect;
  return (
    <span
      className={cn(
        mentionChipClass(kind),
        // align-middle + leading-4：与 CJK 正文光学居中（baseline+translate 会偏高）
        'mx-0.5 max-w-52 rounded-md px-1.5 align-middle leading-4'
      )}
      title={title}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  );
}

/** 正文里的 @path / chat 引用块原位渲染成卡片，其余文本原样 */
function InlineMentionText({
  text,
  searchQuery = '',
  activeNth = -1,
}: {
  text: string;
  searchQuery?: string;
  activeNth?: number;
}) {
  const segments = splitInlineMentions(text);
  const counter = { n: 0 };
  return (
    <span className="whitespace-pre-wrap">
      {segments.map((segment, index) =>
        segment.type === 'file' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: 同一文件可重复提及，分段随文本快照整体替换
          <LocalFileTrigger key={index} path={segment.path}>
            <InlineMentionCard
              kind="file"
              label={fileMentionBasename(segment.path)}
              title={segment.path}
            />
          </LocalFileTrigger>
        ) : segment.type === 'chat' ? (
          <InlineMentionCard
            // biome-ignore lint/suspicious/noArrayIndexKey: 分段随文本快照整体替换
            key={index}
            kind="chat"
            label={segment.label}
            title={segment.sessionFile}
          />
        ) : segment.type === 'ui-element' ? (
          <InlineMentionCard
            // biome-ignore lint/suspicious/noArrayIndexKey: 分段随文本快照整体替换
            key={index}
            kind="ui-element"
            label={segment.label}
            title={`${segment.path}${segment.text ? ` · ${segment.text}` : ''}`}
          />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: 分段随文本快照整体替换
          <span key={index}>
            {searchQuery.trim()
              ? renderHighlighted(segment.text, searchQuery, activeNth, counter)
              : segment.text}
          </span>
        )
      )}
    </span>
  );
}

/** 旧格式历史消息：尾部追加的引用块渲染成同款卡片行 */
function MentionRefChips({
  files,
  chats,
}: {
  files: string[];
  chats: { label: string; sessionFile: string }[];
}) {
  return (
    <span className="mt-1.5 flex flex-wrap gap-1.5">
      {files.map((path) => (
        <LocalFileTrigger key={`f:${path}`} path={path}>
          <InlineMentionCard kind="file" label={fileMentionBasename(path)} title={path} />
        </LocalFileTrigger>
      ))}
      {chats.map((chat) => (
        <InlineMentionCard
          key={`c:${chat.sessionFile}`}
          kind="chat"
          label={chat.label}
          title={chat.sessionFile}
        />
      ))}
    </span>
  );
}

export const USER_BUBBLE =
  'max-w-[86%] rounded-2xl bg-muted px-[16px] py-[10px] text-[calc(14rem/14)] leading-[calc(24rem/14)]';

/**
 * 用户消息长文折叠（对齐 ZCode）：超过 120px 时裁切并用遮罩渐隐，气泡底部居中一个圆形展开按钮。
 * scrollHeight 不受 max-height 影响，量到的就是完整正文高度；正文变化时回到收起态。
 */
function CollapsibleUserText({ text, children }: { text: string; children: ReactNode }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [fullHeight, setFullHeight] = useState(0);
  const [expanded, setExpanded] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 正文变化要重置折叠态并重新测量
  useLayoutEffect(() => {
    setExpanded(false);
    const el = ref.current;
    if (!el) return;
    setFullHeight(el.scrollHeight);
    if (typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setFullHeight(el.scrollHeight));
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [text]);
  const collapsible = shouldCollapseUserQuery(fullHeight);
  const clamped = collapsible && !expanded;
  const label = expanded ? t('Collapse') : t('Expand');
  return (
    <div className="relative min-w-0" data-user-query="">
      <div
        ref={ref}
        data-user-query-clamped={clamped ? '' : undefined}
        style={{
          maxHeight: collapsible
            ? Math.max(USER_QUERY_MAX_HEIGHT, expanded ? fullHeight : 0)
            : undefined,
        }}
        className={cn(
          'overflow-hidden whitespace-pre-wrap [overflow-wrap:anywhere] transition-[max-height] duration-300 ease-out motion-reduce:transition-none',
          clamped &&
            '[mask-image:linear-gradient(to_bottom,black_0%,black_70%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_0%,black_70%,transparent_100%)]'
        )}
      >
        {children}
      </div>
      {collapsible && (
        <div
          className={cn('flex justify-center', expanded ? 'pt-2' : 'absolute inset-x-0 bottom-0')}
        >
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            aria-label={label}
            title={label}
            className="flex size-7 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronDown className={cn('size-4 transition-transform', expanded && 'rotate-180')} />
          </button>
        </div>
      )}
    </div>
  );
}

const SUBAGENT_NOTICE_STATUS: Record<
  SubagentNoticeStatus,
  { key: string; dot: string; textClass: string }
> = {
  succeeded: { key: 'Succeeded', dot: 'bg-success', textClass: 'text-success' },
  failed: { key: 'Failed', dot: 'bg-destructive', textClass: 'text-destructive' },
  cancelled: { key: 'Cancelled', dot: 'bg-muted-foreground', textClass: 'text-muted-foreground' },
  interrupted: {
    key: 'Interrupted',
    dot: 'bg-muted-foreground',
    textClass: 'text-muted-foreground',
  },
};

function RoleDirectiveBlock({ text }: { text: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div
      data-role-directive=""
      className="mb-2 rounded-[8px] border border-border/50 bg-background/65 px-2.5 py-1.5 text-[calc(11rem/14)] text-muted-foreground"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 items-center gap-1.5 text-left transition-colors hover:text-foreground"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <span className="shrink-0 font-medium text-foreground/85">{t('Role instructions')}</span>
        <span className="ml-auto shrink-0 text-[calc(10rem/14)] tabular-nums opacity-70">
          {t('{{count}} chars', { count: text.length })}
        </span>
      </button>
      {open && (
        <div className="scroll-stable mt-1.5 max-h-60 overflow-auto border-t border-border/40 pt-1.5 leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {text}
        </div>
      )}
    </div>
  );
}

function SubagentNotificationCard({ notice }: { notice: SubagentNotice }) {
  const { t } = useI18n();
  const host = useChatHost();
  const hostSessionId = useContext(ChatSessionContext) ?? host?.sessionId;
  const [collapsed, setCollapsed] = useState(false);
  const { openableAgentIds, openAgent } = useSubagentProcess(hostSessionId, [notice.agentId]);
  const canOpen = openableAgentIds.has(notice.agentId);
  const openProcess = () => openAgent(notice.agentId);
  const meta = SUBAGENT_NOTICE_STATUS[notice.status];
  const cleanTitle = agentCardTitle(notice.title);
  const toggleLabel = collapsed ? t('Expand') : t('Collapse');

  return (
    <div
      data-subagent-report
      className={cn(
        'min-w-0 overflow-hidden rounded-[10px] border border-border/50 bg-muted/35',
        notice.status === 'failed' && 'border-destructive/25 bg-destructive/[0.06]'
      )}
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-border/40 px-3.5 py-2 text-[calc(12rem/14)]">
        <span className={cn('size-2 shrink-0 rounded-full', meta.dot)} aria-hidden="true" />
        <span className="min-w-0 truncate font-medium text-foreground" title={notice.header}>
          {cleanTitle}
        </span>
        <span className={cn('shrink-0 text-[calc(11rem/14)] font-medium', meta.textClass)}>
          {t(meta.key)}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {notice.report && <CopyButton text={notice.report} />}
          {canOpen && (
            <button
              type="button"
              data-subagent-open={notice.agentId}
              onClick={openProcess}
              className="inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[calc(11rem/14)] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <span>{t('View process')}</span>
              <ArrowUpRight className="size-3" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={() => setCollapsed((value) => !value)}
            className="flex size-5 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronDown
              className={cn('size-3.5 transition-transform', collapsed && '-rotate-90')}
            />
          </button>
        </div>
      </div>
      {!collapsed && (
        <div className="px-3.5 py-2.5">
          {notice.report && (
            <div className="min-w-0 text-sm text-foreground">
              <Markdown text={notice.report} />
            </div>
          )}
          {notice.truncated && (
            <div
              data-subagent-truncated=""
              className="mt-2.5 flex flex-wrap items-center gap-2 rounded-[6px] bg-background/60 px-2.5 py-1.5 text-[calc(11rem/14)] text-muted-foreground"
            >
              <span>
                {t('Showing first {{shown}} of {{total}} chars', {
                  shown: notice.truncated.shown,
                  total: notice.truncated.total,
                })}
              </span>
              {canOpen && (
                <button
                  type="button"
                  onClick={openProcess}
                  className="ml-auto inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                >
                  <span>{t('View full report')}</span>
                  <ArrowUpRight className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          <div
            data-subagent-usage
            className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[calc(11rem/14)] text-muted-foreground"
          >
            <span>{t('{{count}} tokens', { count: formatTokens(notice.usage.tokens) })}</span>
            <span>{t('{{count}} tool calls', { count: notice.usage.toolUses })}</span>
            <span>
              {t('took {{duration}}', { duration: formatDuration(notice.usage.durationMs) })}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** 子代理报告沿用正文 Markdown；内部调用提示不占报告区，用量另列底栏。 */
function SubagentNotification({ notices }: { notices: SubagentNotice[] }) {
  return (
    <div className="w-full min-w-0 space-y-2">
      {notices.map((notice) => (
        <SubagentNotificationCard key={notice.header} notice={notice} />
      ))}
    </div>
  );
}

/** 用户气泡：识别合成标记,渲染成系统事件行 / 角色块 / 来源徽章而非原始 XML */
function UserText({
  text,
  searchQuery = '',
  activeNth = -1,
}: {
  text: string;
  searchQuery?: string;
  activeNth?: number;
}) {
  const { t } = useI18n();
  const planPrefix = splitPlanPrefix(text);
  if (planPrefix.note) {
    const remainder = planPrefix.rest.trim();
    return (
      <div className="flex w-full flex-col items-end gap-1.5">
        <PlanNoteBanner note={planPrefix.note} />
        {remainder && <UserText text={remainder} searchQuery={searchQuery} activeNth={activeNth} />}
      </div>
    );
  }
  const planMessage = parsePlanMessage(text);
  if (planMessage?.kind === 'approved') {
    return (
      <div className="flex w-full items-start gap-2 rounded-lg border border-dashed border-border/60 px-3 py-2 text-[calc(11rem/14)] text-muted-foreground">
        <ClipboardCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0">
          {t('Plan approved, executing')}
          <span className="ml-1.5 text-foreground">{planMessage.title}</span>
        </span>
      </div>
    );
  }
  if (planMessage?.kind === 'feedback') {
    return (
      <div data-user-bubble="" className={cn(USER_BUBBLE, 'whitespace-pre-wrap')}>
        <p className="mb-1 flex items-center gap-1 text-[calc(11rem/14)] font-medium tracking-wide text-muted-foreground uppercase">
          <ClipboardList className="h-3 w-3" />
          {t('Plan feedback')}
        </p>
        <UserBody>
          <InlineMentionText
            text={planMessage.feedback}
            searchQuery={searchQuery}
            activeNth={activeNth}
          />
        </UserBody>
      </div>
    );
  }
  if (parseSkillInvocation(text)) return <SkillInvocation text={text} />;
  const refs = splitMentionRefs(text);
  const hasRefs = refs.files.length > 0 || refs.chats.length > 0;
  if (hasRefs) {
    const parsed = splitSlashCommand(refs.body);
    return (
      <div data-user-bubble="" className={USER_BUBBLE}>
        {parsed.slash ? (
          <>
            {slashChain(parsed.slash).map((name, index) => (
              <SlashChip
                // biome-ignore lint/suspicious/noArrayIndexKey: 重复命令按不可变消息中的出现次序区分。
                key={`${index}-${name}`}
                name={name}
                label={bubbleChipLabel(name, t)}
                className={BUBBLE_CHIP_CLASS}
              />
            ))}
            {parsed.rest.trim() ? (
              <UserBody className="ml-1.5 align-middle">
                <InlineMentionText
                  text={parsed.rest.trim()}
                  searchQuery={searchQuery}
                  activeNth={activeNth}
                />
              </UserBody>
            ) : null}
          </>
        ) : (
          <UserBody>
            <InlineMentionText text={refs.body} searchQuery={searchQuery} activeNth={activeNth} />
          </UserBody>
        )}
        <MentionRefChips files={refs.files} chats={refs.chats} />
      </div>
    );
  }
  const promptInvocation = parsePromptInvocation(text, t);
  if (promptInvocation) return <PromptInvocation {...promptInvocation} />;
  if (splitSlashCommand(text).slash) return <SlashInvocation text={text} />;
  const migrated = WORKSPACE_MIGRATED_PREFIX.exec(text);
  if (migrated) {
    const remainder = text.slice(migrated[0].length).trim();
    return (
      <div className="flex w-full flex-col items-end gap-1.5">
        <WorkspaceMigratedBanner note={migrated[1]} />
        {remainder && (
          <div data-user-bubble="" className={cn(USER_BUBBLE, 'whitespace-pre-wrap')}>
            <UserBody>
              <InlineMentionText text={remainder} searchQuery={searchQuery} activeNth={activeNth} />
            </UserBody>
          </div>
        )}
      </div>
    );
  }
  const block = SYNTHETIC_BLOCK.exec(text);
  if (block) {
    const notices = block[1] === 'agent-notification' ? parseAgentNotification(block[2]) : null;
    if (notices) return <SubagentNotification notices={notices} />;
    return (
      <div className="flex w-full items-start gap-2 rounded-lg border border-dashed border-border/60 px-3 py-2 text-[calc(11rem/14)] text-muted-foreground">
        {block[1].startsWith('coworker-') || block[1] === 'agent-notification' ? (
          <Bot className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        ) : (
          <TerminalSquare className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        )}
        <span className="whitespace-pre-wrap">
          {block[1] === 'background-task-update' || block[1] === 'agent-notification'
            ? backgroundNotificationDisplay(block[2]).detail
            : block[2]}
        </span>
      </div>
    );
  }
  const role = ROLE_PREFIX.exec(text);
  const rest = role ? text.slice(role[0].length) : text;
  const fromMain = MAIN_AGENT_BLOCK.exec(rest);
  const body = fromMain ? fromMain[1] : rest;
  return (
    <div
      data-user-bubble={fromMain ? undefined : ''}
      className={cn(
        fromMain
          ? 'max-w-[86%] rounded-[6px] border border-primary/20 bg-primary/8 px-[16px] py-[10px] text-[calc(14rem/14)] leading-[calc(24rem/14)]'
          : USER_BUBBLE
      )}
    >
      {fromMain && (
        <p className="mb-1 flex items-center gap-1 text-[calc(11rem/14)] font-medium text-primary">
          <Bot className="h-3 w-3" />
          {t('From main agent')}
        </p>
      )}
      {role?.[1] && !isBtwIsolationPrompt(role[1]) && <RoleDirectiveBlock text={role[1]} />}
      {fromMain ? (
        <CollapsibleUserText text={body}>
          <Markdown text={body} searchQuery={searchQuery} activeNth={activeNth} />
        </CollapsibleUserText>
      ) : (
        <CollapsibleUserText text={body}>
          <UserBody>
            <InlineMentionText text={body} searchQuery={searchQuery} activeNth={activeNth} />
          </UserBody>
        </CollapsibleUserText>
      )}
    </div>
  );
}

/** 展开的分组平铺出来的子项：左侧细竖线串起，不带图标 */
export function isNestedRow(item: TimelineItem): boolean {
  return (item.kind === 'tool' || item.kind === 'thinking') && item.nested === true;
}

/** 每轮回复的身份头：标识 + 模型 + 时间，挂在本轮首个 assistant 行之上 */
export function ReplyHeader({ model, at }: { model?: string; at?: number }) {
  return (
    <div
      data-reply-header=""
      className="mb-[8px] flex min-h-[calc(20rem/14)] min-w-0 items-center gap-[8px] text-[calc(12rem/14)] select-none"
    >
      <span
        data-reply-avatar=""
        className="flex size-[calc(17rem/14)] shrink-0 items-center justify-center text-foreground"
      >
        <EnsoMark className="size-[calc(17rem/14)]" />
      </span>
      <span data-reply-name="" className="shrink-0 truncate font-medium text-foreground">
        {SYSTEM_ASSISTANT_DISPLAY_NAME}
      </span>
      {model && (
        <span
          data-reply-model=""
          className="min-w-0 truncate text-[calc(11rem/14)] text-muted-foreground"
        >
          {model}
        </span>
      )}
      {typeof at === 'number' && (
        <span data-reply-time="" className="shrink-0 text-[calc(11rem/14)] text-muted-foreground">
          {formatClock(at)}
        </span>
      )}
    </div>
  );
}

const USER_IMAGE_FRAME_CLASS =
  'block overflow-hidden rounded-xl border border-border/75 bg-muted/35 transition-colors hover:border-muted-foreground/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * 用户消息附图：独立放在文字气泡上方（图文分层）；
 * - 单张图：中等尺寸按比例展示（不霸屏），不叠编号保持干净；
 * - 多张图（≥ 2）：紧凑横向方形缩略图网格，避免纵向堆叠撑高消息流，
 *   左上角叠轻量序号角标，方便与正文里的「图 1 / 图 2」对照。
 */
function UserMessageImages({
  images,
  fromMain,
}: {
  images: { data: string; mimeType: string }[];
  fromMain: boolean;
}) {
  const { t } = useI18n();
  if (images.length === 0) return null;
  if (images.length === 1) {
    const image = images[0];
    return (
      <div
        data-user-images=""
        data-user-images-layout="single"
        className={cn('flex max-w-[min(86%,20rem)]', fromMain ? 'justify-start' : 'justify-end')}
      >
        <ZoomableImage
          src={`data:${image.mimeType};base64,${image.data}`}
          alt={t('Image preview')}
          frameClassName={cn(USER_IMAGE_FRAME_CLASS, 'max-w-full')}
          className="block h-auto max-h-40 w-auto max-w-full object-contain"
        />
      </div>
    );
  }
  return (
    <div
      data-user-images=""
      data-user-images-layout="grid"
      className={cn(
        'flex max-w-[86%] flex-wrap gap-1.5',
        fromMain ? 'justify-start' : 'justify-end'
      )}
    >
      {images.map((image, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: 图片无稳定 id，消息整体快照替换
          key={index}
          className="relative shrink-0"
        >
          <ZoomableImage
            src={`data:${image.mimeType};base64,${image.data}`}
            alt={t('Image {{index}}', { index: index + 1 })}
            frameClassName={cn(USER_IMAGE_FRAME_CLASS, 'size-24')}
            className="block h-full w-full object-cover"
          />
          <span
            aria-hidden="true"
            data-user-image-index={index + 1}
            className="pointer-events-none absolute top-1 left-1 inline-flex h-[calc(18rem/14)] min-w-[calc(18rem/14)] items-center justify-center rounded-md bg-black/60 px-1 text-[calc(10rem/14)] font-medium leading-none text-white/95 tabular-nums ring-1 ring-white/15 backdrop-blur-sm select-none"
          >
            {index + 1}
          </span>
        </div>
      ))}
    </div>
  );
}

export const TimelineRow = memo(function TimelineRow({
  item,
  delegationLive,
  delegationMemory,
  onToggleGroup,
  onToggleTurn,
}: TimelineRowProps) {
  const search = useChatSearchHighlight();
  const searchQuery = search.query;
  const activeNth = search.activeKey === item.key ? search.activeNth : -1;
  switch (item.kind) {
    case 'user': {
      const fromMain = item.text ? isFromMainAgent(item.text) : false;
      const isCollapsed = item.collapsed === true;
      return (
        <div
          data-enso="message-user"
          className={cn('group/user flex flex-col gap-1.5', fromMain ? 'items-start' : 'items-end')}
        >
          <UserMessageImages images={item.images} fromMain={fromMain} />
          {item.text && (
            <UserText text={item.text} searchQuery={searchQuery} activeNth={activeNth} />
          )}
          {isCollapsed ? (
            <CollapsedTurnBar
              turnKey={item.key}
              timestamp={item.timestamp}
              turnDurationMs={item.turnDurationMs}
              onToggle={onToggleTurn}
            />
          ) : (
            <UserMeta
              turnKey={item.key}
              messageIndex={Number(item.key)}
              text={item.text}
              timestamp={item.timestamp}
              deliveryState={item.deliveryState}
              canCollapse={item.canCollapse}
              onToggleTurn={onToggleTurn}
            />
          )}
        </div>
      );
    }
    case 'text':
      return <TextRow item={item} searchQuery={searchQuery} activeNth={activeNth} />;
    case 'thinking':
      return (
        <ThinkingRow
          itemKey={item.key}
          text={item.text}
          streaming={item.streaming}
          durationMs={item.durationMs}
          nested={item.nested}
        />
      );
    case 'tool':
      if (item.delegation) {
        // While spawn/send is blocking, only Main knows the Run. List progress once per batch,
        // never assign it to an anonymous branch by title or position.
        const pendingAgents = item.delegation.rows.flatMap(({ waiting, delegationCall: call }) =>
          waiting === 'subagent' && call && 'dispatch' in call && !call.dispatch.runId
            ? [call.dispatch.agentId]
            : []
        );
        return (
          <SubagentDelegation
            batch={item.delegation}
            live={!!delegationLive}
            memory={delegationMemory}
            waitProgress={
              pendingAgents.length > 0 && (
                <SubagentWaitProgress
                  agentIds={pendingAgents.includes('') ? undefined : pendingAgents}
                />
              )
            }
          >
            {item.delegation.rows.map(
              (row) =>
                row.waiting &&
                row.callId && <MoveToBackgroundButton key={row.key} callId={row.callId} waiting />
            )}
          </SubagentDelegation>
        );
      }
      if (isCompletedImageRead(item)) return <ReadImagesRow images={item.imageReads ?? [item]} />;
      return item.browser ? (
        <BrowserActivityRow item={item} view={item.browser} />
      ) : (
        <ToolRow item={item} />
      );
    case 'tool-group':
      return <ToolGroupRow item={item} onToggle={onToggleGroup} />;
    case 'error':
      return (
        <div className="flex items-start gap-2 text-sm text-destructive">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <p className="min-w-0 flex-1 whitespace-pre-wrap">{item.text}</p>
          <RetryTurnButton />
        </div>
      );
    case 'task-note':
      return <TaskNoteRow item={item} />;
    case 'compaction':
    case 'compaction-notice':
      return <CompactionRow item={item} />;
    case 'compaction-progress':
      return <CompactionProgressRow state={item.state} />;
    case 'session-custom':
      return <SessionCustomRow entry={item.entry} />;
    case 'divider':
      return (
        <div className="flex items-center gap-3 text-[calc(11rem/14)] text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          {item.text}
          <span className="h-px flex-1 bg-border" />
        </div>
      );
  }
}, itemEqual);

const customValue = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === undefined) return '—';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

function OauthAccountRow({
  entry,
}: {
  entry: Extract<AgentSessionCustomEntry, { kind: 'oauth-account-selected' }>;
}) {
  const { t } = useI18n();
  const emails = useOauthAccountEmails();
  const current = emails.get(entry.accountKey);
  const previous = entry.previousAccountKey ? emails.get(entry.previousAccountKey) : undefined;
  const text = entry.previousAccountKey
    ? previous && current
      ? t('ChatGPT account switched: {{previous}} → {{current}}', { previous, current })
      : t('ChatGPT account switched')
    : current
      ? t('ChatGPT account selected: {{account}}', { account: current })
      : t('ChatGPT account selected');
  return (
    <div className="flex items-start gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-[calc(11rem/14)]">
      <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
      <p className="min-w-0 break-words text-muted-foreground">{text}</p>
    </div>
  );
}

function SessionCustomRow({ entry }: { entry: AgentSessionCustomEntry }) {
  const { t } = useI18n();
  if (entry.kind === 'oauth-account-selected') return <OauthAccountRow entry={entry} />;
  if (entry.kind === 'agent-dispatch') {
    return (
      <div className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-[calc(11rem/14)]">
        <Bot className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="text-muted-foreground">{t('Dispatched to')}</span>
        <span className="font-medium">
          {agentInstanceDisplayName(entry.child.typeKey, entry.child.instanceName)}
        </span>
      </div>
    );
  }
  if (entry.kind === 'agent-completed') {
    return (
      <div className="flex items-start gap-2 rounded-md border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-2 text-[calc(11rem/14)]">
        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
        <div className="min-w-0">
          <p className="font-medium">
            {agentInstanceDisplayName(entry.child.typeKey, entry.child.instanceName)} ·{' '}
            {t('Completed')}
          </p>
          {entry.receiptSummary && (
            <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">
              {entry.receiptSummary}
            </p>
          )}
        </div>
      </div>
    );
  }
  if (entry.kind === 'agent-failed') {
    return (
      <div className="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/5 px-2.5 py-2 text-[calc(11rem/14)]">
        <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
        <div className="min-w-0">
          <p className="font-medium">
            {agentInstanceDisplayName(entry.child.typeKey, entry.child.instanceName)} ·{' '}
            {t('Failed')}
          </p>
          <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{entry.message}</p>
        </div>
      </div>
    );
  }

  const receipt = entry.receipt;
  const succeeded = receipt.outcome === 'succeeded';
  return (
    <div
      className={cn(
        'rounded-md border px-2.5 py-2 text-[calc(11rem/14)]',
        succeeded
          ? 'border-emerald-500/20 bg-emerald-500/5'
          : receipt.outcome === 'failed'
            ? 'border-destructive/20 bg-destructive/5'
            : 'border-amber-500/20 bg-amber-500/5'
      )}
    >
      <div className="flex items-start gap-2">
        {succeeded ? (
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
        ) : (
          <CircleAlert
            className={cn(
              'mt-0.5 h-3.5 w-3.5 shrink-0',
              receipt.outcome === 'failed' ? 'text-destructive' : 'text-amber-500'
            )}
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {receipt.subject.label} · {t(receipt.outcome)}
          </p>
          <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{receipt.summary}</p>
          {receipt.changes && receipt.changes.length > 0 && (
            <dl className="mt-2 space-y-1 border-t border-border/50 pt-2">
              {receipt.changes.map((change) => (
                <div key={change.field} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                  <dt className="truncate text-muted-foreground">{change.field}</dt>
                  <dd className="text-right font-mono">
                    {customValue(change.previous)} → {customValue(change.value)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </div>
  );
}

/** 当前展示的会话(主会话或激活的 coworker tab),与 ChatView 的选取逻辑一致 */
function displayedConversation(state: ReturnType<typeof useSessionsStore.getState>) {
  const active = state.activeId ? state.conversations[state.activeId] : null;
  if (!active) return null;
  return active.activeTabId ? (state.conversations[active.activeTabId] ?? active) : active;
}

/** 终态错误后续跑：已 spawn 且非 running 才显示（手机 stub started=false 自动隐藏） */
export function RetryTurnButton() {
  const { t } = useI18n();
  const host = useChatHost();
  const canRetry = useSessionsStore((state) => {
    // 远程节点视图：协议无 retry，宿主显式关闭
    if (host && !host.canRetry) return false;
    const conversation = displayedConversation(state);
    return Boolean(
      conversation?.started && !conversation.spawning && conversation.status !== 'running'
    );
  });
  if (!canRetry) return null;
  return (
    <button
      type="button"
      title={t('Retry')}
      onClick={() => {
        const conversation = displayedConversation(useSessionsStore.getState());
        if (!conversation) return;
        useSessionsStore.getState().retry(conversation.id);
      }}
      className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[calc(11rem/14)] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
    >
      <RefreshCw className="h-3 w-3" />
      {t('Retry')}
    </button>
  );
}

/** 回退：failed 也可；未 ready 的 spawning / 冷会话走 store 唤醒，不在这里强行显示不安全入口 */
function canRewindDisplayedSession(
  state: ReturnType<typeof useSessionsStore.getState>,
  host: ReturnType<typeof useChatHost>
) {
  return canShowConversationRewind(displayedConversation(state), host);
}

const userActionClass =
  'flex items-center gap-1 text-[calc(11rem/14)] text-muted-foreground transition-opacity hover:text-foreground';
const replyActionClass =
  'flex size-[calc(24rem/14)] shrink-0 items-center justify-center rounded-[4px] transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring';

/** 分叉入口：与回退并列；idle 的 root 显示，冷会话点击时由 store 先唤醒 */
function ForkButton({ messageIndex }: { messageIndex: number }) {
  const { t } = useI18n();
  const host = useChatHost();
  const canFork = useSessionsStore((state) =>
    canShowConversationFork(displayedConversation(state), host)
  );
  if (!canFork) return null;
  return (
    <button
      type="button"
      className={replyActionClass}
      aria-label={t('Conversation branch')}
      title={t('Keep this session and start a parallel one from here')}
      onClick={() => {
        const state = useSessionsStore.getState();
        const conversation = displayedConversation(state);
        if (!conversation) return;
        const userIndexFromEnd = userIndexFromEndForTurnKey(conversation, messageIndex);
        if (userIndexFromEnd === null) return;
        void state.forkFromMessage(conversation.id, userIndexFromEnd);
      }}
    >
      <GitBranch className="h-3 w-3" />
    </button>
  );
}

function WithdrawButton({ messageIndex }: { messageIndex: number }) {
  const { t } = useI18n();
  const host = useChatHost();
  const conversationId = useSessionsStore((state) => displayedConversation(state)?.id);
  const deliveryId = useSessionsStore((state) => {
    const conversation = conversationId ? state.conversations[conversationId] : undefined;
    if (
      host ||
      !conversation ||
      conversation.historyOnly ||
      conversation.rewinding ||
      conversation.restoringFiles ||
      conversation.workspaceMigrating
    )
      return undefined;
    const message = conversation.messages[messageIndex - (conversation.historyBaseIndex ?? 0)];
    const generation =
      'generation' in conversation && typeof conversation.generation === 'string'
        ? conversation.generation
        : undefined;
    return canWithdrawMessage(message) ||
      (conversation.status === 'running' && canRequestSteerWithdrawal(message, generation))
      ? message?.deliveryId
      : undefined;
  });
  if (!conversationId || !deliveryId) return null;
  return (
    <button
      type="button"
      title={t('Withdraw message')}
      onClick={() =>
        useSessionsStore
          .getState()
          .withdrawMessage(conversationId, { kind: 'delivery', id: deliveryId })
      }
      className="inline-flex items-center gap-1 hover:text-foreground"
    >
      <Undo2 className="h-3 w-3" />
      {t('Withdraw message')}
    </button>
  );
}

/** 回退入口：已 spawn 非 spawning，或可 resume 的历史主会话。未恢复 coworker / remote / historyOnly 不显示；活 child 保持。 */
function RewindButton({ messageIndex }: { messageIndex: number }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  /** 确认框绑定打开时的会话与持久化消息，不能随时间线位置漂移。 */
  const [pending, setPending] = useState<{
    restoreFiles: boolean;
    conversationId: string;
    entryId: string;
  } | null>(null);
  const host = useChatHost();
  const canRewind = useSessionsStore((state) => {
    const conversation = displayedConversation(state);
    return (
      canRewindDisplayedSession(state, host) &&
      Boolean(
        conversation &&
          resolveRewindConfirm(conversation.id, conversation.id, conversation, messageIndex)
      )
    );
  });
  if (!canRewind) return null;
  const queueRewind = (restoreFiles: boolean) => {
    const conversation = displayedConversation(useSessionsStore.getState());
    if (!conversation) return;
    const target = resolveRewindConfirm(
      conversation.id,
      conversation.id,
      conversation,
      messageIndex
    );
    if (target)
      setPending({ restoreFiles, conversationId: conversation.id, entryId: target.entryId });
  };
  const rewind = (restoreFiles: boolean, originId: string, entryId: string) => {
    const state = useSessionsStore.getState();
    const displayed = displayedConversation(state);
    const target = resolveRewindConfirm(
      originId,
      displayed?.id,
      state.conversations[originId],
      messageIndex,
      entryId
    );
    if (!target) return;
    state.rewind(target.conversationId, target.entryId, restoreFiles);
  };
  const options = [
    {
      icon: Undo2,
      label: t('Conversation only'),
      desc: t('Rewind to this message'),
      restoreFiles: false,
      action: () => queueRewind(false),
    },
    {
      icon: History,
      label: t('Conversation + files'),
      desc: t('Rewind and restore files to before this turn'),
      restoreFiles: true,
      action: () => queueRewind(true),
    },
  ];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={userActionClass} title={t('Rewind to this message')}>
        <Undo2 className="h-3 w-3" />
        {t('Rewind')}
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" className="w-72 [&_[data-slot=popover-viewport]]:p-1">
        {options.map((option) => (
          <button
            key={option.label}
            type="button"
            onClick={() => {
              setOpen(false);
              option.action();
            }}
            className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted/60"
          >
            <option.icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block">{option.label}</span>
              <span className="block text-[calc(11rem/14)] text-muted-foreground">
                {option.desc}
              </span>
            </span>
          </button>
        ))}
      </PopoverPopup>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(dialogOpen) => {
          if (!dialogOpen) setPending(null);
        }}
        title={t('Rewind to this message?')}
        description={
          pending?.restoreFiles
            ? t(
                'Later messages leave the current branch and working-tree files are restored to before this turn.'
              )
            : t('Later messages leave the current branch; the text returns to the input box.')
        }
        confirmLabel={t('Rewind')}
        onConfirm={() => {
          if (pending) rewind(pending.restoreFiles, pending.conversationId, pending.entryId);
        }}
      />
    </Popover>
  );
}

function CollapsedTurnBar({
  turnKey,
  timestamp,
  turnDurationMs,
  onToggle,
}: {
  turnKey: string;
  timestamp?: number;
  turnDurationMs?: number;
  onToggle?: (key: string, collapsed: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-1.5 text-[calc(11rem/14)] text-muted-foreground/80 select-none">
      <button
        type="button"
        onClick={() => onToggle?.(turnKey, false)}
        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground cursor-pointer border border-border/40"
        title={t('Expand')}
      >
        <ChevronRight className="h-3 w-3 shrink-0" />
        <span>{t('Expand')}</span>
      </button>
      {typeof timestamp === 'number' && <span>{formatClock(timestamp)}</span>}
      {turnDurationMs !== undefined && (
        <span>· {t('took {{duration}}', { duration: formatDuration(turnDurationMs) })}</span>
      )}
    </div>
  );
}

function UserMeta({
  turnKey,
  messageIndex,
  text,
  timestamp,
  canCollapse,
  deliveryState,
  onToggleTurn,
}: {
  turnKey: string;
  messageIndex: number;
  text: string;
  timestamp?: number;
  canCollapse?: boolean;
  deliveryState?: 'pending' | 'rejected';
  onToggleTurn?: (key: string, collapsed: boolean) => void;
}) {
  const { t } = useI18n();
  const autoCollapseTurns = useSettingsStore((s) => s.autoCollapseTurns);
  return (
    <div
      data-user-meta=""
      data-delivery-state={deliveryState}
      className={cn(
        'flex min-h-[calc(24rem/14)] items-center gap-2 text-[calc(11rem/14)] text-faint transition-opacity select-none',
        !deliveryState &&
          '[@media(hover:hover)]:opacity-0 group-hover/user:opacity-100 focus-within:opacity-100'
      )}
    >
      <RewindButton messageIndex={messageIndex} />
      <WithdrawButton messageIndex={messageIndex} />
      {deliveryState && (
        <span>{t(deliveryState === 'rejected' ? 'Not sent' : 'Delivery unconfirmed')}</span>
      )}
      {autoCollapseTurns && canCollapse && onToggleTurn && (
        <button
          type="button"
          onClick={() => onToggleTurn(turnKey, true)}
          className={cn(
            userActionClass,
            'cursor-pointer [@media(hover:hover)]:opacity-0 group-hover/user:opacity-100 focus-visible:opacity-100'
          )}
          title={t('Collapse')}
        >
          <ChevronDown className="h-3 w-3 shrink-0" />
          <span>{t('Collapse')}</span>
        </button>
      )}
      {text && (
        <span className="flex [@media(hover:hover)]:opacity-0 transition-opacity group-hover/user:opacity-100 focus-within:opacity-100">
          <CopyButton text={text} />
        </span>
      )}
      {typeof timestamp === 'number' && <span>{formatClock(timestamp)}</span>}
    </div>
  );
}

/** 回复操作仅在轮末正文下方展示；中间过程段落不渲染隐藏操作行，避免空出一行。 */
function TextRow({
  item,
  searchQuery = '',
  activeNth = -1,
}: {
  item: Extract<TimelineItem, { kind: 'text' }>;
  searchQuery?: string;
  activeNth?: number;
}) {
  const host = useChatHost();
  const localSessionId = useSessionsStore((state) => displayedConversation(state)?.id ?? null);
  const displayedText = usePacedStreamingText(item.text, item.streaming);
  const pluginProps = {
    text: item.text,
    messageIndex: Number(item.key.split('-')[0]),
    sessionId: host ? host.sessionId : localSessionId,
  };
  return (
    <div className="min-w-0 text-[calc(15rem/14)] leading-[calc(27rem/14)] [&_h1]:text-[calc(21rem/14)] [&_h2]:text-[calc(18rem/14)] [&_h3]:text-[calc(16rem/14)]">
      <div data-reply-body="" className="group/reply min-w-0">
        <Markdown
          text={displayedText}
          streaming={item.streaming}
          searchQuery={searchQuery}
          activeNth={activeNth}
          leaf={{ messageIndex: pluginProps.messageIndex, sessionId: pluginProps.sessionId }}
        />
        {item.turnEnd && !item.streaming && (
          <div
            data-reply-actions=""
            className="mt-1 flex flex-wrap items-center justify-end gap-1 text-muted-foreground transition-opacity duration-(--duration-quick) ease-(--ease-out) motion-reduce:transition-none [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover/reply:pointer-events-auto group-hover/reply:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
          >
            <PluginMessageActions position="left" {...pluginProps} />
            <CopyButton text={item.text} className={replyActionClass} />
            <PluginMessageActions position="right" {...pluginProps} />
            {item.turnEnd && <ForkButton messageIndex={Number(item.key.split('-')[0])} />}
          </div>
        )}
      </div>
      {item.waterfall && !item.streaming && <TurnWaterfallDetails waterfall={item.waterfall} />}
      {item.turnEnd && !item.streaming && (
        <TurnFilesFooter messageIndex={Number(item.key.split('-')[0])} />
      )}
    </div>
  );
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
const formatClock = (ms: number): string => {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
/** 流式思考摘要：最后一行非空正文；行号作为滚动 key，同一行续写只原位刷新 */
function lastNonEmptyLine(text: string): { index: number; text: string } | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? '';
    if (line) return { index, text: line };
  }
  return null;
}

/** Think 行：仅在 expandLiveReasoning 时流式展开、结束收起；手动点击覆盖默认 */
function ThinkingRow({
  itemKey,
  text,
  streaming,
  durationMs,
  nested,
}: {
  itemKey: string;
  text: string;
  streaming: boolean;
  durationMs: number | null;
  /** 展开的工具组内：不带图标，与组内工具行对齐 */
  nested?: boolean;
}) {
  const { t } = useI18n();
  const expandLiveReasoning = useSettingsStore((s) => s.expandLiveReasoning);
  const [userToggled, setUserToggled] = useState<boolean | null>(null);
  const expanded = thinkingRowExpanded(userToggled, streaming, expandLiveReasoning);
  const lastLine = streaming && !expanded ? lastNonEmptyLine(text) : null;
  // 关闭过渡期间沿用打开时的高度档位，避免流式结束自动收起首帧 max-h 从 112px 暴涨到 38vh 把时间线顶跳
  const compactWhileOpen = useRef(streaming);
  if (expanded) compactWhileOpen.current = streaming;
  const compactBody = expanded ? streaming : compactWhileOpen.current;
  return (
    <div data-enso="thinking" data-live={streaming ? '' : undefined}>
      <ToolSummaryRow
        icon={nested ? undefined : ThinkingSparkIcon}
        kind={streaming ? t('Thinking') : t('Thought')}
        running={streaming}
        separator={!streaming || lastLine !== null}
        summary={
          streaming ? (
            lastLine ? (
              <span className="min-w-0 truncate">{lastLine.text}</span>
            ) : undefined
          ) : (
            <span className="whitespace-nowrap">
              {durationMs !== null ? formatDuration(durationMs) : t('a few seconds')}
            </span>
          )
        }
        animate={streaming}
        contentKey={lastLine ? `reasoning-line:${lastLine.index}` : `${itemKey}:done`}
        refreshVersion={lastLine?.text}
        expanded={expanded}
        onToggle={() => setUserToggled(!expanded)}
      />
      <AnimatedCollapse open={expanded}>
        <ReasoningBody text={text} streaming={streaming} compact={compactBody} itemKey={itemKey} />
      </AnimatedCollapse>
    </div>
  );
}

/**
 * 展开的推理正文：高度封顶并独立滚动。
 * 长思考不封顶会把答复和输入框整体推出视口，所以只在框内滚动；
 * 流式期间若用户没往回滚，就跟着最新 token 走。
 */
function ReasoningBody({
  text,
  streaming,
  compact,
  itemKey,
}: {
  text: string;
  streaming: boolean;
  compact: boolean;
  itemKey: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  /** 默认贴底；用户向上翻看历史推理时暂停自动跟随 */
  const stickToBottom = useRef(true);
  // useLayoutEffect：推理块本身是个小滚动区，等 paint 之后再贴底会先画一帧旧位置，
  // 流式高频增量下这一帧滞后就是「思考小滚条在抖」的来源。
  // biome-ignore lint/correctness/useExhaustiveDependencies: text/streaming 只作为跟随触发信号，不参与计算
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !stickToBottom.current) return;
    body.scrollTop = body.scrollHeight;
  }, [text, streaming]);
  return (
    <div
      ref={bodyRef}
      data-reasoning-body=""
      onScroll={() => {
        const body = bodyRef.current;
        if (!body) return;
        stickToBottom.current = body.scrollHeight - body.scrollTop - body.clientHeight < 32;
      }}
      className={cn(
        // 流式时只开一个小窗口（约 4 行），像活动指示而不是正文；
        // 思考结束后用户主动展开才给完整高度。左侧竖线对齐 22px 图标中线。
        'scroll-stable scroll-pill mt-1.5 ml-[calc(10rem/14)] overflow-y-auto rounded-r-[calc(8rem/14)] border-l-2 border-border/80 bg-secondary/30 px-3.5 py-2.5 text-[calc(13rem/14)] leading-relaxed text-muted-foreground/85 whitespace-pre-wrap',
        compact ? 'max-h-28' : 'max-h-[min(16rem,38vh)]',
        streaming &&
          compact &&
          '[mask-image:linear-gradient(to_bottom,transparent_0%,currentColor_24%,currentColor_100%)]'
      )}
    >
      <PluginThinkingBody text={text} streaming={streaming} itemKey={itemKey} />
    </div>
  );
}

/** 后台任务完成事件：分隔线嵌字；点击展开详情与完整日志 */
function TaskNoteRow({ item }: { item: Extract<TimelineItem, { kind: 'task-note' }> }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  /** undefined=未读, null=文件不存在, string=内容。占位文案在渲染时 t()，切语言才会更新 */
  const [log, setLog] = useState<string | null | undefined>(undefined);
  const display = backgroundNotificationDisplay(item.detail);
  const match = /^Background task (\S+) finished \((.+?), ran (.+?)\)/.exec(item.summary);
  const text = match ? `${match[1]} · ${match[2]} · ${match[3]}` : item.summary;
  const logPath = display.logPath;

  useEffect(() => {
    if (!expanded || !logPath || log !== undefined) return;
    void window.electronAPI.files
      .read(logPath)
      .then((content) => {
        setLog(typeof content === 'string' ? content : null);
      })
      // 同 EditDiff：读失败也要落地成明确状态，否则一直是「加载中」
      .catch(() => setLog(null));
  }, [expanded, logPath, log]);

  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-3"
        title={display.detail}
      >
        <span className="h-px flex-1 bg-border" />
        <span className="flex shrink-0 items-center gap-1.5 text-[calc(11rem/14)] text-muted-foreground transition-colors hover:text-foreground">
          <Check className="h-3 w-3 text-green-600 dark:text-green-500" />
          {text}
          <ChevronRight className={cn('h-3 w-3 transition-transform', expanded && 'rotate-90')} />
        </span>
        <span className="h-px flex-1 bg-border" />
      </button>
      <AnimatedCollapse open={expanded}>
        <div className="mt-1.5 rounded-lg border border-border/60 bg-muted/20">
          <pre className="border-b border-border/60 px-3 py-2 font-mono text-[calc(11rem/14)] leading-relaxed whitespace-pre-wrap text-muted-foreground">
            {display.detail}
          </pre>
          <pre className="scroll-stable scroll-pill max-h-64 overflow-auto px-3 py-2 font-mono text-[calc(11rem/14)] leading-relaxed whitespace-pre-wrap text-muted-foreground">
            {logPath
              ? log === undefined
                ? t('Loading…')
                : stripAnsi(log ?? t('(log unavailable)'))
              : t('(no log available)')}
          </pre>
        </div>
      </AnimatedCollapse>
    </div>
  );
}

function CompactionProgressRow({
  state,
}: {
  state: Extract<TimelineItem, { kind: 'compaction-progress' }>['state'];
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2 text-[calc(11rem/14)] text-muted-foreground">
      <LoaderCircle className="h-3 w-3 animate-spin" />
      <span>{state === 'queued' ? t('Compacts after this turn') : t('Compacting…')}</span>
    </div>
  );
}

/**
 * compaction 分隔：之上的历史已被压缩出模型上下文；点击展开看模型拿到的摘要。
 * compaction-notice（锚在压缩时刻的提示）**不画分隔线**：它上方还包含仍在
 * 上下文里的保留段，画成线会被误读成「此线之上都已压出上下文」。
 */
function CompactionRow({
  item,
}: {
  item: Extract<TimelineItem, { kind: 'compaction' | 'compaction-notice' }>;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const divider = item.kind === 'compaction';
  const tokens = item.tokensBefore === null ? null : formatTokens(item.tokensBefore);
  const label = item.memory
    ? tokens === null
      ? t('Memory context compacted')
      : t('Memory context compacted ({{tokens}} tokens before)', { tokens })
    : item.verified
      ? tokens === null
        ? t('Verified context compacted')
        : t('Verified context compacted ({{tokens}} tokens before)', { tokens })
      : tokens === null
        ? t('Context compacted')
        : t('Context compacted ({{tokens}} tokens before)', { tokens });
  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className={cn('flex items-center gap-3', divider && 'w-full')}
        title={
          item.memory
            ? t(
                'Summary rendered from continuous memory. Messages above are no longer in the model context.'
              )
            : item.verified
              ? t(
                  'Verified summary from smart compaction. Messages above are no longer in the model context.'
                )
              : divider
                ? t('Messages above are no longer in the model context; only this summary is.')
                : t('Latest compaction summary — expand to read what the model kept.')
        }
      >
        {divider && <span className="h-px flex-1 bg-border" />}
        <span className="flex shrink-0 items-center gap-1.5 text-[calc(11rem/14)] text-muted-foreground transition-colors hover:text-foreground">
          <PackageMinus className="h-3 w-3" />
          {label}
          <ChevronRight className={cn('h-3 w-3 transition-transform', expanded && 'rotate-90')} />
        </span>
        {divider && <span className="h-px flex-1 bg-border" />}
      </button>
      <AnimatedCollapse open={expanded}>
        <pre className="scroll-stable scroll-pill mt-1.5 max-h-80 overflow-auto rounded-lg border border-border/60 bg-muted/20 px-3 py-2 font-mono text-[calc(11rem/14)] leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {item.summary || t('(summary unavailable)')}
        </pre>
      </AnimatedCollapse>
    </div>
  );
}

function sameGroupOutcomes(a: TimelineItem[], b: TimelineItem[]) {
  if (a === b) return true;
  // 流式刷新只比较分类输入，避免在 memo 比较器内反复解析终端报告。
  return (
    a.length === b.length &&
    a.every((row, i) => {
      const next = b[i];
      if (row === next || (row.kind !== 'tool' && next.kind !== 'tool')) return true;
      return (
        row.kind === 'tool' &&
        next.kind === 'tool' &&
        row.key === next.key &&
        row.state === next.state &&
        row.name === next.name &&
        row.output === next.output &&
        (row.command ?? row.summary) === (next.command ?? next.summary) &&
        row.backgroundTaskId === next.backgroundTaskId &&
        row.taskOutputId === next.taskOutputId &&
        row.shellFailure?.kind === next.shellFailure?.kind &&
        row.shellFailure?.exitCode === next.shellFailure?.exitCode
      );
    })
  );
}

function CheckStatus({ count = 0, rechecked }: { count?: number; rechecked?: boolean }) {
  const { t } = useI18n();
  if (!count && !rechecked) return null;
  return (
    <span className="shrink-0 whitespace-nowrap text-[calc(11rem/14)] font-medium text-muted-foreground tabular-nums">
      {count === 0
        ? t('Recheck passed')
        : count === 1
          ? t('1 check failed')
          : t('{{count}} checks failed', { count })}
    </span>
  );
}

/** 回合工作日志头文案：时长未知时不编造 0 秒 */
function worklogLabel(
  worklog: NonNullable<Extract<TimelineItem, { kind: 'tool-group' }>['worklog']>,
  t: TFunction
): string {
  const duration =
    worklog.durationMs !== undefined ? formatDuration(worklog.durationMs) : undefined;
  if (worklog.status === 'aborted')
    return duration ? t('Stopped after {{duration}}', { duration }) : t('Stopped');
  if (worklog.status === 'failed')
    return duration ? t('Failed after {{duration}}', { duration }) : t('Failed run');
  return duration ? t('Worked for {{duration}}', { duration }) : t('Worked');
}

/** 运行中的工作日志头：每秒刷新「工作中 N 秒」，只重渲染自身，不惊动整行 memo */
const LiveWorklogLabel = memo(function LiveWorklogLabel({ since }: { since?: number }) {
  const { t } = useI18n();
  const [, tick] = useState(0);
  useEffect(() => {
    if (since === undefined) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [since]);
  const label =
    since === undefined
      ? t('Working')
      : t('Working for {{duration}}', {
          duration: formatDuration(Math.max(0, Date.now() - since)),
        });
  return (
    <span className="t-shimmer truncate" data-text={label}>
      {label}
    </span>
  );
});

/** 把译文里的数量数字单独加粗提亮（如「读取 12 个文件」里的 12） */
function renderHighlightedCount(phrase: string, count: number): ReactNode {
  const digits = String(count);
  const at = phrase.indexOf(digits);
  if (at < 0) return phrase;
  return (
    <>
      {phrase.slice(0, at)}
      <span className="font-semibold text-foreground tabular-nums">{digits}</span>
      {phrase.slice(at + digits.length)}
    </>
  );
}

/** 统一过程汇总片段：读取 N 个文件，搜索 N 次，列出 N 个目录，运行 N 条命令 · 思考 Xs */
function StepTallyInline({
  stats,
  t,
  subtle = false,
}: {
  stats: Extract<TimelineItem, { kind: 'tool-group' }>['stats'];
  t: TFunction;
  /** 用在已工作头等弱化元数据行时降低整体字重与对比 */
  subtle?: boolean;
}) {
  const actions: Array<{ key: string; phrase: string; count: number }> = [];
  if (stats.reads > 0) {
    actions.push({
      key: 'reads',
      phrase: t('Read {{count}} files', { count: stats.reads }),
      count: stats.reads,
    });
  }
  if (stats.searches > 0) {
    actions.push({
      key: 'searches',
      phrase: t('Searched {{count}} times', { count: stats.searches }),
      count: stats.searches,
    });
  }
  if (stats.lists && stats.lists > 0) {
    actions.push({
      key: 'lists',
      phrase: t('Listed {{count}} dirs', { count: stats.lists }),
      count: stats.lists,
    });
  }
  if (stats.fetches && stats.fetches > 0) {
    actions.push({
      key: 'fetches',
      phrase: t('Fetched {{count}} pages', { count: stats.fetches }),
      count: stats.fetches,
    });
  }
  if (stats.commands > 0) {
    actions.push({
      key: 'commands',
      phrase: t('Ran {{count}} commands', { count: stats.commands }),
      count: stats.commands,
    });
  }
  if (stats.others > 0) {
    actions.push({
      key: 'others',
      phrase: t('{{count}} other calls', { count: stats.others }),
      count: stats.others,
    });
  }
  const thinkingText =
    stats.thinkingMs && stats.thinkingMs > 0
      ? t('Thinking {{duration}}', { duration: formatDuration(stats.thinkingMs) })
      : null;
  if (actions.length === 0 && !thinkingText) return null;
  const separator = t(', ');
  return (
    <span className={cn('min-w-0 truncate tracking-[-0.005em]', !subtle && 'text-foreground/78')}>
      {actions.map((action, index) => (
        <span key={action.key}>
          {index > 0 ? <span className="text-muted-foreground/55">{separator}</span> : null}
          {renderHighlightedCount(action.phrase, action.count)}
        </span>
      ))}
      {thinkingText && (
        <span className="text-[calc(12rem/14)] text-muted-foreground/65 tabular-nums">
          {actions.length > 0 && <span className="mx-1.5 text-muted-foreground/40">·</span>}
          {thinkingText}
        </span>
      )}
    </span>
  );
}

function hasStepTally(stats: Extract<TimelineItem, { kind: 'tool-group' }>['stats']): boolean {
  return (
    stats.reads > 0 ||
    stats.searches > 0 ||
    (stats.lists ?? 0) > 0 ||
    (stats.fetches ?? 0) > 0 ||
    stats.commands > 0 ||
    stats.others > 0 ||
    (stats.thinkingMs ?? 0) > 0
  );
}

/**
 * 回合工作日志头（对齐 ZCode「已工作 N 秒 ›」）：一行弱化文字 + 底部细线，不占时间线节点列。
 * 强制展开（中断 / 失败 / 无最终答案）时不可收起，也不显示 chevron。
 */
function WorklogHead({
  item,
  worklog,
  onToggle,
}: {
  item: Extract<TimelineItem, { kind: 'tool-group' }>;
  worklog: NonNullable<Extract<TimelineItem, { kind: 'tool-group' }>['worklog']>;
  onToggle?: (key: string) => void;
}) {
  const { t } = useI18n();
  const hasTally = hasStepTally(item.stats);
  const hasOutcome = !!(worklog.failed || worklog.checkFailures || worklog.rechecked);
  const fallbackDetail: string[] = [];
  if (!hasTally) {
    if (worklog.thinking > 0)
      fallbackDetail.push(t('{{count}} thinking steps', { count: worklog.thinking }));
    if (item.count > 0) fallbackDetail.push(t('{{count}} tool calls', { count: item.count }));
  }
  const label = (
    <>
      {worklog.status === 'running' ? (
        <LiveWorklogLabel since={worklog.startedAt} />
      ) : (
        <span className={cn('truncate', worklog.status === 'failed' && 'text-destructive')}>
          {worklogLabel(worklog, t)}
        </span>
      )}
      {!worklog.forced && (
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 opacity-70 transition-transform',
            item.expanded && 'rotate-90'
          )}
        />
      )}
    </>
  );
  return (
    <div
      data-worklog-head=""
      data-worklog-status={worklog.status}
      className={cn(
        'flex w-full items-center gap-2 text-[calc(12rem/14)] text-muted-foreground',
        hasOutcome && '@max-[28rem]:flex-wrap'
      )}
    >
      {worklog.status === 'running' ? (
        <span
          aria-hidden="true"
          className="inline-flex size-[calc(14rem/14)] shrink-0 items-center justify-center"
        >
          <svg viewBox="0 0 14 14" aria-hidden="true" className="size-full overflow-visible">
            <circle cx="7" cy="7" r="4.8" className="codekiln-status-track" />
            <circle cx="7" cy="7" r="4.8" className="codekiln-status-orbit" />
            <circle cx="7" cy="7" r="1.65" className="codekiln-status-core" />
          </svg>
        </span>
      ) : (
        <CircleCheck
          className={cn(
            'size-[calc(14rem/14)] shrink-0',
            worklog.status === 'failed' ? 'text-destructive' : 'text-success'
          )}
          aria-hidden
        />
      )}
      {worklog.forced ? (
        <div className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground/80">
          {label}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => onToggle?.(item.key)}
          aria-expanded={item.expanded}
          className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1 -mx-1 py-0.5 text-left font-medium text-foreground/75 transition-colors hover:bg-secondary/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </button>
      )}
      {!item.expanded && (hasTally || fallbackDetail.length > 0) && (
        <span className={hasOutcome ? 'hidden @min-[28rem]:contents' : 'contents'}>
          <span aria-hidden="true" className="shrink-0 text-muted-foreground/40">
            ·
          </span>
          <span className="min-w-0 truncate text-muted-foreground/80">
            {hasTally ? (
              <StepTallyInline stats={item.stats} t={t} subtle />
            ) : (
              fallbackDetail.join(' · ')
            )}
          </span>
        </span>
      )}
      <span aria-hidden="true" className="hidden h-px flex-1 bg-border/50 @min-[28rem]:block" />
      {hasOutcome && (
        <span className="ml-auto inline-flex flex-wrap items-center justify-end gap-2">
          <CheckStatus
            count={worklog.checkFailures}
            rechecked={worklog.failed === 0 && worklog.rechecked}
          />
          {worklog.failed > 0 && (
            <span className="shrink-0 rounded-full bg-destructive/12 px-2 py-0.5 text-[calc(11rem/14)] font-medium text-destructive">
              {t('{{count}} calls failed', { count: worklog.failed })}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

/** 收拢的工具组头：精简模式下展示统一动作汇总 + 思考时长，点击展开为平铺时间序列表 */
function ToolGroupRow({
  item,
  onToggle,
}: {
  item: Extract<TimelineItem, { kind: 'tool-group' }>;
  onToggle?: (key: string) => void;
}) {
  const { t } = useI18n();
  const compact = useSettingsStore((s) => s.compactReadOnlyTools);
  if (item.worklog) return <WorklogHead item={item} worklog={item.worklog} onToggle={onToggle} />;
  if (item.browser) return <BrowserActivityHead item={item} onToggle={onToggle} />;
  const parts: string[] = [];
  if (item.stats.commands > 0)
    parts.push(t('ran {{count}} commands', { count: item.stats.commands }));
  if (item.stats.reads > 0) parts.push(t('read {{count}} files', { count: item.stats.reads }));
  if (item.stats.searches > 0)
    parts.push(t('searched {{count}} times', { count: item.stats.searches }));
  if (item.stats.lists && item.stats.lists > 0)
    parts.push(t('Listed {{count}} dirs', { count: item.stats.lists }));
  if (item.stats.fetches && item.stats.fetches > 0)
    parts.push(t('Fetched {{count}} pages', { count: item.stats.fetches }));
  if (item.stats.others > 0) parts.push(t('{{count}} other calls', { count: item.stats.others }));
  const {
    failed: failedCount,
    notFound: notFoundCount,
    checkFailures,
    rechecked,
  } = summarizeToolOutcomes(item.children);
  const explore = item.explore;
  const running = item.exploring;
  const unifiedCompact = compact && !explore && !item.terminal;
  // 精简过程组统一使用 Layers 图标，与单条终端/搜索行形成清晰视觉区分
  const groupIcon = explore ? Compass : item.terminal ? Terminal : unifiedCompact ? Layers : Search;
  const kind = explore
    ? toolLabel('explore_fold', t)
    : item.terminal
      ? t(running ? 'Executing' : 'Terminal')
      : unifiedCompact
        ? undefined
        : t('{{count}} tool calls', { count: item.count });
  const detail = explore
    ? [explore.goal, t('{{count}} tool calls', { count: item.count })].filter(Boolean)
    : item.terminal
      ? [t('{{count}} command(s)', { count: item.count })]
      : parts;
  const summaryNode = unifiedCompact ? (
    <StepTallyInline stats={item.stats} t={t} />
  ) : detail.length > 0 ? (
    <span className="min-w-0 truncate">{detail.join(' · ')}</span>
  ) : undefined;
  const head = (
    <div data-explore-head={explore ? '' : undefined}>
      <ToolSummaryRow
        icon={groupIcon}
        kind={kind}
        separator={!unifiedCompact}
        summary={summaryNode}
        animate={false}
        status={
          failedCount > 0 || notFoundCount > 0 || checkFailures > 0 || rechecked ? (
            <span className="inline-flex shrink-0 items-center gap-1.5">
              <CheckStatus count={checkFailures} rechecked={failedCount === 0 && rechecked} />
              {failedCount > 0 && (
                <span className="shrink-0 whitespace-nowrap rounded-full bg-destructive/10 px-1.5 py-px text-[calc(11rem/14)] font-medium text-destructive tabular-nums">
                  {t('{{count}} failed', { count: failedCount })}
                </span>
              )}
              {notFoundCount > 0 && (
                <span className="shrink-0 whitespace-nowrap rounded-full bg-secondary/80 px-1.5 py-px text-[calc(11rem/14)] text-muted-foreground tabular-nums">
                  {t('{{count}} not found', { count: notFoundCount })}
                </span>
              )}
            </span>
          ) : undefined
        }
        running={running}
        expanded={item.expanded}
        title={explore?.goal}
        onToggle={() => {
          if (explore?.steps) onToggle?.(exploreStepsKey(item.key));
          onToggle?.(item.key);
        }}
      />
    </div>
  );
  if (!explore) return head;
  // 探索组首层展开只给目标与结果，过程另开一层才平铺原始行
  return (
    <>
      {head}
      <AnimatedCollapse open={item.expanded}>
        <div
          data-slot="tool-details"
          className="relative z-[1] mt-1.5 mb-2 overflow-hidden rounded-[calc(11rem/14)] border border-border/75 bg-card/95 text-sm shadow-[0_1px_2px_rgb(0_0_0/0.04)] dark:shadow-[0_1px_3px_rgb(0_0_0/0.35)]"
        >
          {explore.goal && (
            <div className="border-b border-border/55 bg-secondary/25 px-3.5 py-2.5">
              <div className="mb-1 text-[calc(11rem/14)] font-medium text-muted-foreground">
                {t('Goal')}
              </div>
              <p className="whitespace-pre-wrap text-[calc(13rem/14)] leading-relaxed">
                {explore.goal}
              </p>
            </div>
          )}
          {explore.report && (
            <div className="border-b border-border/55 px-3.5 py-2.5">
              <div className="mb-1 text-[calc(11rem/14)] font-medium text-muted-foreground">
                {t('Result')}
              </div>
              <Markdown text={explore.report} />
            </div>
          )}
          <button
            type="button"
            onClick={() => onToggle?.(exploreStepsKey(item.key))}
            className="flex w-full items-center gap-1.5 bg-secondary/30 px-3.5 py-2 text-left text-[calc(11.5rem/14)] text-muted-foreground transition-colors hover:bg-secondary/65 hover:text-foreground"
          >
            <ChevronRight
              className={cn('h-3 w-3 shrink-0 transition-transform', explore.steps && 'rotate-90')}
            />
            <span className="font-medium">
              {explore.steps ? t('Hide process') : t('Show process')}
            </span>
            <span className="opacity-75">· {t('{{count}} tool calls', { count: item.count })}</span>
          </button>
        </div>
      </AnimatedCollapse>
    </>
  );
}

/** 工具详情独立跟随底部：用户上滚时暂停，滚回底部后恢复。 */
function ToolContentScroller({
  children,
  className,
  follow,
}: {
  children: ReactNode;
  className?: string;
  follow: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(follow);
  const followEnabledRef = useRef(follow);
  const programmaticTargetRef = useRef<number | null>(null);
  const touchYRef = useRef<number | null>(null);
  const frameRef = useRef(0);
  followEnabledRef.current = follow;

  const pauseFollowing = useCallback(() => {
    followingRef.current = false;
    programmaticTargetRef.current = null;
    cancelAnimationFrame(frameRef.current);
  }, []);
  const pinToBottom = useCallback(() => {
    if (!followEnabledRef.current || !followingRef.current) return;
    cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      const scroller = scrollerRef.current;
      if (!scroller || !followEnabledRef.current || !followingRef.current) return;
      const target = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      programmaticTargetRef.current = target;
      scroller.scrollTop = target;
    });
  }, []);

  useEffect(() => {
    if (follow) {
      followingRef.current = true;
      pinToBottom();
    } else {
      programmaticTargetRef.current = null;
      cancelAnimationFrame(frameRef.current);
    }
  }, [follow, pinToBottom]);
  useEffect(pinToBottom);
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(pinToBottom);
    observer.observe(content);
    return () => observer.disconnect();
  }, [pinToBottom]);
  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  return (
    <div
      ref={scrollerRef}
      onWheel={(event) => {
        if (event.deltaY < 0) pauseFollowing();
      }}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        pauseFollowing();
      }}
      onTouchStart={(event) => {
        touchYRef.current = event.touches[0]?.clientY ?? null;
      }}
      onTouchMove={(event) => {
        const y = event.touches[0]?.clientY;
        if (y !== undefined && touchYRef.current !== null && y > touchYRef.current) {
          pauseFollowing();
        }
        touchYRef.current = y ?? null;
      }}
      onTouchEnd={() => {
        touchYRef.current = null;
      }}
      onScroll={(event) => {
        if (!followEnabledRef.current) return;
        const scroller = event.currentTarget;
        const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
        if (atBottom) {
          followingRef.current = true;
          programmaticTargetRef.current = null;
          return;
        }
        const target = programmaticTargetRef.current;
        if (target !== null && scroller.scrollTop >= target - 2) {
          programmaticTargetRef.current = null;
          pinToBottom();
          return;
        }
        pauseFollowing();
      }}
      className={cn('scroll-stable max-h-96 overflow-auto [overflow-anchor:none]', className)}
    >
      <div ref={contentRef}>{children}</div>
    </div>
  );
}

function formatSandboxValue(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? '';
  } catch {
    return String(value);
  }
}

function SandboxOutput({
  source,
  output,
  view,
}: {
  source?: string | null;
  output: string | null;
  view: SandboxView | null;
}) {
  const { t } = useI18n();
  const value =
    view?.status === 'completed' ? formatSandboxValue(view.value) : (view?.error ?? output);
  const cleanValue = value ? stripAnsi(value) : null;
  const sourceLines = source ? source.split('\n').length : 0;
  const outputLines = cleanValue ? cleanValue.split('\n').length : 0;
  const hasCalls = Boolean(view && view.calls.length > 0);
  const failedCalls = view?.calls.filter((call) => !call.ok) ?? [];

  return (
    <div className="divide-y divide-border/55">
      {source ? (
        <div data-sandbox-section="script">
          <div className="flex items-center justify-between border-b border-border/50 bg-secondary/45 px-3 py-1.5 text-[calc(11rem/14)] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="font-medium text-foreground/75">{t('Script')}</span>
              <span className="rounded bg-background/80 px-1.5 py-px font-mono text-[calc(10rem/14)] text-muted-foreground/80">
                JS
              </span>
            </span>
            <span className="font-mono text-[calc(10.5rem/14)] text-muted-foreground/70 tabular-nums">
              {sourceLines}L
            </span>
          </div>
          <CodeBlock code={source} language="javascript" embedded />
        </div>
      ) : null}
      {hasCalls && view ? (
        <div data-sandbox-section="calls" className="bg-secondary/20">
          <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
            {[...new Map(view.calls.map((call) => [call.name, call])).keys()].map((name) => {
              const group = view.calls.filter((call) => call.name === name);
              const failed = group.some((call) => !call.ok);
              return (
                <span
                  key={name}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[calc(11rem/14)]',
                    failed
                      ? 'border-destructive/35 bg-destructive/8 text-destructive'
                      : 'border-border/65 bg-background/75 text-foreground/80'
                  )}
                  title={group
                    .map((call) => call.summary)
                    .filter(Boolean)
                    .join('\n')}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-[calc(5rem/14)] shrink-0 rounded-full',
                      failed ? 'bg-destructive' : 'bg-success/85'
                    )}
                  />
                  <span>{name}</span>
                  <span className="text-muted-foreground/75 tabular-nums">×{group.length}</span>
                </span>
              );
            })}
          </div>
          {failedCalls.length > 0 && (
            <ul className="space-y-1 border-t border-destructive/20 bg-destructive/6 px-3 py-2 font-mono text-[calc(11rem/14)] text-destructive">
              {failedCalls.map((call, index) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: 沙箱同一次执行的失败调用列表只追加、顺序稳定
                  key={`${call.name}-${call.summary ?? ''}-${index}`}
                  className="break-words"
                >
                  {[call.name, call.summary, call.error].filter(Boolean).join(' · ')}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {cleanValue ? (
        <div data-sandbox-section="output">
          <div className="flex items-center justify-between border-b border-border/50 bg-secondary/45 px-3 py-1.5 text-[calc(11rem/14)] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="font-medium text-foreground/75">{t('Output')}</span>
              {outputLines > 1 && (
                <span className="font-mono text-[calc(10.5rem/14)] text-muted-foreground/70 tabular-nums">
                  {outputLines}L
                </span>
              )}
            </span>
            <CopyButton
              text={cleanValue}
              className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground"
            />
          </div>
          {view?.status === 'completed' && typeof view.value !== 'string' ? (
            <CodeBlock code={value ?? ''} language="json" embedded />
          ) : (
            <pre className="bg-background/50 px-3.5 py-2.5 font-mono text-[calc(11.5rem/14)] leading-relaxed text-foreground/80 whitespace-pre-wrap dark:bg-background/25">
              {cleanValue}
            </pre>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** 连续看图共用一个展开入口，不再为每张缩略图套一层工具详情卡。 */
function ReadImagesRow({ images }: { images: ImageRead[] }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  return (
    <div data-slot="read-images" className="min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="codekiln-step-trigger flex min-h-[calc(30rem/14)] items-center gap-1.5 rounded-[8px] text-[calc(13rem/14)] text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="inline-flex size-[calc(22rem/14)] shrink-0 items-center justify-center">
          <Images aria-hidden className="size-[calc(15rem/14)]" />
        </span>
        {images.length === 1
          ? t('Viewed 1 image')
          : t('Viewed {{count}} images', { count: images.length })}
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
            expanded && 'rotate-90'
          )}
        />
      </button>
      <AnimatedCollapse open={expanded}>
        <div className="ml-[calc(10rem/14)] border-l border-border/75 py-1 pl-[calc(16rem/14)]">
          <div className="flex min-w-0 flex-wrap items-start gap-1.5">
            {images.map((image) => (
              <ReadImagePreview
                key={`${image.key}:${image.imagePath}`}
                path={image.imagePath}
                toolCallId={image.imageToolCallId}
                thumbnailLabel={image.summary}
                fallback={
                  <div className="max-h-48 min-w-0 max-w-full overflow-auto rounded-[8px] border border-border/75">
                    <p className="truncate px-3 py-1 text-xs text-muted-foreground">
                      {image.summary} · {t('Image file unavailable')}
                    </p>
                    <ReadFileView path={image.summary} contents={image.output ?? ''} />
                  </div>
                }
              />
            ))}
          </div>
          {images.map((image) => (
            <Fragment key={image.key}>
              {image.approvalReview && <ApprovalReviewBar value={image.approvalReview} />}
              {!!image.pluginArtifacts?.length && (
                <PluginArtifactsCard artifacts={image.pluginArtifacts} />
              )}
              {image.rtk && <RtkToolStatsBar value={image.rtk} />}
              {image.notices && <ToolNotices notices={image.notices} />}
            </Fragment>
          ))}
        </div>
      </AnimatedCollapse>
    </div>
  );
}

/**
 * read 图片：按原文件渲染，限制最大边，点开看全图。
 * 本机（Electron）走 local-image:// 特权协议，读不到时退回文本详情；
 * 远程宿主（手机 PWA 浏览器）没有这个协议，改为经 host 取图，
 * 加载中与失败都有可见状态（不留空白、不静默藏掉）。
 */
export function ReadImagePreview({
  path,
  toolCallId,
  thumbnailLabel,
  fallback,
}: {
  path: string;
  toolCallId?: string;
  thumbnailLabel?: string;
  fallback: ReactNode;
}) {
  const { state, remote, retry, invalidate } = useLocalImageSource(path, toolCallId);
  const zoom = useContext(ReadImageZoomContext);
  const scope = useChatHost()?.localImageScope;
  return (
    <ReadImagePreviewView
      state={state}
      path={path}
      thumbnailLabel={thumbnailLabel}
      fallback={fallback}
      remote={remote}
      onZoom={
        zoom && toolCallId && (state.status === 'local' || state.status === 'ready')
          ? () => zoom({ toolCallId, path, src: state.src, scope })
          : undefined
      }
      onRetry={retry}
      onBroken={invalidate}
    />
  );
}

/** 纯展示层：便于按四种状态做渲染断言 */
export function ReadImagePreviewView({
  state,
  // path 仅用于调用方定位（失败绑定改按 src 判定），这里不再参与渲染
  path: _path,
  thumbnailLabel,
  fallback,
  remote,
  onZoom,
  onRetry,
  onBroken,
}: {
  state: LocalImageSource;
  path: string;
  thumbnailLabel?: string;
  fallback: ReactNode;
  remote: boolean;
  onZoom?: () => void;
  onRetry: () => void;
  onBroken?: () => void;
}) {
  const { t } = useI18n();
  /*
   * 解码失败绑定到「具体那一份像素」而不是一个布尔：布尔要靠 effect 清理，
   * 而 effect 与 <img> 的 error 事件存在先后竞态，会把刚设上的失败又清成
   * 「成功但 0 宽」的空白。按 src 记失败后，换新像素自动解除，同像素永久失败。
   */
  const activeSrc = state.status === 'ready' || state.status === 'local' ? state.src : null;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = activeSrc !== null && failedSrc === activeSrc;
  if (state.status === 'loading') {
    return (
      <div
        data-slot="read-image-loading"
        className="flex w-full min-w-0 items-center gap-2 px-3 py-3 text-muted-foreground text-xs"
      >
        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
        <span>{t('Loading image…')}</span>
      </div>
    );
  }
  if (state.status === 'error' || (failed && remote)) {
    const error = state.status === 'error' ? state.error : 'failed';
    return (
      <div data-slot="read-image-error" className="w-full min-w-0 px-3 py-2 text-xs">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
          <span>{localImageErrorText(error, t)}</span>
          <button
            type="button"
            onClick={onRetry}
            className="rounded border px-1.5 py-0.5 font-medium transition-colors hover:bg-accent"
          >
            {t('Retry')}
          </button>
        </p>
        {fallback}
      </div>
    );
  }
  // 本机读不到原文件时保持旧行为：退回文本详情
  if (failed) return fallback;
  const thumbnail = thumbnailLabel !== undefined;
  return (
    <div
      data-slot="read-image"
      className={thumbnail ? 'min-w-0 max-w-full' : 'w-full min-w-0 px-3 py-3'}
    >
      <ZoomableImage
        src={state.src}
        alt={thumbnailLabel}
        onZoom={onZoom}
        onLoad={(event) => {
          // 远程宿主是浏览器自己解码的 data URL：complete 但 0 宽就是解不出，不能当成功
          // （本机走 local-image:// 特权协议，保持原有「load 即可」语义）
          if (remote && event.currentTarget.naturalWidth === 0) {
            setFailedSrc(state.src);
            onBroken?.();
          }
        }}
        onError={() => {
          setFailedSrc(state.src);
          // 坏像素不能留在宿主缓存里，重试必须重新取一张
          onBroken?.();
        }}
        frameClassName={
          thumbnail
            ? 'block max-w-full overflow-hidden rounded-[8px] border border-border bg-muted/40 transition-colors hover:border-muted-foreground/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            : 'block w-full'
        }
        className={
          thumbnail
            ? 'block h-24 w-auto max-w-full object-contain'
            : 'mx-auto block max-h-80 max-w-full rounded-md bg-muted/40 object-contain'
        }
      />
      {/*
       * 远程宿主（手机）没有文件监视：同名图片被覆盖后只能由用户主动取新版本。
       * 这里给一个始终可见、移动端可点的刷新入口，而不是只在失败时才有。
       */}
      {remote && (
        <div className="mt-1 flex justify-end">
          <button
            type="button"
            data-slot="read-image-refresh"
            onClick={onRetry}
            className="rounded-md border px-2 py-1 text-[calc(11rem/14)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {t('Refresh image')}
          </button>
        </div>
      )}
    </div>
  );
}

/** 单行工具摘要：状态点/图标 + 工具名 + 参数摘要；edit 展开为 diff,write 展开为写入内容,其余为输出 */
function ToolRow({ item }: { item: Extract<TimelineItem, { kind: 'tool' }> }) {
  const { t } = useI18n();
  const host = useChatHost();
  const parentId = useContext(ChatSessionContext) ?? host?.sessionId;
  const { openableAgentIds, openAgent } = useSubagentProcess(parentId, item.subagentAgentIds ?? []);
  const singleAgentId =
    item.subagentAgentIds?.length === 1 && item.subagentOp !== 'wait' && item.subagentOp !== 'list'
      ? item.subagentAgentIds[0]
      : undefined;
  const activateAgent =
    singleAgentId && openableAgentIds.has(singleAgentId)
      ? () => openAgent(singleAgentId)
      : undefined;
  const compactReadOnly = useSettingsStore((s) => s.compactReadOnlyTools);
  const expandLiveEdits = useSettingsStore((s) => s.expandLiveEdits);
  const compact = compactReadOnly && item.name !== 'bash' && isReadOnlyTool(item);
  const hasDiff = Boolean(item.edits && item.edits.length > 0);
  const hasWrite = Boolean(item.writeContent);
  const hasFileChanges = Boolean(item.fileChanges && item.fileChanges.length > 0);
  const sandbox = item.sandbox ?? null;
  const failedCalls = sandbox?.calls.filter((call) => !call.ok) ?? [];
  // 消息类工具展开显示发出的正文（投递回执已在 timeline 剥掉）；出错时只显示错误输出
  const sentMessage = item.state === 'error' ? null : item.sentMessage;
  const hasImage = Boolean(item.imagePath) && item.state !== 'error';
  const mcp = parseMcpToolName(item.name);
  // 子代理按 id 指代的操作：动作词在前，长标题截断时动作仍可见
  const summary = item.subagentOp
    ? [t(SUBAGENT_OP_LABEL_KEYS[item.subagentOp]), item.summary].filter(Boolean).join(' · ')
    : item.summary;
  const headerSummary =
    item.nestedPending && item.state === 'running'
      ? `${summary} · ${item.nestedPending} pending`
      : sandbox?.calls.length && item.state !== 'error'
        ? summarizeSandboxCalls(sandbox.calls)
        : summary;
  const hasBody = Boolean(
    item.output || item.source || sentMessage || item.ask || sandbox?.calls.length
  );
  const notices = item.notices ?? [];
  // 子代理等待行：运行中可展开看在等的子代理各自在干什么
  const waitProgress = item.state === 'running' && item.waiting === 'subagent' && !host;
  const expandable =
    hasDiff ||
    hasWrite ||
    hasFileChanges ||
    hasBody ||
    waitProgress ||
    hasImage ||
    notices.length > 0;
  // edit 的 diff 与 write 的内容只在本轮直播（running）且开启 expandLiveEdits 时默认展开；
  // 历史会话挂载时全部折叠——否则切会话时视口内成排 FileDiff 同步解析+高亮，
  // 主线程阻塞几秒白屏。read 图片完成后会切到 ReadImagesRow 缩略图组，运行中不再自动展开大图。
  const autoExpand = expandLiveEdits && (hasDiff || hasWrite) && item.state === 'running';
  const [expanded, setExpanded] = useState(autoExpand);
  const subagentReceipt =
    expanded && item.name === 'subagent' && item.state !== 'error'
      ? parseSubagentReceipt(item.subagentOp, item.output)
      : null;
  const previouslyHadFileChanges = useRef(hasFileChanges);
  // apply_patch 只在终态结果中拿到真实 diff：必须按「本行从无到有」识别直播，历史首次挂载不展开。
  useEffect(() => {
    const appliedChangesArrived = shouldAutoExpandAppliedFileChanges(
      item,
      previouslyHadFileChanges.current
    );
    previouslyHadFileChanges.current = hasFileChanges;
    if (autoExpand || (expandLiveEdits && appliedChangesArrived)) setExpanded(true);
  }, [autoExpand, expandLiveEdits, hasFileChanges, item]);

  if (item.todos) return <TodoRow todos={item.todos} />;
  if (item.name.startsWith('goal_')) return <GoalSignalRow item={item} />;
  if (item.plan && item.state !== 'error') return <PlanRow plan={item.plan} />;

  const busy = item.state === 'running' || item.state === 'reviewing';
  // read 未找到：弱化为「路径 · 文件不存在」，不当失败标红
  const missingFile = isMissingFileRead(item);
  const observation = toolObservation(item);
  const failed = item.state === 'error' && !missingFile && !observation;
  const delta = toolLineDelta(item);
  const status = (
    <>
      {failedCalls.length > 0 && (
        <span className="shrink-0 whitespace-nowrap text-destructive">
          {t('{{count}} calls failed', { count: failedCalls.length })}
        </span>
      )}
      {item.backgroundTaskId && (
        <span className="shrink-0 whitespace-nowrap" title={item.backgroundTaskId}>
          {t('Moved to background')}
        </span>
      )}
      {observation ? (
        <span className="shrink-0 whitespace-nowrap text-muted-foreground">
          {observation === 'no-match'
            ? t('No matches')
            : observation === 'tests'
              ? t('Tests did not pass')
              : t('Check failed')}
        </span>
      ) : (
        item.shellFailure && (
          <span
            className="shrink-0 whitespace-nowrap"
            title={t(SHELL_FAILURE_DISPLAY[item.shellFailure.kind].next)}
          >
            {t(SHELL_FAILURE_DISPLAY[item.shellFailure.kind].label)}
          </span>
        )
      )}
      {item.state === 'reviewing' && (
        <span
          className="t-shimmer shrink-0 whitespace-nowrap"
          data-text={t('Assistant reviewing…')}
        >
          {t('Assistant reviewing…')}
        </span>
      )}
      {item.agentMeta && (
        <span className="shrink-0 whitespace-nowrap font-mono text-[calc(11rem/14)]">
          {[
            item.agentMeta.modelId,
            item.agentMeta.outputTokens ? `${item.agentMeta.outputTokens} tok` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      )}
    </>
  );
  return (
    <div
      className="group/tool min-w-0"
      data-tool-style={compact ? 'compact' : 'full'}
      data-tool-nested={item.nested ? '' : undefined}
    >
      <ToolSummaryRow
        icon={item.nested ? undefined : toolIcon(item.name)}
        kind={toolKindLabel(item, busy, t)}
        summary={
          failed && item.output ? (
            <span className="min-w-0 truncate text-destructive/90">
              {summary && item.name === 'apply_patch' && hasFileChanges
                ? `${headerSummary} · ${firstLine(item.output)}`
                : firstLine(item.output)}
            </span>
          ) : missingFile ? (
            <span className="min-w-0 truncate">
              {headerSummary} · {t('File not found')}
            </span>
          ) : summary ? (
            <span className="min-w-0 truncate">{headerSummary}</span>
          ) : undefined
        }
        trailing={delta ? <DiffCount added={delta.added} removed={delta.removed} /> : undefined}
        status={status}
        running={busy}
        failed={failed}
        expanded={expanded && expandable}
        canToggle={expandable}
        title={item.command ?? item.summary}
        onToggle={() => setExpanded((v) => !v)}
        onActivate={activateAgent}
        actionLabel={t('View subagent process')}
        actions={
          <>
            {item.name === 'subagent' &&
              !activateAgent &&
              [...openableAgentIds].map((id) => (
                <button
                  key={id}
                  type="button"
                  title={t('View subagent process')}
                  data-subagent-open={id}
                  className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[calc(11rem/14)] text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={() => openAgent(id)}
                >
                  <Bot className="size-3" />
                  {t('View process')}
                </button>
              ))}
            {item.state === 'running' && item.callId && !host && (
              <MoveToBackgroundButton callId={item.callId} waiting={Boolean(item.waiting)} />
            )}
            {!host &&
              (hasDiff || hasWrite || hasFileChanges) &&
              (item.state === 'ok' || hasFileChanges) && (
                <button
                  type="button"
                  title={t('Open in side panel')}
                  className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 opacity-0 transition-[opacity,color] group-hover/tool:opacity-100 hover:bg-muted hover:text-foreground"
                  onClick={() => addSidePanelChanges()}
                >
                  <GitCompare className="h-3 w-3" />
                </button>
              )}
          </>
        }
      />
      {parentId && item.designCards && item.designCards.length > 0 && (
        <DesignToolCards
          cards={item.designCards}
          pending={item.state === 'running'}
          messageId={item.key}
          sessionId={parentId}
        />
      )}
      {(item.name === 'generate_image' || item.name === 'edit_image') &&
        item.state === 'running' && <GeneratedImageSkeleton editing={item.name === 'edit_image'} />}
      {(item.name === 'generate_image' || item.name === 'edit_image') &&
        item.imagePath &&
        item.state === 'ok' && (
          <GeneratedImageCard
            key={item.imagePath}
            path={item.imagePath}
            output={item.output ?? ''}
            sessionId={parentId ?? undefined}
          />
        )}
      <AnimatedCollapse open={expanded && expandable}>
        <div
          data-slot="tool-details"
          className="relative z-[1] mt-1.5 mb-2 overflow-hidden rounded-[calc(11rem/14)] border border-border/75 bg-card/95 shadow-[0_1px_2px_rgb(0_0_0/0.04)] dark:shadow-[0_1px_3px_rgb(0_0_0/0.35)]"
        >
          {mcp && (
            <div className="truncate border-b border-border/60 px-3 py-1 font-mono text-[calc(11rem/14)] text-muted-foreground">
              {mcp.server}.{mcp.tool}
            </div>
          )}
          {waitProgress && (
            <SubagentWaitProgress
              agentIds={item.subagentTitles ? Object.keys(item.subagentTitles) : undefined}
            />
          )}
          {hasDiff && item.edits && (
            <ToolContentScroller follow={item.state === 'running'}>
              <EditDiff path={item.summary} blocks={item.edits} />
            </ToolContentScroller>
          )}
          {hasFileChanges && item.fileChanges && (
            <ToolContentScroller follow={item.state === 'running'}>
              {item.fileChanges.map((change, index) => (
                <div
                  key={`${change.type}:${diffCacheKey(change.path, change.oldText, change.newText)}`}
                >
                  <div
                    className={cn(
                      'flex items-center gap-2 border-border/60 px-3 py-1 font-mono text-[calc(11rem/14)] text-muted-foreground',
                      (index > 0 || hasDiff) && 'border-t'
                    )}
                  >
                    <span className="uppercase">{change.type}</span>
                    <span className="min-w-0 flex-1 truncate" title={change.path}>
                      {change.path}
                    </span>
                    {change.truncated && <span>{t('Truncated preview')}</span>}
                  </div>
                  <EditDiff path={change.path} blocks={[change]} snapshot={change} />
                </div>
              ))}
            </ToolContentScroller>
          )}
          {shouldShowToolOutputAfterFileChanges(item) && (
            <ToolContentScroller follow={false} className="border-t border-border/60">
              <pre className="px-3 py-2 font-mono text-[calc(11rem/14)] leading-relaxed text-muted-foreground whitespace-pre-wrap">
                {stripAnsi(item.output ?? '')}
              </pre>
            </ToolContentScroller>
          )}
          {hasWrite && item.writeContent && (
            <ToolContentScroller
              follow={item.state === 'running'}
              className={cn((hasDiff || hasFileChanges) && 'border-t border-border/60')}
            >
              <ReadFileView path={item.summary} contents={item.writeContent} />
            </ToolContentScroller>
          )}
          {!hasDiff && !hasWrite && !hasFileChanges && (hasBody || hasImage) && (
            <ToolContentScroller follow={item.state === 'running'}>
              {isSandboxTool(item.name) ? (
                <SandboxOutput source={item.source} output={item.output} view={sandbox} />
              ) : item.name === 'bash' ? (
                <TerminalOutput
                  command={item.command ?? item.summary}
                  output={item.output ?? ''}
                  failure={observation ? undefined : item.shellFailure}
                />
              ) : item.name === 'read' && hasImage && item.imagePath ? (
                <div className="flex min-w-0 flex-wrap items-start p-2">
                  <ReadImagePreview
                    key={item.imagePath}
                    path={item.imagePath}
                    toolCallId={item.imageToolCallId}
                    thumbnailLabel={item.summary}
                    fallback={
                      <div className="w-full min-w-0">
                        <ReadFileView path={item.summary} contents={item.output ?? ''} />
                      </div>
                    }
                  />
                </div>
              ) : item.name === 'read' && item.state !== 'error' ? (
                <ReadFileView path={item.summary} contents={item.output ?? ''} />
              ) : item.name === 'subagent' &&
                item.state !== 'error' &&
                !sentMessage &&
                !subagentReceipt ? (
                <div className="px-3 py-2 text-sm">
                  <Markdown text={item.output ?? ''} />
                </div>
              ) : (
                <>
                  {item.ask && <AskUserResult ask={item.ask} waiting={item.state === 'running'} />}
                  {sentMessage && (
                    <div className="px-3 py-2 text-sm">
                      <Markdown text={sentMessage} />
                    </div>
                  )}
                  {subagentReceipt ? (
                    <SubagentResult
                      view={subagentReceipt}
                      titles={item.subagentTitles}
                      onOpenAgent={openAgent}
                      openableAgentIds={openableAgentIds}
                    />
                  ) : (
                    item.output && (
                      <pre className="px-3 py-2 font-mono text-[calc(11rem/14)] leading-relaxed text-muted-foreground whitespace-pre-wrap">
                        {stripAnsi(item.output)}
                      </pre>
                    )
                  )}
                </>
              )}
              {item.approvalReview && <ApprovalReviewBar value={item.approvalReview} />}
              {!!item.pluginArtifacts?.length && (
                <PluginArtifactsCard artifacts={item.pluginArtifacts} />
              )}
              <PluginToolCardSlot
                name={item.name}
                output={item.output ?? null}
                state={item.state}
              />
              <RtkToolStatsBar value={item.rtk} />
            </ToolContentScroller>
          )}
          <ToolNotices notices={notices} />
        </div>
      </AnimatedCollapse>
    </div>
  );
}

/** goal 终止信号行:目标完成/受阻/等待的醒目标记(摘要即 agent 给的证据/原因) */
function GoalSignalRow({ item }: { item: Extract<TimelineItem, { kind: 'tool' }> }) {
  const { t } = useI18n();
  const kind = item.name.replace('goal_', '');
  const label =
    kind === 'complete'
      ? t('Goal completed')
      : kind === 'blocked'
        ? t('Goal blocked')
        : t('Goal waiting');
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-lg border px-3 py-2 text-sm',
        kind === 'complete' && 'border-green-500/50 bg-green-500/5',
        kind === 'blocked' && 'border-destructive/50 bg-destructive/5',
        kind === 'wait' && 'border-amber-500/50 bg-amber-500/5'
      )}
    >
      <Target
        className={cn(
          'mt-0.5 h-4 w-4 shrink-0',
          kind === 'complete' && 'text-green-600 dark:text-green-500',
          kind === 'blocked' && 'text-destructive',
          kind === 'wait' && 'text-amber-500'
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{label}</p>
        {item.summary && (
          <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground text-[calc(11rem/14)]">
            {item.summary}
          </p>
        )}
      </div>
    </div>
  );
}

/** todo 清单行：进度摘要 + ✓/●/○ 列表；清单即产物，恒展开 */
function PlanRow({ plan }: { plan: { title: string; text: string } }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full min-w-0 items-center gap-2 text-left text-[calc(11rem/14)]"
      >
        <ClipboardList className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium text-muted-foreground">{t('Plan')}</span>
        <span className="min-w-0 flex-1 truncate">{plan.title}</span>
        <ChevronRight
          className={cn(
            'h-3 w-3 shrink-0 text-muted-foreground transition-transform',
            expanded && 'rotate-90'
          )}
        />
      </button>
      <AnimatedCollapse open={expanded}>
        <div className="mt-2 border-border/60 border-t pt-2 text-sm">
          <Markdown text={plan.text} />
        </div>
      </AnimatedCollapse>
    </div>
  );
}

function TodoRow({ todos }: { todos: TodoItem[] }) {
  const { t } = useI18n();
  const done = todos.filter((todo) => todo.status === 'completed').length;
  return (
    <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
      <div className="mb-1 flex items-center gap-2 text-[calc(11rem/14)] text-muted-foreground">
        <ListTodo className="h-3.5 w-3.5 shrink-0" />
        <span className="font-medium">{t('Todos')}</span>
        <span>
          {done}/{todos.length}
        </span>
      </div>
      <TodoList todos={todos} />
    </div>
  );
}

/** 运行中的前台命令移交为后台任务，或结束阻塞等待（被等的继续跑）；worker 拒绝时稍后恢复可点 */
function MoveToBackgroundButton({ callId, waiting }: { callId: string; waiting: boolean }) {
  const { t } = useI18n();
  const sessionId = useToolSessionId();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setPending(false), 5000);
    return () => clearTimeout(timer);
  }, [pending]);
  if (!sessionId) return null;
  const label = waiting
    ? pending
      ? t('Stopping wait…')
      : t('Stop waiting')
    : pending
      ? t('Moving to background…')
      : t('Move to background');
  const Icon = waiting ? SkipForward : ArrowDownToLine;
  return (
    <button
      type="button"
      disabled={pending}
      title={label}
      className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[calc(11rem/14)] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60"
      onClick={() => {
        setPending(true);
        void window.electronAPI.agent.backgroundTool(sessionId, callId).then(
          (result) => {
            if (!result.ok) setPending(false);
          },
          () => setPending(false)
        );
      }}
    >
      <Icon className="h-3 w-3" />
      {label}
    </button>
  );
}

/** 主路径是 Main 推送；慢速轮询只做自愈兜底（推送链路任一环断了也能收敛） */
const WAIT_PROGRESS_POLL_MS = 5000;
const NO_RUNS: AgentRunProgress[] = [];

function useToolSessionId() {
  const parentId = useContext(ChatSessionContext);
  return useSessionsStore((state) => parentId ?? displayedConversation(state)?.id ?? '');
}

function runActivityLabel(run: AgentRunProgress, t: TFunction): string {
  if (run.status === 'queued') return t('Queued');
  const activity = run.activity;
  if (activity?.phase === 'tool') return [activity.tool, activity.detail].filter(Boolean).join(' ');
  return activity?.phase === 'writing' ? t('Writing reply…') : t('Thinking…');
}

/** 子代理等待行展开：在等的子代理各自在干什么、跑了多久、最近说了什么（Main 推送 + 兜底轮询） */
function SubagentWaitProgress({ agentIds }: { agentIds?: string[] }) {
  const { t } = useI18n();
  const sessionId = useToolSessionId();
  const runs = useSubagentRunsStore((state) => state.byConversation[sessionId] ?? NO_RUNS);
  const receivedAt = useSubagentRunsStore((state) => state.receivedAtByConversation[sessionId]);
  const { openableAgentIds, openAgent } = useSubagentProcess(
    sessionId,
    runs.map((run) => run.agentId)
  );
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    const replace = (next: AgentRunProgress[]) => {
      if (!alive) return;
      useSubagentRunsStore.getState().replace(sessionId, next);
      setLoaded(true);
    };
    const load = () => {
      const revision = useSubagentRunsStore.getState().revisionByConversation[sessionId] ?? 0;
      return window.electronAPI.agent.subagentProgress(sessionId).then(
        (next) => {
          if ((useSubagentRunsStore.getState().revisionByConversation[sessionId] ?? 0) === revision)
            replace(next);
        },
        () => {}
      );
    };
    const unsubscribe = window.electronAPI.agent.onSubagentProgress((push) => {
      if (push.sessionId === sessionId) replace(push.runs);
    });
    void load();
    const timer = setInterval(load, WAIT_PROGRESS_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
      unsubscribe();
    };
  }, [sessionId]);
  if (!loaded && !runs.length) return null;
  // wait/send 有目标时只列相关代理；阻塞 spawn 尚无身份，展示会话下在跑的 Run。
  const visible = agentIds?.length ? runs.filter((run) => agentIds.includes(run.agentId)) : runs;
  return (
    <div className="border-b border-border/60 px-3 py-2 text-[calc(11rem/14)]">
      {visible.length === 0 ? (
        <div className="text-muted-foreground">{t('No running subagents')}</div>
      ) : (
        visible.map((run) => (
          <div key={run.runId} className="py-0.5">
            <div className="flex items-center gap-2">
              <span className="max-w-[40%] shrink-0 truncate font-medium">
                {run.title ?? run.agentId.slice(0, 8)}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
                {runActivityLabel(run, t)}
              </span>
              <span className="shrink-0 font-mono text-[calc(11rem/14)] text-muted-foreground/70 tabular-nums">
                <SubagentElapsed since={receivedAt} elapsedMs={run.elapsedMs} />
              </span>
              {openableAgentIds.has(run.agentId) && (
                <button
                  type="button"
                  onClick={() => openAgent(run.agentId)}
                  className="shrink-0 rounded px-1.5 py-0.5 hover:bg-muted"
                >
                  {t('View process')}
                </button>
              )}
            </div>
            {run.text && (
              <div className="line-clamp-2 break-words pl-2 text-[calc(11rem/14)] text-muted-foreground/80">
                {run.text.replace(/\s+/g, ' ')}
              </div>
            )}
          </div>
        ))
      )}
      <div className="mt-1 text-[calc(11rem/14)] text-muted-foreground/80">
        {t(
          'Stopping the wait does not stop subagents; the assistant is notified when they finish.'
        )}
      </div>
    </div>
  );
}

function toolIcon(name: string): StepIconComponent {
  if (name === 'read') return FileText;
  if (name === 'ls') return FolderOpen;
  if (
    name === 'grep' ||
    name === 'find' ||
    name === 'glob' ||
    name === 'code_search' ||
    name === 'tool_search'
  ) {
    return Search;
  }
  if (name === 'bash' || name === 'powershell' || name === 'task_output') return Terminal;
  if (name === 'edit' || name === 'apply_patch') return Pencil;
  if (name === 'write') return FilePlus;
  if (isSandboxTool(name)) return ScriptOrchestrationIcon;
  if (name === 'subagent') return Bot;
  if (name === 'generate_image' || name === 'edit_image') return WandSparkles;
  if (name === 'ask_user') return MessageCircleQuestion;
  if (name === 'message_coworker' || name === 'message_main_agent') return Send;
  if (name.startsWith('device_')) return Smartphone;
  if (name.includes('web') || name.includes('fetch') || name.startsWith('browser_')) return Globe;
  return Wrench;
}

type ToolKind = 'read' | 'search' | 'edit' | 'write' | 'terminal' | null;

function toolKind(name: string): ToolKind {
  if (name === 'read') return 'read';
  if (
    name === 'ls' ||
    name === 'grep' ||
    name === 'find' ||
    name === 'glob' ||
    name === 'code_search'
  )
    return 'search';
  if (name === 'edit' || name === 'apply_patch') return 'edit';
  if (name === 'write') return 'write';
  if (name === 'bash' || name === 'powershell') return 'terminal';
  return null;
}

const KIND_LABEL: Record<NonNullable<ToolKind>, [done: string, running: string]> = {
  read: ['Read file', 'Reading'],
  search: ['Search', 'Searching'],
  edit: ['Edited', 'Editing'],
  write: ['Wrote', 'Writing'],
  terminal: ['Terminal', 'Executing'],
};

/** 工具行的类型词（对齐 ZCode：读取 / 搜索 / 编辑 / 终端，运行中换成「正在…」） */
function toolKindLabel(
  item: Extract<TimelineItem, { kind: 'tool' }>,
  busy: boolean,
  t: TFunction
): string {
  const kind = toolKind(item.name);
  if (kind) return t(KIND_LABEL[kind][busy ? 1 : 0]);
  const mcp = parseMcpToolName(item.name);
  return TOOL_LABEL_KEYS[item.name] ? toolLabel(item.name, t) : (mcp?.tool ?? item.name);
}

const firstLine = (text: string): string => stripAnsi(text.split('\n', 1)[0] ?? '');
