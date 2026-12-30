import type {
  DesignGitConflictChoice,
  DesignGitPullPreview,
  DesignGitSyncFileChange,
} from '@shared/types/design';
import { DESIGN_IGNORE_LINES } from './ignore';

const bundleFiles = new Set([
  '.gitignore',
  'design.json',
  'theme.css',
  'DESIGN.md',
  'direction.json',
  'package.json',
  'package-lock.json',
]);
const privateNames = new Set(
  DESIGN_IGNORE_LINES.map((line) => line.replace(/\/$/, '').toLowerCase())
);
const windowsDevice = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;

/** Check the original POSIX spelling before joining paths, including Windows aliases. */
function safeParts(rel: string): string[] | null {
  if (
    typeof rel !== 'string' ||
    rel.length > 4096 ||
    !rel.isWellFormed() ||
    rel.includes('..') ||
    /[\p{Cc}\\:*?"<>|]/u.test(rel)
  ) {
    return null;
  }
  const parts = rel.split('/');
  for (const part of parts) {
    if (
      !part ||
      part.trim() !== part ||
      part.startsWith('.') ||
      part.endsWith('.') ||
      windowsDevice.test(part) ||
      privateNames.has(part.toLowerCase())
    )
      return null;
  }
  return parts;
}

const isBundle = (part: string) => /\.vetd(?:\.d|\.migrating)?$/i.test(part);
const handoffImage = /\.(?:png|jpe?g|webp|gif|avif)$/i;

export function isDesignBundleRelPath(rel: string): boolean {
  const parts = safeParts(rel);
  return !!parts && rel.endsWith('.vetd') && !parts.slice(0, -1).some(isBundle);
}

/** Git files and conflict keys must be relative to exactly one design package. */
export function isSyncableDesignRelPath(rel: string): boolean {
  if (bundleFiles.has(rel)) return true;
  const parts = safeParts(rel);
  if (!parts || parts.length < 2 || parts.some(isBundle)) return false;
  if (parts[0] === 'frames') return parts.length === 2 && parts[1].endsWith('.tsx');
  // 交付图可按流程分多层存放，所有层级仍须通过上面的路径和私有目录检查。
  if (parts[0] === '交付') return handoffImage.test(rel) || /\.(?:md|txt|pdf)$/i.test(rel);
  return parts[0] === 'components' || parts[0] === 'assets';
}

export function isDesignSyncText(rel: string): boolean {
  return rel === '.gitignore' || /\.(?:tsx?|css|json|md|html|svg|txt)$/i.test(rel);
}

export function normalizeTextForSync(text: string): string {
  return text.replaceAll('\r\n', '\n');
}

interface SyncFrame {
  id: string;
  file?: string;
  title?: string;
  [key: string]: unknown;
}

export interface DesignSyncManifest {
  frames: SyncFrame[];
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Keep unknown metadata, but never accept an ambiguous identity or a redirected resolution path. */
export function isDesignSyncManifest(value: unknown): value is DesignSyncManifest {
  if (!isRecord(value) || !Array.isArray(value.frames)) return false;
  const ids = new Set<string>();
  for (const frame of value.frames) {
    if (!isRecord(frame) || typeof frame.id !== 'string' || !frame.id || frame.id.startsWith('_'))
      return false;
    const key = frame.id.normalize('NFC').toLowerCase();
    const file = `frames/${frame.id}.tsx`;
    if (
      ids.has(key) ||
      !isSyncableDesignRelPath(file) ||
      (frame.file !== undefined && frame.file !== file) ||
      (frame.title !== undefined && typeof frame.title !== 'string')
    )
      return false;
    ids.add(key);
  }
  return true;
}

/** Object key order in JSON is immaterial. Array order within metadata remains significant. */
function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left)) {
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, i) => sameJson(item, right[i]))
    );
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  );
}

function mergeValue<T>(base: T, local: T, remote: T, resolve: () => DesignGitConflictChoice): T {
  if (sameJson(local, remote) || sameJson(base, remote)) return local;
  if (sameJson(base, local)) return remote;
  return resolve() === 'remote' ? remote : local;
}

export function mergeDesignManifestThreeWay(
  base: DesignSyncManifest,
  local: DesignSyncManifest,
  remote: DesignSyncManifest,
  resolutions: Readonly<Record<string, DesignGitConflictChoice>> = {}
) {
  const conflictedFrameIds: string[] = [];
  const conflictedRootFields: string[] = [];
  const index = (doc: DesignSyncManifest) => new Map(doc.frames.map((frame) => [frame.id, frame]));
  const before = index(base);
  const ours = index(local);
  const theirs = index(remote);
  const frames: SyncFrame[] = [];
  // Preserve the local display order and append remote additions in their original order.
  for (const id of new Set([...ours.keys(), ...theirs.keys()])) {
    const frame = mergeValue(before.get(id), ours.get(id), theirs.get(id), () => {
      const choice = resolutions[`frames/${id}.tsx`] ?? resolutions['design.json'];
      if (!choice) conflictedFrameIds.push(id);
      return choice ?? 'local';
    });
    if (frame) frames.push(frame);
  }
  const fields = new Map(Object.entries(local));
  const field = (doc: DesignSyncManifest, key: string) =>
    Object.hasOwn(doc, key) ? doc[key] : undefined;
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    if (key === 'frames' || key === 'canvas') continue;
    const value = mergeValue(field(base, key), field(local, key), field(remote, key), () => {
      const choice = resolutions['design.json'];
      if (!choice) conflictedRootFields.push(key);
      return choice ?? 'local';
    });
    if (value === undefined) fields.delete(key);
    else fields.set(key, value);
  }
  const merged: DesignSyncManifest = {
    ...Object.fromEntries(fields),
    canvas: local.canvas ?? { x: 0, y: 0, zoom: 1 },
    frames,
  };
  return { merged, conflictedFrameIds, conflictedRootFields };
}

function changeKind(rel: string): DesignGitSyncFileChange['kind'] {
  if (rel === 'design.json') return 'manifest';
  if (rel === 'theme.css') return 'theme';
  if (rel.startsWith('assets/') || (rel.startsWith('交付/') && handoffImage.test(rel)))
    return 'asset';
  if (rel.startsWith('components/') || rel.startsWith('frames/_')) return 'component';
  if (rel.startsWith('frames/')) return 'frame';
  return 'other';
}

export function designSyncChange(
  rel: string,
  status: DesignGitSyncFileChange['status'],
  frameTitles?: ReadonlyMap<string, string>
): DesignGitSyncFileChange {
  const kind = changeKind(rel);
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  const label =
    kind === 'frame' ? frameTitles?.get(rel)?.trim() || name.replace(/\.tsx$/, '') : name;
  return { rel, status, kind, label };
}

/** Hash maps contain normalized text digests or raw binary digests; absence means deletion. */
export function classifyDesignSyncChanges(
  base: ReadonlyMap<string, string>,
  local: ReadonlyMap<string, string>,
  remote: ReadonlyMap<string, string>,
  frameTitles?: ReadonlyMap<string, string>
): Omit<DesignGitPullPreview, 'previewId'> {
  const incoming: DesignGitSyncFileChange[] = [];
  const conflicts: DesignGitSyncFileChange[] = [];
  let localChanges = false;
  for (const rel of new Set([...base.keys(), ...local.keys(), ...remote.keys()])) {
    if (!isSyncableDesignRelPath(rel)) continue;
    const before = base.get(rel);
    const ours = local.get(rel);
    const theirs = remote.get(rel);
    if (ours === theirs) continue;
    if (before !== ours) localChanges = true;
    if (before === theirs) continue;
    const status = before === undefined ? 'added' : theirs === undefined ? 'deleted' : 'modified';
    incoming.push(designSyncChange(rel, status, frameTitles));
    if (before !== ours) conflicts.push(designSyncChange(rel, 'conflict', frameTitles));
  }
  const mode = conflicts.length
    ? 'conflict'
    : !incoming.length
      ? 'up_to_date'
      : localChanges
        ? 'auto_merge'
        : 'fast_forward';
  return { mode, incoming, conflicts };
}

export function buildDefaultPublishMessage(
  designName: string,
  changes: readonly DesignGitSyncFileChange[]
): string {
  const unique = [...new Map(changes.map((change) => [change.rel, change])).values()];
  const frames = unique.filter((change) => change.kind === 'frame');
  const items = frames.length ? frames : unique;
  const prefix = `更新「${designName}」`;
  if (!items.length) return prefix;
  const summary = items
    .slice(0, 3)
    .map((change) => change.label)
    .join('、');
  const more = items.length > 3 ? `等 ${items.length} 个${frames.length ? '画板' : '文件'}` : '';
  return `${prefix}：${summary}${more}`.replace(/\p{Cc}+/gu, ' ');
}

/** porcelain=v1 -z uses raw names. For renames and copies, the destination precedes the source. */
export function parsePorcelainForDesign(
  stdout: string,
  designPrefix: string,
  frameTitles?: ReadonlyMap<string, string>
): DesignGitSyncFileChange[] {
  const prefix = designPrefix ? `${designPrefix.replace(/\/$/, '')}/` : '';
  const records = stdout.split('\0');
  const changes = new Map<string, DesignGitSyncFileChange>();
  const add = (path: string, status: DesignGitSyncFileChange['status']) => {
    if (!path.startsWith(prefix)) return;
    const rel = path.slice(prefix.length);
    if (!isSyncableDesignRelPath(rel)) return;
    const previous = changes.get(rel)?.status;
    changes.set(
      rel,
      designSyncChange(
        rel,
        previous === 'deleted' && status === 'added' ? 'modified' : status,
        frameTitles
      )
    );
  };
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    const xy = record.slice(0, 2);
    if (record[2] !== ' ' || xy === '!!') continue;
    const dest = record.slice(3);
    if (/[RC]/.test(xy)) {
      const source = records[++i];
      if (!source) continue;
      if (!xy.includes('D')) add(dest, 'added');
      if (xy.includes('R')) add(source, 'deleted');
    } else if (xy.includes('U') || xy === 'AA' || xy === 'DD') {
      add(dest, 'conflict');
    } else if (xy.includes('D')) {
      add(dest, 'deleted');
    } else if (xy === '??' || xy.includes('A')) {
      add(dest, 'added');
    } else if (/[MT]/.test(xy)) {
      add(dest, 'modified');
    }
  }
  return [...changes.values()];
}
