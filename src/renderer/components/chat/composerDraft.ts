import { parseMemberName } from '@shared/swarm/names';
import type { AttachedImage } from '@shared/types/agent';
import { type AgentTypeMentionCandidate, parseMentionCandidate } from '@shared/types/mentions';
import type { MentionSegment, SwarmRecipient } from './mentionComposer';
import { slashChain } from './slashChain';

export const DESIGN_STYLE_SKILL = '/skill:vetta-ui-design';

export interface ComposerDraft {
  segments: MentionSegment[];
  images: AttachedImage[];
  /** Existing v1 string wire: one command or ordered space-separated /skill: commands, never bodies. */
  slash: string | null;
  recipient?: AgentTypeMentionCandidate;
  swarmRecipient?: SwarmRecipient;
  designStyleId?: string;
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const key = (focusKey: string) => `enso-composer-draft:${focusKey}`;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function styleId(slash: string | null, value: unknown): string | undefined {
  return typeof value === 'string' &&
    /^[a-z0-9][a-z0-9-]{0,63}$/.test(value) &&
    slashChain(slash).includes(DESIGN_STYLE_SKILL)
    ? value
    : undefined;
}

/** Rebuild only known fields; localStorage is untrusted and never contains image bodies. */
function segment(value: unknown): MentionSegment | null {
  if (!record(value)) return null;
  if (value.type === 'text' && typeof value.text === 'string')
    return { type: 'text', text: value.text };
  if (value.type === 'file' && nonempty(value.path))
    return {
      type: 'file',
      path: value.path,
      ...(nonempty(value.label) ? { label: value.label } : {}),
    };
  if (value.type === 'chat' && nonempty(value.label) && nonempty(value.sessionFile))
    return { type: 'chat', label: value.label, sessionFile: value.sessionFile };
  if (
    value.type === 'ui-element' &&
    nonempty(value.id) &&
    nonempty(value.label) &&
    nonempty(value.path) &&
    typeof value.text === 'string'
  )
    return {
      type: 'ui-element',
      id: value.id,
      label: value.label,
      path: value.path,
      text: value.text,
      imageId: '',
    };
  return null;
}

function persistentDraft(value: unknown): ComposerDraft | undefined {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.segments)) return;
  const segments = value.segments
    .map(segment)
    .filter((item): item is MentionSegment => item !== null);
  const recipient = parseMentionCandidate(value.recipient);
  const picked = value.swarmRecipient;
  const swarmRecipient =
    record(picked) &&
    nonempty(picked.swarmId) &&
    nonempty(picked.name) &&
    parseMemberName(picked.name).ok
      ? { swarmId: picked.swarmId, name: picked.name }
      : undefined;
  const slash = nonempty(value.slash) ? value.slash : null;
  const designStyleId = styleId(slash, value.designStyleId);
  return {
    segments,
    images: [],
    slash,
    ...(recipient?.kind === 'agent-type' ? { recipient } : {}),
    ...(swarmRecipient ? { swarmRecipient } : {}),
    ...(designStyleId ? { designStyleId } : {}),
  };
}

/** 不提供 storage 时仅保留宿主内存草稿；独立窗口不能覆盖主窗口的同名会话草稿。 */
export function createComposerDrafts(storage?: () => DraftStorage) {
  const memory = new Map<string, ComposerDraft>();
  const pending = new Map<string, ComposerDraft>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel(focusKey: string) {
    pending.delete(focusKey);
    if (!pending.size) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  function remove(focusKey: string) {
    cancel(focusKey);
    memory.delete(focusKey);
    try {
      storage?.().removeItem(key(focusKey));
    } catch {
      /* Best effort. */
    }
  }

  function flush(focusKey?: string) {
    if (!storage) return;
    for (const [id, draft] of pending) {
      if (focusKey !== undefined && id !== focusKey) continue;
      cancel(id);
      try {
        const saved = persistentDraft({ ...draft, version: 1 });
        const disk = storage();
        const name = key(id);
        if (!saved || (!saved.segments.length && !saved.slash && !saved.recipient)) {
          disk.removeItem(name);
          continue;
        }
        const value = JSON.stringify({
          version: 1,
          segments: saved.segments,
          slash: saved.slash,
          recipient: saved.recipient,
          swarmRecipient: saved.swarmRecipient,
          designStyleId: saved.designStyleId,
        });
        if (disk.getItem(name) !== value) disk.setItem(name, value);
      } catch {
        /* Storage quota/disabled: input and in-memory drafts still work. */
      }
    }
  }

  const flushAll = () => flush();
  const onVisibility = () => {
    if (document.hidden || document.visibilityState === 'hidden') flush();
  };
  if (storage && typeof window !== 'undefined') window.addEventListener('beforeunload', flushAll);
  if (storage && typeof document !== 'undefined')
    document.addEventListener('visibilitychange', onVisibility);

  return {
    flush,
    delete: remove,
    dispose() {
      flush();
      if (typeof window !== 'undefined') window.removeEventListener('beforeunload', flushAll);
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', onVisibility);
    },
    get(focusKey: string): ComposerDraft | undefined {
      const current = memory.get(focusKey);
      if (current || !storage) return current;
      try {
        const draft = persistentDraft(JSON.parse(storage().getItem(key(focusKey)) ?? 'null'));
        if (draft) memory.set(focusKey, draft);
        return draft;
      } catch {
        return undefined;
      }
    },
    set(focusKey: string, input: ComposerDraft) {
      const { designStyleId: picked, ...base } = input;
      const designStyleId = styleId(base.slash, picked);
      const draft = designStyleId ? { ...base, designStyleId } : base;
      const empty =
        !draft.segments.some((item) => item.type !== 'text' || item.text.length > 0) &&
        !draft.images.length &&
        !draft.slash &&
        !draft.recipient;
      if (empty) return remove(focusKey);
      memory.set(focusKey, draft);
      if (!storage) return;
      pending.set(focusKey, draft);
      clearTimeout(timer);
      timer = setTimeout(flushAll, 200);
    },
  };
}

export const composerDrafts = createComposerDrafts(() => localStorage);
