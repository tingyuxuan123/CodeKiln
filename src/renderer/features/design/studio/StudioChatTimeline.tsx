import type { DesignWindowChat } from '@shared/types/design';
import { memo, type Ref, useMemo } from 'react';
import {
  CollapsibleUserText,
  ReplyBody,
  type TimelineRowProps,
  USER_BUBBLE,
  UserBody,
  UserMessageRow,
} from '@/components/chat/ChatMessageParts';
import {
  type MessageTimelineHandle,
  MessageTimelineSurface,
} from '@/components/chat/MessageTimelineSurface';
import { ProjectedMarkdown } from '@/components/chat/ProjectedMarkdown';
import { ToolGroupRow, toolIcon, toolKindLabel } from '@/components/chat/ToolGroupRow';
import { ToolSummaryRow } from '@/components/chat/ToolSummaryRow';
import { useI18n } from '@/i18n';
import { useTranslation } from '../host/translation';
import { studioTimeline } from './chat-timeline';

/** Keep privileged links, tool payloads, rewind and fork in the window that owns the session. */
function ProjectedRow({ item, onToggleGroup, onToggleTurn }: TimelineRowProps) {
  const { t } = useI18n();
  switch (item.kind) {
    case 'user':
      return (
        <UserMessageRow item={item} onToggleTurn={onToggleTurn}>
          <div data-user-bubble="" className={USER_BUBBLE}>
            <CollapsibleUserText text={item.text}>
              <UserBody>{item.text}</UserBody>
            </CollapsibleUserText>
          </div>
        </UserMessageRow>
      );
    case 'text':
      return (
        <ReplyBody
          item={item}
          renderBody={(text) => <ProjectedMarkdown text={text} streaming={item.streaming} />}
        />
      );
    case 'tool-group':
      return <ToolGroupRow item={item} onToggle={onToggleGroup} />;
    case 'tool': {
      const busy = item.state === 'running';
      return (
        <ToolSummaryRow
          icon={item.nested ? undefined : toolIcon(item.name)}
          kind={toolKindLabel(item, busy, t)}
          title={item.name}
          canToggle={false}
          running={busy}
          failed={item.state === 'error'}
        />
      );
    }
    default:
      return null;
  }
}

export const StudioChatTimeline = memo(function StudioChatTimeline({
  chat,
  streaming,
  ref,
}: {
  chat: DesignWindowChat | null;
  streaming: boolean;
  ref: Ref<MessageTimelineHandle>;
}) {
  const { t } = useTranslation();
  const messages = chat?.messages;
  const items = useMemo(() => studioTimeline(messages ?? [], streaming), [messages, streaming]);
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      role="log"
      aria-label={t('studio.chat')}
      aria-live="off"
    >
      <MessageTimelineSurface
        ref={ref}
        row={ProjectedRow}
        items={items}
        running={streaming}
        busy={streaming && !chat?.needsAttention}
        runStartedAt={chat?.runStartedAt}
        emptyTitle={t('studio.chat')}
        emptyDescription={t('studio.emptyChat')}
        virtualize={false}
      />
    </div>
  );
});
