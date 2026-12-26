import { MOONVY_SELECTION_LIMIT, type MoonvyBoard } from '@shared/types/design';

export const MOONVY_SYNC_FILE = '.moonvy.json';

export interface MoonvySyncBoard {
  frameId: string;
  file: string;
  title: string;
  width: number;
  height: number;
  fingerprint?: string;
  sourceHash?: string;
  /** Present only when this board was converted with a different version than the bundle top-level. */
  converterVersion?: number;
}

export interface MoonvySyncState {
  version: 1;
  url: string;
  folderName: string;
  converterVersion: number;
  syncedAt: number;
  boards: Record<string, MoonvySyncBoard>;
}

export type MoonvyBoardDiffStatus = 'new' | 'changed' | 'conflict' | 'unchanged';
export type MoonvyBoardChangeReason = 'remote' | 'converter' | 'initial';

export interface MoonvyLocalFrameLike {
  id: string;
  file: string;
  title: string;
  width: number;
  height: number;
  x: number;
  y: number;
}

export interface MoonvyBoardDiffItem {
  board: MoonvyBoard;
  status: MoonvyBoardDiffStatus;
  reason?: MoonvyBoardChangeReason;
  matchedFrameId?: string;
  matchedFile?: string;
  locallyEdited: boolean;
}

export interface MoonvyRemovedBoard {
  /** Null when the local board-NN frame is an unsynced legacy orphan not present in Moonvy. */
  boardId: string | null;
  frameId: string;
  title: string;
}

export interface MoonvyDiffCounts {
  new: number;
  changed: number;
  conflict: number;
  unchanged: number;
  removed: number;
}

export interface MoonvyDiffResult {
  items: MoonvyBoardDiffItem[];
  removed: MoonvyRemovedBoard[];
  defaultSelectedIds: string[];
  counts: MoonvyDiffCounts;
}

export interface DiffMoonvyBoardsInput {
  remoteBoards: readonly MoonvyBoard[];
  localFrames: readonly Pick<MoonvyLocalFrameLike, 'id' | 'file' | 'title' | 'width' | 'height'>[];
  localSourceHashes: ReadonlyMap<string, string>;
  sync: MoonvySyncState | null;
  converterVersion: number;
}

const UUID_RE = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const MOONVY_URL_RE = /^https:\/\/moonvy\.com\/project\/([^/?#]+)\/([^/?#]+)\/?(?:[?#].*)?$/;
const SAFE_FRAME_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const SAFE_FRAME_FILE_RE = /^frames\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}\.tsx$/;
const SAFE_FINGERPRINT_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_SHA256_RE = /^[a-f0-9]{64}$/i;
const LEGACY_BOARD_ID_RE = /^board-\d+$/;
const LEADING_SECTION_PREFIX_RE = /^\d+(?:[-_.\s]\d+)*[-_.\s]*/;
const ASSET_IMPORT_RE = /(from\s+["']\.\.\/assets\/)([^"'/\\]+)(["'])/g;

function stripNumericPrefix(title: string): string {
  const stripped = title.replace(LEADING_SECTION_PREFIX_RE, '').trim();
  return stripped.length >= 2 && stripped !== title.trim() ? stripped : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 16384;
}

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10_000;
}

export function isMoonvyUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function normalizeMoonvyUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  const match = MOONVY_URL_RE.exec(trimmed);
  if (!match || !isMoonvyUuid(match[1]) || !isMoonvyUuid(match[2])) return null;
  return `https://moonvy.com/project/${match[1]}/${match[2]}`;
}

export function parseMoonvySync(raw: string): MoonvySyncState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== 1) return null;
  const url = normalizeMoonvyUrl(parsed.url);
  if (!url) return null;
  const folderName =
    typeof parsed.folderName === 'string' && parsed.folderName.trim()
      ? parsed.folderName.trim().slice(0, 120)
      : 'Moonvy';
  const converterVersion = isVersion(parsed.converterVersion) ? parsed.converterVersion : 1;
  const syncedAt =
    typeof parsed.syncedAt === 'number' && Number.isFinite(parsed.syncedAt) && parsed.syncedAt >= 0
      ? parsed.syncedAt
      : 0;
  const boards: Record<string, MoonvySyncBoard> = {};
  if (isRecord(parsed.boards)) {
    for (const [boardId, entry] of Object.entries(parsed.boards)) {
      if (!isMoonvyUuid(boardId) || !isRecord(entry)) continue;
      if (
        typeof entry.frameId !== 'string' ||
        !SAFE_FRAME_ID_RE.test(entry.frameId) ||
        typeof entry.file !== 'string' ||
        !SAFE_FRAME_FILE_RE.test(entry.file) ||
        entry.file.includes('..') ||
        !isDimension(entry.width) ||
        !isDimension(entry.height)
      ) {
        continue;
      }
      const title =
        typeof entry.title === 'string' && entry.title.trim()
          ? entry.title.trim().slice(0, 120)
          : entry.frameId;
      const item: MoonvySyncBoard = {
        frameId: entry.frameId,
        file: entry.file,
        title,
        width: entry.width,
        height: entry.height,
      };
      if (typeof entry.fingerprint === 'string' && SAFE_FINGERPRINT_RE.test(entry.fingerprint)) {
        item.fingerprint = entry.fingerprint;
      }
      if (typeof entry.sourceHash === 'string' && SAFE_SHA256_RE.test(entry.sourceHash)) {
        item.sourceHash = entry.sourceHash.toLowerCase();
      }
      if (isVersion(entry.converterVersion)) {
        item.converterVersion = entry.converterVersion;
      }
      boards[boardId] = item;
    }
  }
  return { version: 1, url, folderName, converterVersion, syncedAt, boards };
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function remapMoonvyAssets(
  assets: readonly { name: string; data: string }[],
  sources: readonly string[]
): Promise<{ assets: Array<{ name: string; data: string }>; sources: string[] }> {
  const nameMap = new Map<string, string>();
  const uniqueAssets = new Map<string, string>();
  for (const asset of assets) {
    const extMatch = /\.([a-z0-9]{1,8})$/i.exec(asset.name);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'png';
    const hash = (await sha256Hex(decodeBase64(asset.data))).slice(0, 16);
    const nextName = `moonvy-${hash}.${ext}`;
    nameMap.set(asset.name, nextName);
    if (!uniqueAssets.has(nextName)) uniqueAssets.set(nextName, asset.data);
  }
  const remappedSources = sources.map((source) =>
    source.replace(ASSET_IMPORT_RE, (match, prefix: string, file: string, quote: string) => {
      const mapped = nameMap.get(file);
      return mapped ? `${prefix}${mapped}${quote}` : match;
    })
  );
  return {
    assets: [...uniqueAssets.entries()].map(([name, data]) => ({ name, data })),
    sources: remappedSources,
  };
}

export function diffMoonvyBoards({
  remoteBoards,
  localFrames,
  localSourceHashes,
  sync,
  converterVersion,
}: DiffMoonvyBoardsInput): MoonvyDiffResult {
  const localById = new Map(localFrames.map((frame) => [frame.id, frame]));
  const claimedFrameIds = new Set<string>();
  if (sync) {
    for (const entry of Object.values(sync.boards)) {
      if (localById.has(entry.frameId)) claimedFrameIds.add(entry.frameId);
    }
  }

  // Fallback title matching binds legacy imports (no .moonvy.json) or partially migrated
  // board-NN frames only when the title is unique on both sides.
  const localTitleCandidates = localFrames.filter(
    (frame) =>
      !claimedFrameIds.has(frame.id) && (sync === null || LEGACY_BOARD_ID_RE.test(frame.id))
  );
  const localTitleCounts = new Map<string, number>();
  const localByUniqueTitle = new Map<string, (typeof localFrames)[number]>();
  for (const frame of localTitleCandidates) {
    const count = (localTitleCounts.get(frame.title) ?? 0) + 1;
    localTitleCounts.set(frame.title, count);
    if (count === 1) localByUniqueTitle.set(frame.title, frame);
    else localByUniqueTitle.delete(frame.title);
  }
  const unmatchedRemoteBoards: MoonvyBoard[] = [];
  const unmatchedRemoteTitleCounts = new Map<string, number>();
  for (const board of remoteBoards) {
    const synced = sync?.boards[board.id];
    if (synced && localById.has(synced.frameId)) continue;
    unmatchedRemoteBoards.push(board);
    unmatchedRemoteTitleCounts.set(
      board.title,
      (unmatchedRemoteTitleCounts.get(board.title) ?? 0) + 1
    );
  }

  // Pass 1 exact-title legacy matches.
  const exactLegacyMatch = new Map<string, (typeof localFrames)[number]>();
  const legacyClaimedIds = new Set<string>(claimedFrameIds);
  for (const board of unmatchedRemoteBoards) {
    if (unmatchedRemoteTitleCounts.get(board.title) !== 1) continue;
    const match = localByUniqueTitle.get(board.title);
    if (!match || legacyClaimedIds.has(match.id)) continue;
    exactLegacyMatch.set(board.id, match);
    legacyClaimedIds.add(match.id);
  }

  // Pass 2: match renamed legacy boards that only changed their leading section prefix
  // (e.g. `2-2-5使用-选择客户` → `2-2-6使用-选择客户`) when unique on both sides.
  const strippedLocalCounts = new Map<string, number>();
  const localByUniqueStripped = new Map<string, (typeof localFrames)[number]>();
  for (const frame of localTitleCandidates) {
    if (legacyClaimedIds.has(frame.id)) continue;
    const key = stripNumericPrefix(frame.title);
    if (!key) continue;
    const count = (strippedLocalCounts.get(key) ?? 0) + 1;
    strippedLocalCounts.set(key, count);
    if (count === 1) localByUniqueStripped.set(key, frame);
    else localByUniqueStripped.delete(key);
  }
  const strippedRemoteCounts = new Map<string, number>();
  for (const board of unmatchedRemoteBoards) {
    if (exactLegacyMatch.has(board.id)) continue;
    const key = stripNumericPrefix(board.title);
    if (!key) continue;
    strippedRemoteCounts.set(key, (strippedRemoteCounts.get(key) ?? 0) + 1);
  }
  const prefixLegacyMatch = new Map<string, (typeof localFrames)[number]>();
  for (const board of unmatchedRemoteBoards) {
    if (exactLegacyMatch.has(board.id)) continue;
    const key = stripNumericPrefix(board.title);
    if (!key || strippedRemoteCounts.get(key) !== 1) continue;
    const match = localByUniqueStripped.get(key);
    if (!match || legacyClaimedIds.has(match.id)) continue;
    prefixLegacyMatch.set(board.id, match);
    legacyClaimedIds.add(match.id);
  }

  const items: MoonvyBoardDiffItem[] = [];
  const counts: MoonvyDiffCounts = { new: 0, changed: 0, conflict: 0, unchanged: 0, removed: 0 };
  const matchedFrameIds = new Set<string>();

  for (const board of remoteBoards) {
    const synced = sync?.boards[board.id];
    const matchedBySync = synced ? localById.get(synced.frameId) : undefined;
    if (synced && matchedBySync) {
      matchedFrameIds.add(matchedBySync.id);
      const localHash = localSourceHashes.get(matchedBySync.id);
      const locallyEdited = Boolean(
        synced.sourceHash && localHash && localHash !== synced.sourceHash
      );
      const remoteChanged = Boolean(
        (synced.fingerprint && board.fingerprint && synced.fingerprint !== board.fingerprint) ||
          (!synced.fingerprint && board.fingerprint) ||
          synced.title !== board.title ||
          synced.width !== board.width ||
          synced.height !== board.height
      );
      const effectiveVersion = synced.converterVersion ?? sync!.converterVersion;
      const converterUpgraded = effectiveVersion < converterVersion;

      let status: MoonvyBoardDiffStatus = 'unchanged';
      let reason: MoonvyBoardChangeReason | undefined;
      if (remoteChanged) {
        status = locallyEdited ? 'conflict' : 'changed';
        reason = 'remote';
      } else if (converterUpgraded) {
        status = locallyEdited ? 'conflict' : 'changed';
        reason = 'converter';
      }
      counts[status]++;
      items.push({
        board,
        status,
        ...(reason ? { reason } : {}),
        matchedFrameId: matchedBySync.id,
        matchedFile: matchedBySync.file,
        locallyEdited,
      });
      continue;
    }

    const legacyMatch = exactLegacyMatch.get(board.id) ?? prefixLegacyMatch.get(board.id);
    if (legacyMatch) {
      matchedFrameIds.add(legacyMatch.id);
      counts.changed++;
      items.push({
        board,
        status: 'changed',
        reason: 'initial',
        matchedFrameId: legacyMatch.id,
        matchedFile: legacyMatch.file,
        locallyEdited: false,
      });
      continue;
    }

    counts.new++;
    items.push({ board, status: 'new', locallyEdited: false });
  }

  const remoteIds = new Set(remoteBoards.map((board) => board.id));
  const removed: MoonvyRemovedBoard[] = [];
  const removedFrameIds = new Set<string>();
  if (sync) {
    for (const [boardId, entry] of Object.entries(sync.boards)) {
      if (remoteIds.has(boardId)) continue;
      const localFrame = localById.get(entry.frameId);
      if (!localFrame || removedFrameIds.has(localFrame.id)) continue;
      removedFrameIds.add(localFrame.id);
      removed.push({ boardId, frameId: localFrame.id, title: localFrame.title });
    }
    // Also surface unsynced legacy `board-NN` orphans left behind after a rename/re-import,
    // without touching user-created custom frames.
    for (const frame of localFrames) {
      if (
        !LEGACY_BOARD_ID_RE.test(frame.id) ||
        matchedFrameIds.has(frame.id) ||
        removedFrameIds.has(frame.id)
      ) {
        continue;
      }
      removedFrameIds.add(frame.id);
      removed.push({ boardId: null, frameId: frame.id, title: frame.title });
    }
  }
  counts.removed = removed.length;

  const defaultSelectedIds = items
    .filter((item) => item.status === 'new' || item.status === 'changed')
    .slice(0, MOONVY_SELECTION_LIMIT)
    .map((item) => item.board.id);

  return { items, removed, defaultSelectedIds, counts };
}

export function nextBoardFrameId(
  usedIds: ReadonlySet<string>,
  usedFiles: ReadonlySet<string>
): string {
  for (let index = 1; ; index++) {
    const id = `board-${String(index).padStart(2, '0')}`;
    const file = `frames/${id}.tsx`;
    if (!usedIds.has(id) && !usedFiles.has(file)) return id;
  }
}

export function placeNewBoard(
  existingFrames: readonly Pick<MoonvyLocalFrameLike, 'x' | 'y' | 'width' | 'height'>[],
  _size: { width: number; height: number }
): { x: number; y: number } {
  if (!existingFrames.length) return { x: 0, y: 0 };
  const right = Math.max(...existingFrames.map((frame) => frame.x + frame.width));
  const top = Math.min(...existingFrames.map((frame) => frame.y));
  return { x: right + 80, y: top };
}

/** Normalize Moonvy stage coordinates to a (0, 0)-anchored layout while separating exact overlaps. */
export function computeNormalizedMoonvyPositions(
  remoteBoards: readonly MoonvyBoard[]
): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();
  if (!remoteBoards.length) return result;
  const left = Math.min(...remoteBoards.map((board) => board.x));
  const top = Math.min(...remoteBoards.map((board) => board.y));
  const placed: Array<{ x: number; y: number; width: number }> = [];
  for (const board of remoteBoards) {
    let x = board.x - left;
    const y = board.y - top;
    while (placed.some((other) => other.x === x && other.y === y)) {
      x = Math.max(...placed.map((other) => other.x + other.width)) + 80;
    }
    placed.push({ x, y, width: board.width });
    result.set(board.id, { x, y });
  }
  return result;
}

/** Detect whether any synced local frame's coordinates differ from Moonvy's current layout. */
export function hasMoonvyLayoutDrift(
  remoteBoards: readonly MoonvyBoard[],
  localFrames: readonly Pick<MoonvyLocalFrameLike, 'id' | 'x' | 'y'>[],
  sync: MoonvySyncState | null
): boolean {
  if (!sync || !remoteBoards.length) return false;
  const positions = computeNormalizedMoonvyPositions(remoteBoards);
  const localById = new Map(localFrames.map((frame) => [frame.id, frame]));
  for (const [boardId, entry] of Object.entries(sync.boards)) {
    const target = positions.get(boardId);
    const local = localById.get(entry.frameId);
    if (!target || !local) continue;
    if (Math.abs(local.x - target.x) > 1 || Math.abs(local.y - target.y) > 1) return true;
  }
  return false;
}
