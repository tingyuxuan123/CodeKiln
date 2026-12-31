import { type MessageTimelineProps, MessageTimelineSurface } from './MessageTimelineSurface';
import { RetryTurnButton, TimelineRow } from './TimelineRow';

export { CHAT_COL, type MessageTimelineHandle } from './MessageTimelineSurface';

/** Desktop session actions are only available to a host that owns the conversation. */
export function MessageTimeline(props: MessageTimelineProps) {
  return <MessageTimelineSurface {...props} row={TimelineRow} retry={RetryTurnButton} />;
}
