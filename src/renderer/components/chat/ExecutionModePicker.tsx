import type { SwarmPhase } from '@shared/swarm';
import { Check, ChevronDown, ChevronRight, ClipboardList, Zap } from 'lucide-react';
import { useState } from 'react';
import { PixelBee } from '@/components/swarm/PixelBee';
import { SWARM_COORDINATOR_COLOR } from '@/components/swarm/pixelBeeData';
import { Popover, PopoverPopup, PopoverTrigger } from '@/components/ui/popover';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

export type ExecutionMode = 'standard' | 'plan' | 'swarm';

export function resolveExecutionMode(input: {
  readonly planActive: boolean;
  readonly swarmArmed: boolean;
  readonly swarmPhase: SwarmPhase['kind'] | null;
}): ExecutionMode {
  if (
    input.swarmPhase === 'running' ||
    input.swarmPhase === 'paused' ||
    input.swarmPhase === 'ending'
  ) {
    return 'swarm';
  }
  if (input.planActive) return 'plan';
  if (input.swarmArmed) return 'swarm';
  return 'standard';
}

export const LEADING_SWARM_SKILL = /^\/skill:swarm(?:\s|$)/i;
const LEADING_NON_SKILL_COMMAND = /^\/(?!skill:)/i;

/**
 * 蜂群模式已预备且当前尚无运行中蜂群时，在发送文本前自动注入 `/skill:swarm `。
 * 保留非技能斜杠命令（如 `/compact`、`/plan`）不改写，也不重复注入。
 */
export function applyExecutionModePrefix(
  text: string,
  mode: ExecutionMode,
  hasLiveSwarm: boolean
): string {
  if (mode !== 'swarm' || hasLiveSwarm) return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (LEADING_SWARM_SKILL.test(trimmed)) return text;
  if (LEADING_NON_SKILL_COMMAND.test(trimmed)) return text;
  return `/skill:swarm ${text.trimStart()}`;
}

export interface ExecutionModePickerProps {
  readonly mode: ExecutionMode;
  readonly planAvailable: boolean;
  readonly swarmAvailable: boolean;
  readonly swarmLive: boolean;
  readonly swarmRunning: boolean;
  readonly activeWorkers: number;
  readonly onSelect: (mode: ExecutionMode) => void;
  readonly onOpenHive?: () => void;
  /** composer 工具行放不下时只留图标 */
  readonly compact?: boolean;
}

const MODE_LABELS: Record<ExecutionMode, { labelKey: string; descKey: string }> = {
  standard: {
    labelKey: 'Standard',
    descKey: 'Direct execution in the main conversation',
  },
  plan: {
    labelKey: 'Plan',
    descKey: 'Research read-only, then submit a plan for approval',
  },
  swarm: {
    labelKey: 'Swarm',
    descKey: 'Split parallel work across isolated worker copies',
  },
};

export function ExecutionModePicker({
  mode,
  planAvailable,
  swarmAvailable,
  swarmLive,
  swarmRunning,
  activeWorkers,
  onSelect,
  onOpenHive,
  compact = false,
}: ExecutionModePickerProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  const options: ExecutionMode[] = ['standard'];
  if (planAvailable || mode === 'plan') options.push('plan');
  if (swarmAvailable || mode === 'swarm') options.push('swarm');

  const meta = MODE_LABELS[mode];
  const highlighted = mode !== 'standard';

  const renderTriggerIcon = () => {
    if (mode === 'plan') return <ClipboardList className="size-[calc(14rem/14)] shrink-0" />;
    if (mode === 'swarm') {
      return (
        <PixelBee
          kind="queen"
          color={SWARM_COORDINATOR_COLOR}
          state={swarmRunning ? 'working' : 'idle'}
          staticIcon={!swarmRunning}
          size={15}
        />
      );
    }
    return <Zap className="size-[calc(14rem/14)] shrink-0" />;
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-slot="execution-mode-trigger"
        data-execution-mode={mode}
        className={cn(
          'flex h-[calc(28rem/14)] min-w-0 max-w-full shrink-0 items-center gap-[4px] rounded-[6px] text-[calc(12rem/14)] transition-colors',
          compact ? 'px-[7px]' : 'px-[8px]',
          highlighted
            ? 'bg-selection text-selection-foreground hover:bg-selection'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground'
        )}
        aria-label={t(meta.labelKey)}
        title={`${t(meta.labelKey)}\n${t(meta.descKey)}`}
      >
        {renderTriggerIcon()}
        {!compact && <span className="min-w-0 truncate">{t(meta.labelKey)}</span>}
        {!compact && mode === 'swarm' && swarmLive && activeWorkers > 0 && (
          <span className="shrink-0 text-[11px] opacity-80 tabular-nums">· {activeWorkers}</span>
        )}
        {!compact && <ChevronDown className="h-3 w-3 shrink-0" />}
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-80 [&_[data-slot=popover-viewport]]:p-1">
        {swarmLive && onOpenHive && (
          <button
            type="button"
            onClick={() => {
              onOpenHive();
              setOpen(false);
            }}
            className="mb-1 flex w-full items-center gap-2 rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 text-left text-[calc(12rem/14)] font-medium text-foreground transition-colors hover:bg-muted"
          >
            <PixelBee
              kind="queen"
              color={SWARM_COORDINATOR_COLOR}
              state={swarmRunning ? 'working' : 'paused'}
              size={16}
            />
            <span className="min-w-0 flex-1 truncate">{t('Open Hive')}</span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>
        )}
        {options.map((option) => {
          const optionMeta = MODE_LABELS[option];
          const selected = option === mode;
          const lockedByLiveSwarm = swarmLive && option !== 'swarm';
          return (
            <button
              key={option}
              type="button"
              disabled={lockedByLiveSwarm}
              onClick={() => {
                if (lockedByLiveSwarm) return;
                if (!swarmLive) onSelect(option);
                setOpen(false);
              }}
              className={cn(
                'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                selected ? 'bg-selection text-selection-foreground' : 'hover:bg-muted/60',
                lockedByLiveSwarm && 'cursor-not-allowed opacity-50 hover:bg-transparent'
              )}
            >
              {option === 'swarm' ? (
                <PixelBee
                  kind="queen"
                  color={SWARM_COORDINATOR_COLOR}
                  staticIcon
                  size={15}
                  className="mt-0.5"
                />
              ) : option === 'plan' ? (
                <ClipboardList className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block">{t(optionMeta.labelKey)}</span>
                <span className="block text-[calc(11rem/14)] text-muted-foreground">
                  {lockedByLiveSwarm
                    ? t('End the active swarm before switching modes')
                    : t(optionMeta.descKey)}
                </span>
              </span>
              {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            </button>
          );
        })}
      </PopoverPopup>
    </Popover>
  );
}
