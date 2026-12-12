import { toUsageTotals } from '@shared/sessionStats';
import { Database, Folder, Gauge, type LucideIcon, SquareTerminal } from 'lucide-react';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Popover, PopoverPopup, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSessionsStore } from '@/stores/sessions';
import { computeStats } from '@/stores/sessions/stats';
import { resolveSessionWorkspace } from '@/stores/sessions/workspaceCwd';
import { useSettingsStore } from '@/stores/settings';
import { ContextInspector } from './ContextInspector';
import { ContextMeter } from './ContextMeter';
import { hostLabel, trayPlace } from './statusTray';
import { buildUsageSegmentValues, resolveContextUsage, toSessionUsageStats } from './usageSegments';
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

/** 左侧定位工作区，右侧固定显示会话用量。空会话也保留行高，避免输入框跳动。 */
export function StatsLine({ conversationId }: { conversationId: string }) {
  const { t } = useI18n();
  const conversation = useSessionsStore((state) => state.conversations[conversationId]);
  const project = useSettingsStore((state) =>
    state.projects.find((p) => p.id === conversation?.projectId)
  );
  const workspace = useSessionsStore(
    useShallow((state) => resolveSessionWorkspace(project, conversationId, state.conversations))
  );
  const messages = conversation?.messages;
  const totals = useMemo(
    () => (messages ? toUsageTotals(computeStats(messages)) : undefined),
    [messages]
  );
  if (!conversation) return null;

  const { tokens, cache, context } = buildUsageSegmentValues(
    t,
    toSessionUsageStats(
      totals,
      resolveContextUsage(conversation.occupancy, conversation.contextWindow)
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
                <TooltipPopup side="top" className="max-w-72">
                  {tokenLabel}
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
                <TooltipPopup side="top">{cache.full}</TooltipPopup>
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
                <PopoverPopup side="top" className="w-72 [&_[data-slot=popover-viewport]]:p-0">
                  <ContextInspector
                    occupancy={conversation.occupancy}
                    conversationId={conversation.id}
                    estimatedWindow={conversation.contextWindowEstimated === true}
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
