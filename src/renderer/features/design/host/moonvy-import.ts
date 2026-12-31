import { MOONVY_CONVERTER_VERSION } from '@shared/design/moonvyLayers';
import {
  computeNormalizedMoonvyPositions,
  MOONVY_SYNC_FILE,
  type MoonvyDiffResult,
  type MoonvySyncBoard,
  type MoonvySyncState,
  nextBoardFrameId,
  normalizeMoonvyUrl,
  parseMoonvySync,
  placeNewBoard,
  remapMoonvyAssets,
  sha256Hex,
} from '@shared/design/moonvySync';
import type { DesignRootRef, MoonvyBoard, MoonvyConversion } from '@shared/types/design';
import { deleteCover, pruneRasters } from '../vetta/src/canvas/raster-cache';
import { fitViewport } from '../vetta/src/canvas/use-viewport';
import { mapPool } from '../vetta/src/shared/map-pool';
import { designPackageJson } from '../vetta/src/vetd/design-package';
import {
  emptyManifest,
  MANIFEST_FILE,
  type VetdFrameEntry,
  type VetdManifest,
} from '../vetta/src/vetd/manifest-types';
import { sanitizeDesignName } from '../vetta/src/vetd/scaffold';
import { designPaths, resolveDesignRoot } from './paths';
import { createGalleryRoot } from './projects';

export interface MoonvyUpdateContext {
  vetdPath: string;
  manifest: VetdManifest;
  sync: MoonvySyncState | null;
  localSourceHashes: Map<string, string>;
}

export interface MoonvyUpdateSummary {
  updatedCount: number;
  addedCount: number;
  assetCount: number;
  updatedFrameIds: string[];
  addedFrameIds: string[];
  removedCount?: number;
  layoutSynced?: boolean;
}

export interface MoonvyUpdateOptions {
  /** Align synced and newly added frames to Moonvy's current normalized stage coordinates. */
  syncLayout?: boolean;
  /** Full scanned Moonvy board list used to compute shared normalized stage coordinates. */
  remoteBoards?: readonly MoonvyBoard[];
  /** Explicit frame IDs (subset of `diff.removed`) approved by the user for removal. */
  removeFrameIds?: readonly string[];
}

function joinRel(base: string, file: string): string {
  return base ? `${base}/${file}` : file;
}

async function resolveBundle(vetdPath: string): Promise<{ root: DesignRootRef; rel: string }> {
  try {
    return designPaths.map(vetdPath);
  } catch {
    const listed = await window.electronAPI.design.projects({ op: 'list' });
    if (listed.ok && 'projects' in listed) {
      const normalized = vetdPath.replace(/\/+$/, '');
      const match = [...listed.projects, ...listed.archivedProjects]
        .sort((a, b) => b.path.length - a.path.length)
        .find((entry) => {
          const base = entry.path.replace(/\/+$/, '');
          return normalized === base || normalized.startsWith(`${base}/`);
        });
      if (match) {
        await resolveDesignRoot({ kind: 'project', projectId: match.projectId });
        return designPaths.map(vetdPath);
      }
    }
    throw new Error(`Design path is outside all authoritative roots: ${vetdPath}`);
  }
}

async function readTextFile(root: DesignRootRef, rel: string): Promise<string | null> {
  const res = await window.electronAPI.design.fs({ op: 'readFile', root, rel });
  return res.ok && 'content' in res ? res.content : null;
}

async function statFile(root: DesignRootRef, rel: string): Promise<{ size: number } | null> {
  const res = await window.electronAPI.design.fs({ op: 'stat', root, rel });
  return res.ok && 'stat' in res ? res.stat : null;
}

async function writeBundleFile(
  root: DesignRootRef,
  rel: string,
  content: string,
  encoding: 'utf8' | 'base64' = 'utf8',
  createOnly?: true
): Promise<void> {
  const res = await window.electronAPI.design.fs({
    op: 'writeFile',
    root,
    rel,
    content,
    encoding,
    ...(createOnly ? { createOnly: true } : {}),
  });
  if (!res.ok) throw new Error(res.error);
}

function parseManifest(raw: string): VetdManifest {
  const parsed: unknown = JSON.parse(raw);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as VetdManifest).frames)
  ) {
    throw new Error('Invalid design manifest');
  }
  return parsed as VetdManifest;
}

/** Create a fresh project only after conversion succeeds. Publish the manifest last. */
export async function saveMoonvyDesign(data: MoonvyConversion, url?: string) {
  const name = sanitizeDesignName(data.name).replace(/^\.+|\.+$/g, '') || 'Moonvy';
  const { path: cwd, ref: root } = await createGalleryRoot(name);
  const dir = `designs/${name}.vetd`;
  const write = (file: string, content: string, encoding: 'utf8' | 'base64' = 'utf8') =>
    writeBundleFile(root, `${dir}/${file}`, content, encoding, true);
  const left = Math.min(...data.frames.map((f) => f.x));
  const top = Math.min(...data.frames.map((f) => f.y));
  const frames: VetdFrameEntry[] = [];
  const syncBoards: Record<string, MoonvySyncBoard> = {};
  const normalizedUrl = normalizeMoonvyUrl(url);
  await write('package.json', designPackageJson('moonvy-design'));
  await write(
    'theme.css',
    '/* Moonvy: colors and typography are local to each layer. */\n@theme { --color-surface: #fff; }\n'
  );
  for (const asset of data.assets) await write(`assets/${asset.name}`, asset.data, 'base64');
  for (const { id: boardId, title, width, height, x, y, fingerprint, source } of data.frames) {
    const id = `board-${String(frames.length + 1).padStart(2, '0')}`;
    const file = `frames/${id}.tsx`;
    const meta = { title, width, height, radius: 0 };
    const frame = { id, file, meta, ...meta, x: x - left, y: y - top };
    // List-only layouts can have no positions. Avoid hiding one import behind another.
    while (frames.some((f) => f.x === frame.x && f.y === frame.y))
      frame.x = Math.max(...frames.map((f) => f.x + f.width)) + 80;
    frames.push(frame);
    await write(file, source);
    if (normalizedUrl) {
      syncBoards[boardId] = {
        frameId: id,
        file,
        title,
        width,
        height,
        ...(fingerprint ? { fingerprint } : {}),
        sourceHash: await sha256Hex(source),
      };
    }
  }
  if (normalizedUrl) {
    const sync: MoonvySyncState = {
      version: 1,
      url: normalizedUrl,
      folderName: data.name,
      converterVersion: MOONVY_CONVERTER_VERSION,
      syncedAt: Date.now(),
      boards: syncBoards,
    };
    await write(MOONVY_SYNC_FILE, `${JSON.stringify(sync, null, '\t')}\n`);
  }
  // The gallery has no dock to measure yet. Fit the first artboard in a conservative
  // dock-sized area, not the entire folder (which could make every label illegible).
  const manifest = { ...emptyManifest(), frames, statusBar: 'none' };
  manifest.canvas =
    fitViewport(
      frames[0],
      {
        width: Math.min(760, Math.round(window.innerWidth * 0.55)),
        height: Math.min(780, window.innerHeight - 90),
      },
      80
    ) ?? manifest.canvas;
  await write(MANIFEST_FILE, `${JSON.stringify(manifest, null, '\t')}\n`);
  return { cwd, vetdPath: `${cwd}/${dir}` };
}

/** Detect whether a `.vetd` bundle originated from Moonvy (synced or legacy import). */
export async function isMoonvyDesignBundle(
  vetdPath: string,
  requireBoundSource = false
): Promise<boolean> {
  try {
    const { root, rel } = await resolveBundle(vetdPath);
    if (requireBoundSource) {
      const raw = await readTextFile(root, joinRel(rel, MOONVY_SYNC_FILE));
      return !!raw && !!parseMoonvySync(raw);
    }
    if (await statFile(root, joinRel(rel, MOONVY_SYNC_FILE))) return true;
    const pkgRaw = await readTextFile(root, joinRel(rel, 'package.json'));
    if (!pkgRaw) return false;
    const pkg: unknown = JSON.parse(pkgRaw);
    return (
      typeof pkg === 'object' &&
      pkg !== null &&
      (pkg as { name?: unknown }).name === 'moonvy-design'
    );
  } catch {
    return false;
  }
}

export async function readMoonvyUpdateContext(vetdPath: string): Promise<MoonvyUpdateContext> {
  const { root, rel } = await resolveBundle(vetdPath);
  const manifestRaw = await readTextFile(root, joinRel(rel, MANIFEST_FILE));
  if (!manifestRaw) throw new Error('Design manifest is unavailable');
  const manifest = parseManifest(manifestRaw);
  const syncRaw = await readTextFile(root, joinRel(rel, MOONVY_SYNC_FILE));
  const sync = syncRaw ? parseMoonvySync(syncRaw) : null;
  const localSourceHashes = new Map<string, string>();
  await mapPool(manifest.frames, 6, async (frame) => {
    const source = await readTextFile(root, joinRel(rel, frame.file));
    if (source !== null) localSourceHashes.set(frame.id, await sha256Hex(source));
  });
  return { vetdPath, manifest, sync, localSourceHashes };
}

/**
 * Update selected boards in-place without clobbering untouched frames, canvas positions,
 * or legacy `moonvy-N.png` assets. Writes `.moonvy.json` last so partial failures never
 * mark unsaved boards as synced.
 */
export async function updateMoonvyDesign(
  context: MoonvyUpdateContext,
  url: string,
  data: MoonvyConversion,
  diff: MoonvyDiffResult,
  options?: MoonvyUpdateOptions
): Promise<MoonvyUpdateSummary> {
  const normalizedUrl = normalizeMoonvyUrl(url);
  if (!normalizedUrl) throw new Error('Invalid Moonvy URL');
  const { root, rel } = await resolveBundle(context.vetdPath);
  const latestRaw = await readTextFile(root, joinRel(rel, MANIFEST_FILE));
  const manifest = latestRaw ? parseManifest(latestRaw) : context.manifest;

  const remapped = await remapMoonvyAssets(
    data.assets,
    data.frames.map((frame) => frame.source)
  );
  for (const asset of remapped.assets) {
    const assetRel = joinRel(rel, `assets/${asset.name}`);
    const existing = await statFile(root, assetRel);
    if (existing && existing.size > 0) continue;
    await writeBundleFile(root, assetRel, asset.data, 'base64');
  }

  const diffByBoardId = new Map(diff.items.map((item) => [item.board.id, item]));
  const removableIds = new Set(diff.removed.map((entry) => entry.frameId));
  const approvedRemoveIds = new Set(
    (options?.removeFrameIds ?? []).filter((id) => removableIds.has(id))
  );
  const framesToDelete = manifest.frames.filter((frame) => approvedRemoveIds.has(frame.id));
  const frames: VetdFrameEntry[] = manifest.frames
    .filter((frame) => !approvedRemoveIds.has(frame.id))
    .map((frame) => ({
      ...frame,
      meta: { ...frame.meta },
    }));
  const usedIds = new Set(frames.map((frame) => frame.id));
  const usedFiles = new Set(frames.map((frame) => frame.file));

  const nextBoards: Record<string, MoonvySyncBoard> = {};
  if (context.sync && context.sync.url === normalizedUrl) {
    for (const [boardId, entry] of Object.entries(context.sync.boards)) {
      if (!usedIds.has(entry.frameId)) continue;
      const effectiveVersion = entry.converterVersion ?? context.sync.converterVersion;
      nextBoards[boardId] = {
        ...entry,
        ...(effectiveVersion !== MOONVY_CONVERTER_VERSION
          ? { converterVersion: effectiveVersion }
          : {}),
      };
    }
  }

  const updatedFrameIds: string[] = [];
  const addedFrameIds: string[] = [];
  for (let index = 0; index < data.frames.length; index++) {
    const incoming = data.frames[index];
    const source = remapped.sources[index];
    const sourceHash = await sha256Hex(source);
    const diffItem = diffByBoardId.get(incoming.id);
    const existingIndex = diffItem?.matchedFrameId
      ? frames.findIndex((frame) => frame.id === diffItem.matchedFrameId)
      : -1;

    if (existingIndex >= 0) {
      const prev = frames[existingIndex];
      await writeBundleFile(root, joinRel(rel, prev.file), source, 'utf8');
      frames[existingIndex] = {
        ...prev,
        title: incoming.title,
        width: incoming.width,
        height: incoming.height,
        meta: {
          ...prev.meta,
          title: incoming.title,
          width: incoming.width,
          height: incoming.height,
        },
      };
      nextBoards[incoming.id] = {
        frameId: prev.id,
        file: prev.file,
        title: incoming.title,
        width: incoming.width,
        height: incoming.height,
        ...(incoming.fingerprint ? { fingerprint: incoming.fingerprint } : {}),
        sourceHash,
      };
      updatedFrameIds.push(prev.id);
    } else {
      const id = nextBoardFrameId(usedIds, usedFiles);
      const file = `frames/${id}.tsx`;
      usedIds.add(id);
      usedFiles.add(file);
      const pos = placeNewBoard(frames, { width: incoming.width, height: incoming.height });
      await writeBundleFile(root, joinRel(rel, file), source, 'utf8');
      const meta = {
        title: incoming.title,
        width: incoming.width,
        height: incoming.height,
        radius: 0,
      };
      frames.push({ id, file, meta, ...meta, x: pos.x, y: pos.y });
      nextBoards[incoming.id] = {
        frameId: id,
        file,
        title: incoming.title,
        width: incoming.width,
        height: incoming.height,
        ...(incoming.fingerprint ? { fingerprint: incoming.fingerprint } : {}),
        sourceHash,
      };
      addedFrameIds.push(id);
    }
  }

  let layoutSynced = false;
  if (options?.syncLayout && options.remoteBoards?.length) {
    const positions = computeNormalizedMoonvyPositions(options.remoteBoards);
    const boardIdByFrameId = new Map(
      Object.entries(nextBoards).map(([boardId, entry]) => [entry.frameId, boardId])
    );
    for (const frame of frames) {
      const boardId = boardIdByFrameId.get(frame.id);
      const pos = boardId ? positions.get(boardId) : undefined;
      if (!pos) continue;
      if (frame.x !== pos.x || frame.y !== pos.y) {
        frame.x = pos.x;
        frame.y = pos.y;
        layoutSynced = true;
      }
    }
  }

  for (const removed of framesToDelete) {
    const del = await window.electronAPI.design.fs({
      op: 'delete',
      root,
      rel: joinRel(rel, removed.file),
    });
    if (!del.ok && del.code !== 'NOT_FOUND') throw new Error(del.error);
  }

  const nextManifest: VetdManifest = { ...manifest, frames };
  await writeBundleFile(
    root,
    joinRel(rel, MANIFEST_FILE),
    `${JSON.stringify(nextManifest, null, '\t')}\n`,
    'utf8'
  );

  const nextSync: MoonvySyncState = {
    version: 1,
    url: normalizedUrl,
    folderName: data.name,
    converterVersion: MOONVY_CONVERTER_VERSION,
    syncedAt: Date.now(),
    boards: nextBoards,
  };
  await writeBundleFile(
    root,
    joinRel(rel, MOONVY_SYNC_FILE),
    `${JSON.stringify(nextSync, null, '\t')}\n`,
    'utf8'
  );

  const touched = new Set([...updatedFrameIds, ...addedFrameIds]);
  const keep = frames.map((frame) => frame.id).filter((id) => !touched.has(id));
  await Promise.allSettled([pruneRasters(context.vetdPath, keep), deleteCover(context.vetdPath)]);

  return {
    updatedCount: updatedFrameIds.length,
    addedCount: addedFrameIds.length,
    assetCount: remapped.assets.length,
    updatedFrameIds,
    addedFrameIds,
    ...(framesToDelete.length ? { removedCount: framesToDelete.length } : {}),
    ...(layoutSynced ? { layoutSynced: true } : {}),
  };
}
