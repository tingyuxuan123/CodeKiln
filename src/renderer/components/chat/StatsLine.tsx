import { toUsageTotals } from '@shared/sessionStats';
import { Database, Folder, Gauge, type LucideIcon, SquareTerminal } from 'lucide-react';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Popover, PopoverPopup, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { type Conversation, useSessionsStore } from '@/stores/sessions';
import { computeStats, formatTokens } from '@/stores/sessions/stats';
import { resolveSessionWorkspace } from '@/stores/sessions/workspaceCwd';
import { useSettingsStore } from '@/stores/settings';
import { ContextInspector } from './ContextInspector';
import { ContextMeter } from './ContextMeter';
import { hostLabel, trayPlace } from './statusTray';
import {
  buildUsageSegmentValues,
  resolveContextSegmentUsage,
  toSessionUsageStats,
} from './usageSegments';
import { WorkspaceDirectoryMenu } from './WorkspaceDirectoryMenu';

const itemClass =
  'flex h-[calc(24rem/14)] shrink-0 items-center gap-[calc(6rem/14)] whitespace-nowrap rounded-full px-[calc(8rem/14)] text-[calc(12rem/14)] text-muted-foreground tabular-nums @max-[22rem]/tray:px-1';
const iconClass = 'size-[calc(13rem/14)] shrink-0 opacity-75';

function Place({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <span title={text} className={itemClass}>
      <Icon className={iconClass} />
      <span className="max-w-[calc(160rem/14)] truncate">{text}</span>
    </span>
  );
}

// 桌面按已加载历史统计，usageTotals 是完整记录，且不含输入拆分。
function displayUsage(messages: Conversation['messages']) {
  const stats = computeStats(messages);
  let cacheRead = 0;
  let cacheWrite = 0;
  for (const msg of messages) {
    if (msg.role !== 'assistant' || !msg.usage) continue;
    cacheRead += msg.usage.cacheRead;
    cacheWrite += msg.usage.cacheWrite;
  }
  return { stats, cacheRead, cacheWrite, uncached: stats.inputTokens - cacheRead - cacheWrite };
}

function createUsageSelector() {
  let previous: Conversation['messages'] | undefined;
  let usage: ReturnType<typeof displayUsage> | undefined;
  return (messages: Conversation['messages']) => {
    if (previous === messages && usage) return usage;
    previous = messages;
    const next = displayUsage(messages);
    // 步数和总耗时不在托盘或 ContextInspector 中展示。
    if (
      !usage ||
      usage.cacheRead !== next.cacheRead ||
      usage.cacheWrite !== next.cacheWrite ||
      usage.stats.inputTokens !== next.stats.inputTokens ||
      usage.stats.outputTokens !== next.stats.outputTokens ||
      usage.stats.ttftAvgMs !== next.stats.ttftAvgMs ||
      usage.stats.tokensPerSecond !== next.stats.tokensPerSecond
    ) {
      usage = next;
    }
    return usage;
  };
}

/** 左侧定位工作区，右侧固定显示会话用量。空会话也保留行高，避免输入框跳动。 */
export function StatsLine({ conversationId }: { conversationId: string }) {
  const { t } = useI18n();
  const selectUsage = useMemo(createUsageSelector, []);
  const conversation = useSessionsStore(
    useShallow((state) => {
      const current = state.conversations[conversationId];
      if (!current) return undefined;
      const { projectId, occupancy, contextWindow, contextWindowEstimated } = current;
      return {
        projectId,
        occupancy,
        contextWindow,
        contextWindowEstimated,
        usage: selectUsage(current.messages),
      };
    })
  );
  const project = useSettingsStore((state) =>
    state.projects.find((p) => p.id === conversation?.projectId)
  );
  const workspace = useSessionsStore(
    useShallow((state) => resolveSessionWorkspace(project, conversationId, state.conversations))
  );
  if (!conversation) return null;
  const tokenBreakdown = conversation.usage;
  const sessionStats = tokenBreakdown.stats;
  const totals = toUsageTotals(sessionStats);

  const { tokens, cache, context } = buildUsageSegmentValues(
    t,
    toSessionUsageStats(
      totals,
      resolveContextSegmentUsage(conversation.occupancy, conversation.contextWindow)
    )
  );
  const tokenLabel = tokens && `${t('Session total')} · ${tokens.full}`;
  const contextLabel = context && `${t('Context window')} · ${context.full}`;
  const host = hostLabel(project);
  const place = trayPlace(project);
  const placeLabel = place.project ?? (place.temporary ? t('Temporary chats') : null);

  return (
    <div
      data-slot="stats-line"
      className="@container/tray mt-[4px] flex h-[calc(26rem/14)] min-w-0 items-center gap-[calc(2rem/14)] px-[calc(4rem/14)]"
    >
      {(host || placeLabel) && (
        <div
          data-slot="stats-line-place"
          className="flex min-w-0 items-center gap-[calc(2rem/14)] overflow-x-auto [scrollbar-width:none]"
        >
          {host && <Place icon={SquareTerminal} text={host} />}
          {placeLabel &&
            (project && workspace ? (
              <WorkspaceDirectoryMenu
                project={project}
                conversationId={workspace.rootConversationId}
                path={workspace.cwd ?? ''}
                label={placeLabel}
                openDisabled={workspace.worktreeMissing || !workspace.cwd}
              />
            ) : (
              <Place icon={Folder} text={placeLabel} />
            ))}
        </div>
      )}
      {(tokens || cache || context) && (
        <div
          data-slot="stats-line-tray"
          className="ml-auto flex max-w-[calc(100%-2rem)] shrink-0 items-center gap-[calc(2rem/14)]"
        >
          {tokens && (
            <span data-status-line-segment="tokens" className="min-w-0">
              <Tooltip>
                <TooltipTrigger
                  render={<span />}
                  aria-label={tokenLabel}
                  className={cn(itemClass, 'gap-[calc(12rem/14)] @max-[25rem]/tray:gap-2')}
                >
                  <span className="truncate">
                    <span className="opacity-70">↑</span> {tokens.input}
                  </span>
                  <span className="truncate">
                    <span className="opacity-70">↓</span> {tokens.output}
                  </span>
                </TooltipTrigger>
                <TooltipPopup side="top" className="max-w-72 space-y-1 tabular-nums">
                  <div className="font-medium">{t('Session total')}</div>
                  <div className="text-muted-foreground">{tokens.full}</div>
                  {(tokenBreakdown.cacheRead > 0 || tokenBreakdown.cacheWrite > 0) && (
                    <div className="text-muted-foreground">
                      {t('Uncached input')} {formatTokens(tokenBreakdown.uncached)} ·{' '}
                      {t('Cache read')} {formatTokens(tokenBreakdown.cacheRead)}
                    </div>
                  )}
                  {sessionStats.tokensPerSecond !== null && (
                    <div className="text-muted-foreground">
                      {t('Speed')} {sessionStats.tokensPerSecond} tok/s
                    </div>
                  )}
                </TooltipPopup>
              </Tooltip>
            </span>
          )}
          {cache && (
            <span data-status-line-segment="cache" className="flex shrink-0 items-center">
              <Tooltip>
                <TooltipTrigger render={<span />} aria-label={cache.full} className={itemClass}>
                  <Database className={iconClass} />
                  {cache.compact}
                </TooltipTrigger>
                <TooltipPopup side="top" className="space-y-0.5 tabular-nums">
                  <div className="font-medium">{cache.full}</div>
                  <div className="text-muted-foreground">
                    {t('Cache read')} {formatTokens(tokenBreakdown.cacheRead)}
                    {tokenBreakdown.cacheWrite > 0
                      ? ` · ${t('Cache write')} ${formatTokens(tokenBreakdown.cacheWrite)}`
                      : ''}
                  </div>
                </TooltipPopup>
              </Tooltip>
            </span>
          )}
          {context && (
            <span data-status-line-segment="context" className="flex shrink-0 items-center">
              <Popover>
                <PopoverTrigger
                  aria-label={contextLabel}
                  title={contextLabel}
                  className={cn(
                    itemClass,
                    'outline-none transition-colors duration-(--duration-quick) ease-(--ease-out) hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
                    context.critical ? 'text-destructive' : 'hover:text-foreground'
                  )}
                >
                  {context.percent !== undefined ? (
                    <ContextMeter
                      percent={context.percent}
                      critical={Boolean(context.critical)}
                      variant="ring"
                    />
                  ) : (
                    <Gauge className={iconClass} />
                  )}
                  {context.compact}
                </PopoverTrigger>
                <PopoverPopup side="top" className="w-80 [&_[data-slot=popover-viewport]]:p-0">
                  <ContextInspector
                    occupancy={conversation.occupancy}
                    conversationId={conversationId}
                    estimatedWindow={conversation.contextWindowEstimated === true}
                    stats={sessionStats}
                  />
                </PopoverPopup>
              </Popover>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
