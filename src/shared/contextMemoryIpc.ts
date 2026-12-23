import type { CompressionBlock, WorkingState } from '@shared/contextEngine';
import type { RequestManifest } from '@shared/contextEngine/requestManifest';
import type { DreamConfig, DreamState, DreamStrategy } from '@shared/memory/dreamPolicy';
import type {
  Kind,
  ManualMemoryInput,
  PublishToml,
  Scope,
  StoredEntry,
  StoredPage,
} from '@shared/memory/types';

export type ContextMapClassKey = 'memory' | 'history' | 'conversation' | 'results' | 'runtime';

export interface ContextClassBytes {
  key: ContextMapClassKey;
  bytes: number;
}

export interface ContextProjectionPiece {
  index: number;
  startIndex: number;
  endIndex: number;
  startRef: string;
  endRef: string;
  blockId: string | null;
  hasSummary: boolean;
  rawTokens: number;
  projectedTokens: number;
  rawClasses: ContextClassBytes[];
  projectedClasses: ContextClassBytes[];
  messageCount: number;
  pendingCalls: number;
  protectedRef?: string;
  /** Pi inserts a projected record without a raw message or Enso block ref. */
  nativeSummary?: 'compaction' | 'branch';
}

export interface ContextProjectionBlockStat {
  blockId: string;
  rawTokens: number;
  summaryTokens: number;
  messageCount: number;
  pieceIndices: number[];
  superseded: boolean;
  /** Only a matching successful tool receipt can identify the submitting pair.
   * Direct replacements are the corresponding ledger block's `supersedes`. */
  commit: { callId: string; callRef: string; resultRef: string; batch: string[] } | null;
}

export interface ContextProjectionMessageRow {
  ref: string;
  role: string;
  realUser: boolean;
  archived: boolean;
  protected?: boolean;
  contextChange?: 'compacted' | 'deleted' | 'replaced';
  blockId?: string;
  preview: string;
  timestamp?: number;
  rawTokens: number;
  projectedTokens: number;
  summaryBefore?: boolean;
  fullText?: string;
  calls?: Array<{
    callId: string;
    name: string;
    inputOmitted?: boolean;
    pending?: boolean;
    resultRef?: string;
    isError?: boolean;
  }>;
  results?: Array<{ callId: string; isError: boolean; callRef?: string }>;
}

export interface ContextProjectionView {
  conversationId: string;
  rawCount: number;
  visibleCount: number;
  pendingCalls: number;
  activeBlockCount: number;
  supersededBlockCount: number;
  rawTokens: number;
  projectedTokens: number;
  workingState: WorkingState;
  blocks: CompressionBlock[];
  supersededBlocks: CompressionBlock[];
  blockStats: ContextProjectionBlockStat[];
  pieces: ContextProjectionPiece[];
  messages: ContextProjectionMessageRow[];
  calibration: {
    calibrated: boolean;
    sampleCount: number;
    lastActual?: number;
    lastLocal?: number;
  };
}

export type ContextProjectionResult =
  | { ok: true; projection: ContextProjectionView }
  | { ok: false; error: string };

/** Aggregate data only. The report never needs message previews, arguments or tool schemas. */
export interface ContextReportItem {
  kind:
    | 'system'
    | 'definition'
    | 'userText'
    | 'modelText'
    | 'thinking'
    | 'call'
    | 'result'
    | 'image'
    | 'summary'
    | 'memory'
    | 'runtime'
    | 'wrapper';
  name?: string;
  count: number;
  tokens: number;
}

export interface ContextReport {
  lastSent?: RequestManifest;
  nextPreview?: RequestManifest;
  conversationId: string;
  rawCount: number;
  visibleCount: number;
  rawTokens: number;
  projectedTokens: number;
  activeBlockCount: number;
  supersededBlockCount: number;
  items: ContextReportItem[];
  largest: Array<{ ref: string; tokens: number }>;
  lastRequest?: { actualInput: number; cachedRead?: number; cacheWrite?: number };
  calibration: ContextProjectionView['calibration'];
  series: number[];
  seriesSource: 'recorded' | 'reconstructed';
  beforeDeliveryIntents: WorkingState['todos'];
  intentReminders: string[];
  warnings: string[];
}

export type ContextReportResult =
  | {
      ok: true;
      report: ContextReport;
      workingState: WorkingState;
      blocks: Pick<CompressionBlock, 'id' | 'topic'>[];
    }
  | { ok: false; error: string };

export interface MemoryCreateRequest extends ManualMemoryInput {
  projectId?: string;
}

export interface MemoryListRequest {
  scope: Scope;
  projectId?: string;
  kind?: Kind;
}

export interface MemorySearchRequest {
  scope: Scope;
  projectId?: string;
  query: string;
}

export interface MemoryWikiVersionsRequest {
  scope: Scope;
  projectId?: string;
}

export interface MemoryWikiPageRequest {
  ref: string;
  version?: number;
}

export interface MemoryRevokeRequest {
  scope: Scope;
  projectId?: string;
  id: string;
}

export interface MemoryDecideRequest {
  scope: Scope;
  projectId?: string;
  id: string;
  accept: boolean;
}

export interface MemoryWikiVersionSummary {
  meta: PublishToml;
  pages: Array<{
    ref: string;
    slug: string;
    title: string;
    summary: string;
    listed: boolean;
    sources: string[];
  }>;
  consumedCount: number;
}

export interface MemoryChangedEvent {
  projectKey: string;
}

export interface DreamChangedEvent {
  projectKey: string;
  projectId?: string;
}

export interface DreamBranchInfo {
  candidates: string[];
  reliable: boolean;
}

export interface DreamStatusView {
  projectId: string;
  projectKey: string;
  isGitRepo: boolean;
  config: DreamConfig;
  state: DreamState;
  branchCandidates: DreamBranchInfo | null;
  runningGlobal: boolean;
  activeProjectKey?: string;
  inCooldown: boolean;
  cooldownRemainingMs: number;
}

export interface DreamConfigureRequest {
  projectId: string;
  strategy: DreamStrategy;
  branch?: string;
}

export type MemoryListResult =
  | { ok: true; entries: StoredEntry[]; digestedIds: string[] }
  | { ok: false; error: string };

export type MemoryShowResult =
  | { ok: true; item: StoredEntry | StoredPage }
  | { ok: false; error: string };

export type MemoryWikiVersionsResult =
  | { ok: true; current?: number; versions: MemoryWikiVersionSummary[] }
  | { ok: false; error: string };

export type MemoryWikiPageResult = { ok: true; page: StoredPage } | { ok: false; error: string };

export type MemoryMutationResult =
  | { ok: true; ref: string; state: string; lessonRef?: string }
  | { ok: false; error: string };

export type DreamStatusResult =
  | { ok: true; status: DreamStatusView }
  | { ok: false; error: string };

export type DreamBranchesResult =
  | { ok: true; branches: DreamBranchInfo | null }
  | { ok: false; error: string };

export type DreamConfigureResult = { ok: true; config: DreamConfig } | { ok: false; error: string };

export type DreamRunResult =
  | { ok: true; state: 'started' | 'queued' | 'already_running'; runId?: string }
  | { ok: false; error: string };
