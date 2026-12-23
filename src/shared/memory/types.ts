export type Scope = 'global' | 'project';
export type Kind = 'note' | 'user_rule' | 'proposal' | 'lesson' | 'fact' | 'procedure';
export type Status = 'active' | 'invalid';
export type Audience = 'main' | 'worker' | 'both';
export interface EntryDraft {
  kind: Kind;
  title: string;
  body: string;
  sources?: string[];
  quote?: string;
  quote_ref?: string;
  why_long_term?: string;
  applies?: string;
  audience?: Audience;
  backends?: string[];
  evidence?: string[];
}
export interface ManualMemoryInput {
  scope: Scope;
  kind: 'user_rule' | 'note';
  title: string;
  body: string;
  audience?: Audience;
  applies?: string;
}
export interface MemoryEntry extends EntryDraft {
  id: string;
  scope: Scope;
  status: Status;
  sources: string[];
  created_session: string;
  created_at: string;
  updated_at: string;
  reason?: string;
  accepted_as?: string;
  rejected?: boolean;
}
export interface MemoryWriteRequest {
  scope: Scope;
  project_id?: string;
  op: 'create' | 'update' | 'invalidate';
  id?: string;
  expected_hash?: string;
  entry?: EntryDraft;
  reason?: string;
}
export interface QuoteSource {
  isRealUserInput: boolean;
  text: string;
}
export interface StoredEntry {
  entry: MemoryEntry;
  ref: string;
  content_hash: string;
  raw: string;
}
export interface MemoryReceipt {
  state: 'created' | 'updated' | 'invalidated' | 'unchanged';
  id: string;
  ref: string;
  content_hash: string;
  registration?: { audience: Audience; ref: string; content_hash: string };
  proposal_created?: boolean;
}
export interface WikiPageHeader {
  title: string;
  summary: string;
  listed: boolean;
  sources: string[];
}
export interface ReviewedHead {
  ref: string;
  oid: string;
}
export interface PublishToml {
  version: number;
  base?: number;
  content_version: string;
  origin: string;
  run_id: string;
  manifest_revision: number;
  summary: string;
  reviewed_head?: ReviewedHead;
  published_at: string;
}
export interface StoredPage {
  ref: string;
  slug: string;
  header: WikiPageHeader;
  body: string;
  raw: string;
  content_hash: string;
  staleSources: { ref: string; reason: string }[];
}
export interface ResidentWiki {
  scope: Scope;
  projectKey?: string;
  meta: PublishToml;
  pages: StoredPage[];
  consumed: Record<string, string>;
}
export interface MemoryResident {
  rules: StoredEntry[];
  wikis: ResidentWiki[];
  warnings: string[];
  failedRuleRefs: string[];
}
export type MemoryCode =
  | 'InvalidArguments'
  | 'ScopeDenied'
  | 'Conflict'
  | 'UnknownRef'
  | 'InvalidFile'
  | 'SecretDetected'
  | 'Unavailable';
export class MemoryError extends Error {
  constructor(
    readonly code: MemoryCode,
    message: string,
    readonly read_with?: string
  ) {
    super(message);
    this.name = 'MemoryError';
  }
}
