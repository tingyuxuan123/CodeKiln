import {
  Bot,
  ChevronRight,
  CircleCheck,
  FilePlus,
  FileText,
  FolderOpen,
  Globe,
  Layers,
  MessageCircleQuestion,
  Pencil,
  Search,
  Send,
  Smartphone,
  Terminal,
  WandSparkles,
  Wrench,
} from 'lucide-react';
import { memo, type ReactNode, useEffect, useState } from 'react';
import { type TFunction, useI18n } from '@/i18n';
import { parseMcpToolName } from '@/lib/mcpToolName';
import { TOOL_LABEL_KEYS, toolLabel } from '@/lib/toolLabels';
import { cn } from '@/lib/utils';
import { formatDuration } from '@/stores/sessions/stats';
import {
  isSandboxTool,
  summarizeToolOutcomes,
  type TimelineItem,
} from '@/stores/sessions/timeline';
import { useSettingsStore } from '@/stores/settings';
import { RunningIndicator } from './ConversationStatusIndicator';
import { ScriptOrchestrationIcon, type StepIconComponent } from './StepIcons';
import { ToolSummaryRow } from './ToolSummaryRow';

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
          <RunningIndicator />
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
export function ToolGroupRow({
  item,
  onToggle,
}: {
  item: Extract<TimelineItem, { kind: 'tool-group' }>;
  onToggle?: (key: string) => void;
}) {
  const { t } = useI18n();
  const compact = useSettingsStore((s) => s.compactReadOnlyTools);
  if (item.worklog) return <WorklogHead item={item} worklog={item.worklog} onToggle={onToggle} />;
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
  const running = item.exploring;
  const unifiedCompact = compact && !item.terminal;
  // 精简过程组统一使用 Layers 图标，与单条终端/搜索行形成清晰视觉区分
  const groupIcon = item.terminal ? Terminal : unifiedCompact ? Layers : Search;
  const kind = item.terminal
    ? t(running ? 'Executing' : 'Terminal')
    : unifiedCompact
      ? undefined
      : t('{{count}} tool calls', { count: item.count });
  const detail = item.terminal ? [t('{{count}} command(s)', { count: item.count })] : parts;
  const summaryNode = unifiedCompact ? (
    <StepTallyInline stats={item.stats} t={t} />
  ) : detail.length > 0 ? (
    <span className="min-w-0 truncate">{detail.join(' · ')}</span>
  ) : undefined;
  return (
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
      onToggle={() => onToggle?.(item.key)}
    />
  );
}

export function toolIcon(name: string): StepIconComponent {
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
export function toolKindLabel(
  item: Extract<TimelineItem, { kind: 'tool' }>,
  busy: boolean,
  t: TFunction
): string {
  const kind = toolKind(item.name);
  if (kind) return t(KIND_LABEL[kind][busy ? 1 : 0]);
  const mcp = parseMcpToolName(item.name);
  return TOOL_LABEL_KEYS[item.name] ? toolLabel(item.name, t) : (mcp?.tool ?? item.name);
}
