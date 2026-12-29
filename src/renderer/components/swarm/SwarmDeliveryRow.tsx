import type { ParsedSwarmBoardPost, ParsedSwarmDelivery, SwarmDeliveryIntent } from '@shared/swarm';
import { ArrowUpRight, ChevronDown, Info } from 'lucide-react';
import { useState } from 'react';
import { Markdown } from '@/components/chat/Markdown';
import { useI18n } from '@/i18n';
import { addSidePanelSubagent, openSidePanelSwarm } from '@/lib/sidePanelDock';
import { cn } from '@/lib/utils';
import { useSwarmStore } from '@/stores/swarm';
import { PixelBee } from './PixelBee';
import {
  beeTextColor,
  SWARM_COORDINATOR_COLOR,
  SWARM_PALETTE,
  swarmWorkerColor,
} from './pixelBeeData';

export interface SwarmDeliveryRowProps {
  readonly conversationId?: string | null;
  readonly delivery: ParsedSwarmDelivery;
  readonly searchQuery?: string;
  readonly activeNth?: number;
}

function rootConversationIdOf(conversationId?: string | null): string | null {
  if (!conversationId) return null;
  const idx = conversationId.indexOf('::cw-');
  return idx >= 0 ? conversationId.slice(0, idx) : conversationId;
}

function fallbackColorIndex(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % SWARM_PALETTE.length;
}

function firstLinePreview(body: string): string {
  const line = body.split('\n').find((entry) => entry.trim().length > 0);
  return line ? line.trim().replace(/^[#>*`-\s]+/, '') : '';
}

function intentLabelKey(intent: SwarmDeliveryIntent): string {
  switch (intent) {
    case 'question':
      return 'asked';
    case 'reply':
      return 'replied';
    case 'failed':
      return 'failed';
    case 'inform':
      return 'posted';
    case 'notice':
      return 'notice';
  }
}

function matchesSearch(delivery: ParsedSwarmDelivery, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return false;
  return (
    delivery.posts.some((post) => post.body.toLocaleLowerCase().includes(q)) ||
    delivery.userMessages.some((msg) => msg.toLocaleLowerCase().includes(q))
  );
}

export function SwarmDeliveryRow({
  conversationId,
  delivery,
  searchQuery = '',
  activeNth = -1,
}: SwarmDeliveryRowProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const rootId = rootConversationIdOf(conversationId);
  const view = useSwarmStore((s) => (rootId ? (s.viewByConversation[rootId] ?? null) : null));
  const earlier = useSwarmStore((s) => (rootId ? s.earlierByConversation[rootId] : undefined));

  const viewFor = (swarmId?: string) => {
    if (!swarmId) return;
    if (view?.swarmId === swarmId) return view;
    const cached = earlier?.[swarmId]?.view;
    return cached?.swarmId === swarmId ? cached : undefined;
  };

  const colorOf = ({ from, swarmId }: ParsedSwarmBoardPost): string => {
    if (from === 'coordinator') return SWARM_COORDINATOR_COLOR;
    const worker = viewFor(swarmId)?.workers.find((member) => member.name === from);
    if (worker) return swarmWorkerColor(worker.colorIndex);
    return swarmWorkerColor(fallbackColorIndex(from));
  };

  const openMemberOrHive = async ({ from, swarmId }: ParsedSwarmBoardPost) => {
    if (!rootId) return;
    if (swarmId && from !== 'coordinator' && from !== 'system' && from !== 'user') {
      let target = viewFor(swarmId);
      if (!target) {
        // 只在点击时读历史，不通过 selectEarlierSwarm 改变已打开的蜂巢选择。
        const result = await window.electronAPI?.swarm
          ?.readEarlier(rootId, swarmId)
          .catch(() => null);
        if (result?.ok && result.view?.swarmId === swarmId) target = result.view;
      }
      const worker = target?.workers.find((member) => member.name === from);
      if (worker?.childConversationId) {
        addSidePanelSubagent({
          parentConversationId: rootId,
          childConversationId: worker.childConversationId,
          title: `@${worker.name}`,
        });
        return;
      }
    }
    openSidePanelSwarm(rootId);
  };

  if (delivery.kind === 'worker-delivery') {
    return (
      <div
        data-swarm-delivery="worker-delivery"
        className="w-full min-w-0 space-y-2 text-foreground"
      >
        {delivery.posts.map((post) => (
          <div
            key={`post-${post.seq}`}
            className="min-w-0 overflow-hidden rounded-lg border border-border/50 bg-muted/30"
          >
            <div className="flex min-w-0 items-center gap-1.5 border-b border-border/40 px-3 py-1.5 text-[calc(11.5rem/14)]">
              <AuthorIcon from={post.from} color={colorOf(post)} />
              <span
                className="font-mono font-semibold"
                style={
                  post.from === 'system' || post.from === 'user'
                    ? undefined
                    : { color: beeTextColor(colorOf(post)) }
                }
              >
                {post.from === 'coordinator'
                  ? t('Coordinator')
                  : post.from === 'system'
                    ? t('System')
                    : post.from === 'user'
                      ? t('You')
                      : `@${post.from}`}
              </span>
              <span className="text-muted-foreground">· {t(intentLabelKey(post.intent))}</span>
              <span className="font-mono text-[11px] text-muted-foreground/80">#{post.seq}</span>
            </div>
            <div className="px-3 py-2 text-[calc(13rem/14)]">
              <Markdown text={post.body} searchQuery={searchQuery} activeNth={activeNth} />
            </div>
          </div>
        ))}
        {delivery.userMessages.map((msg) => (
          <div
            key={`user-${msg.slice(0, 48)}`}
            className="min-w-0 overflow-hidden rounded-lg border border-primary/20 bg-primary/[0.06] px-3 py-2 text-[calc(13rem/14)]"
          >
            <div className="mb-1 font-medium text-[calc(11rem/14)] text-primary">
              {t('Direct message')}
            </div>
            <Markdown text={msg} searchQuery={searchQuery} activeNth={activeNth} />
          </div>
        ))}
      </div>
    );
  }

  // Coordinator wake: compact collapsible single-line strip (Style A)
  const posts = delivery.posts;
  const hasExpandableBody = posts.some((p) => p.body.trim().length > 0);
  const isOpen = expanded || (hasExpandableBody && matchesSearch(delivery, searchQuery));
  const singlePost = posts.length === 1 ? posts[0] : undefined;
  const hasFailed = posts.some((p) => p.intent === 'failed');

  return (
    <div
      data-swarm-delivery="coordinator-wake"
      className={cn(
        'w-full min-w-0 overflow-hidden rounded-lg border border-border/50 bg-muted/30 transition-colors',
        hasFailed && 'border-destructive/30 bg-destructive/[0.04]'
      )}
    >
      <div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-[calc(12rem/14)]">
        {singlePost ? (
          <SinglePostSummary
            post={singlePost}
            color={colorOf(singlePost)}
            onAuthorClick={rootId ? () => void openMemberOrHive(singlePost) : undefined}
          />
        ) : posts.length > 1 ? (
          <MultiPostSummary posts={posts} colorOf={colorOf} />
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
            <PixelBee kind="queen" color={SWARM_COORDINATOR_COLOR} staticIcon size={15} />
            <span className="truncate">{t('Swarm status updated')}</span>
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {rootId && (
            <button
              type="button"
              data-swarm-delivery-hive=""
              onClick={() => openSidePanelSwarm(rootId)}
              className="inline-flex items-center gap-0.5 rounded-[5px] px-1.5 py-0.5 text-[calc(11rem/14)] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <span>{t('Open Hive')}</span>
              <ArrowUpRight className="size-3" aria-hidden="true" />
            </button>
          )}
          {hasExpandableBody && (
            <button
              type="button"
              data-swarm-delivery-toggle=""
              aria-expanded={isOpen}
              aria-label={isOpen ? t('Collapse') : t('Expand')}
              title={isOpen ? t('Collapse') : t('Expand')}
              onClick={() => setExpanded((prev) => !prev)}
              className="flex size-5 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ChevronDown
                className={cn('size-3.5 transition-transform', !isOpen && '-rotate-90')}
              />
            </button>
          )}
        </div>
      </div>

      {isOpen && hasExpandableBody && (
        <div className="space-y-2.5 border-t border-border/40 px-3 py-2.5">
          {posts.map((post) => {
            const color = colorOf(post);
            return (
              <div key={`${post.swarmId ?? ''}:${post.seq}`} className="min-w-0 space-y-1">
                {posts.length > 1 && (
                  <div className="flex items-center gap-1.5 text-[calc(11.5rem/14)]">
                    <AuthorIcon from={post.from} color={color} />
                    <button
                      type="button"
                      onClick={() => void openMemberOrHive(post)}
                      className="font-mono font-semibold hover:underline"
                      style={
                        post.from === 'system' || post.from === 'user'
                          ? undefined
                          : { color: beeTextColor(color) }
                      }
                    >
                      {post.from === 'coordinator'
                        ? t('Coordinator')
                        : post.from === 'system'
                          ? t('System')
                          : post.from === 'user'
                            ? t('You')
                            : `@${post.from}`}
                    </button>
                    <span
                      className={cn(
                        'text-muted-foreground',
                        post.intent === 'failed' && 'text-destructive'
                      )}
                    >
                      · {t(intentLabelKey(post.intent))} #{post.seq}
                    </span>
                  </div>
                )}
                <div className="min-w-0 text-[calc(13rem/14)] text-foreground">
                  <Markdown text={post.body} searchQuery={searchQuery} activeNth={activeNth} />
                </div>
                {post.truncatedChars !== null && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[calc(11rem/14)] text-muted-foreground">
                    <span>{t('Truncated at {{count}} chars', { count: post.truncatedChars })}</span>
                    {rootId && (
                      <button
                        type="button"
                        onClick={() => openSidePanelSwarm(rootId)}
                        className="font-medium text-foreground hover:underline"
                      >
                        {t('View full text in Board')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AuthorIcon({ from, color }: { readonly from: string; readonly color: string }) {
  if (from === 'system' || from === 'user') {
    return <Info className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
  return (
    <PixelBee
      kind={from === 'coordinator' ? 'queen' : 'worker'}
      color={color}
      staticIcon
      size={15}
    />
  );
}

function SinglePostSummary({
  post,
  color,
  onAuthorClick,
}: {
  readonly post: ParsedSwarmBoardPost;
  readonly color: string;
  readonly onAuthorClick?: () => void;
}) {
  const { t } = useI18n();
  const preview = firstLinePreview(post.body);
  const authorLabel =
    post.from === 'coordinator'
      ? t('Coordinator')
      : post.from === 'system'
        ? t('System')
        : post.from === 'user'
          ? t('You')
          : `@${post.from}`;
  const isSystem = post.from === 'system';

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <AuthorIcon from={post.from} color={color} />
      {!isSystem &&
        (onAuthorClick ? (
          <button
            type="button"
            onClick={onAuthorClick}
            className="shrink-0 font-mono font-medium hover:underline"
            style={{ color: beeTextColor(color) }}
          >
            {authorLabel}
          </button>
        ) : (
          <span className="shrink-0 font-mono font-medium" style={{ color: beeTextColor(color) }}>
            {authorLabel}
          </span>
        ))}
      {!isSystem && (
        <span
          className={cn(
            'shrink-0 text-muted-foreground',
            post.intent === 'failed' && 'text-destructive'
          )}
        >
          {t(intentLabelKey(post.intent))} #{post.seq}
        </span>
      )}
      {post.intent === 'question' && (
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-px font-medium text-[10px] text-foreground">
          {t('Question')}
        </span>
      )}
      {preview && (
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {isSystem ? preview : `· ${preview}`}
        </span>
      )}
    </div>
  );
}

function MultiPostSummary({
  posts,
  colorOf,
}: {
  readonly posts: readonly ParsedSwarmBoardPost[];
  readonly colorOf: (post: ParsedSwarmBoardPost) => string;
}) {
  const { t } = useI18n();
  const uniqueAuthors = new Map(posts.map((post) => [`${post.swarmId ?? ''}:${post.from}`, post]));
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <PixelBee kind="queen" color={SWARM_COORDINATOR_COLOR} staticIcon size={15} />
      <span className="shrink-0 font-medium text-foreground">
        {t('Received {{count}} swarm updates', { count: posts.length })}
      </span>
      <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
        (
        {[...uniqueAuthors].map(([key, post], idx) => (
          <span key={key}>
            {idx > 0 ? ', ' : ''}
            <span
              style={
                post.from === 'system' || post.from === 'user'
                  ? undefined
                  : { color: beeTextColor(colorOf(post)) }
              }
            >
              {post.from === 'coordinator'
                ? t('Coordinator')
                : post.from === 'system'
                  ? t('System')
                  : post.from === 'user'
                    ? t('You')
                    : `@${post.from}`}
            </span>
          </span>
        ))}
        )
      </span>
    </div>
  );
}
