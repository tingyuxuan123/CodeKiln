import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { assertNoSecrets } from '@shared/memory/secretScan';
import { Type } from 'typebox';

export interface PublishWikiArgs {
  consumed: string[];
  manifest_revision: number;
  summary: string;
}

export interface PublishWikiReceipt {
  state: 'published' | 'already_committed';
  version: number;
  content_version: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

export function isPublishWikiReceipt(value: unknown): value is PublishWikiReceipt {
  return (
    isRecord(value) &&
    (value.state === 'published' || value.state === 'already_committed') &&
    typeof value.version === 'number' &&
    Number.isSafeInteger(value.version) &&
    value.version >= 1 &&
    typeof value.content_version === 'string' &&
    /^(?:[0-9a-f]{64})?$/.test(value.content_version)
  );
}

const schema = Type.Object(
  {
    consumed: Type.Array(Type.String({ minLength: 1 }), {
      maxItems: 4096,
      description:
        'Note IDs digested by this run, including notes intentionally left out of the wiki.',
    }),
    manifest_revision: Type.Integer({
      minimum: 0,
      description:
        'Current manifest revision of this run (0 at opening; bumped on note conflicts).',
    }),
    summary: Type.String({
      minLength: 1,
      maxLength: 1024,
      description: 'One-line description of the published version (free of secrets).',
    }),
  },
  { additionalProperties: false }
);

function normalizePublishWikiArgs(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  assertNoSecrets(JSON.stringify(raw));
  const out: Record<string, unknown> = { ...raw };
  if (Array.isArray(out.consumed)) {
    out.consumed = out.consumed
      .map((item) => (typeof item === 'string' ? item.trim() : item))
      .filter((item) => item !== '');
  }
  if (typeof out.summary === 'string') {
    out.summary = out.summary.trim();
  }
  return out;
}

function parsePublishWikiArgs(raw: unknown): PublishWikiArgs {
  const normalized = normalizePublishWikiArgs(raw);
  if (!isRecord(normalized)) throw new Error('InvalidArguments: publish_wiki expects an object');
  const { consumed, manifest_revision, summary } = normalized;
  if (
    !Array.isArray(consumed) ||
    !consumed.every((item) => typeof item === 'string' && /^n\d{4,}$/.test(item))
  ) {
    throw new Error('InvalidArguments: consumed must contain valid note IDs (e.g. n0001)');
  }
  if (
    typeof manifest_revision !== 'number' ||
    !Number.isSafeInteger(manifest_revision) ||
    manifest_revision < 0
  ) {
    throw new Error('InvalidArguments: manifest_revision must be a non-negative integer');
  }
  if (typeof summary !== 'string' || summary.length === 0 || summary.length > 1024) {
    throw new Error('InvalidArguments: summary must be a non-empty string up to 1024 chars');
  }
  assertNoSecrets(summary);
  return { consumed, manifest_revision, summary };
}

export function createPublishWikiTool(
  publish: (args: PublishWikiArgs, signal?: AbortSignal) => Promise<unknown>,
  onPublished?: () => void
): ToolDefinition {
  return {
    name: 'publish_wiki',
    label: 'Publish wiki',
    executionMode: 'sequential',
    parameters: schema,
    description:
      "Publish the candidate wiki pages in this run's candidate/ directory as one immutable version of the source project's wiki. `consumed` lists every note ID this run digested (including notes checked and left out). `manifest_revision` must match the current manifest revision. `summary` is a single secret-free line describing the version. On note conflict nothing commits and inputs/notes/ plus the manifest are refreshed for re-review. Retrying an already committed run returns already_committed.",
    promptSnippet:
      'Publish validated candidate wiki pages as an immutable version for the source project.',
    prepareArguments: normalizePublishWikiArgs as ToolDefinition['prepareArguments'],
    async execute(_id, raw, signal) {
      const args = parsePublishWikiArgs(raw);
      const receipt = await publish(args, signal);
      if (!isPublishWikiReceipt(receipt)) throw new Error('Invalid publish_wiki receipt');
      if (receipt.state === 'published') onPublished?.();
      return { content: [{ type: 'text', text: JSON.stringify(receipt) }], details: receipt };
    },
  };
}
