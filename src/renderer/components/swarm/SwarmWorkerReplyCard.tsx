import { Markdown } from '@/components/chat/Markdown';
import { useI18n } from '@/i18n';
import type { SwarmWorkerReplyItem } from '@/stores/swarm';
import { PixelBee } from './PixelBee';
import { beeTextColor, swarmWorkerColor } from './pixelBeeData';
import { formatRelativeTime } from './swarmHelpers';

export interface SwarmWorkerReplyCardProps {
  readonly reply: SwarmWorkerReplyItem;
  readonly colorIndex: number;
}

export function SwarmWorkerReplyCard({ reply, colorIndex }: SwarmWorkerReplyCardProps) {
  const { t } = useI18n();
  const color = swarmWorkerColor(colorIndex);
  return (
    <div
      data-swarm-worker-reply={reply.worker}
      className="my-2 rounded-xl border border-border bg-card/80 p-3 text-card-foreground"
    >
      <div className="mb-1.5 flex items-center gap-2">
        <PixelBee kind="worker" color={color} staticIcon size={20} />
        <span
          className="font-mono font-semibold text-[12px]"
          style={{ color: beeTextColor(color) }}
        >
          @{reply.worker}
        </span>
        <span className="text-[11px] text-muted-foreground">{t('Direct reply')}</span>
        <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
          {formatRelativeTime(reply.at)}
        </span>
      </div>
      <div className="text-[calc(13rem/14)]">
        <Markdown text={reply.text} />
      </div>
    </div>
  );
}
