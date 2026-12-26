import {
  assertPsBitmap,
  assertPsHandoffPath,
  PS_HANDOFF_MAX_FILE_BYTES,
  PS_HANDOFF_RESOURCE_DIR,
  type PsAssetMeta,
  type PsBoardSpec,
  type PsBoardSummary,
  type PsDesignScale,
  parsePsBoardSpec,
  parsePsHandoffManifest,
} from '@shared/design/psHandoff';

export interface PsOriginal {
  projectId: string;
  name: string;
  scale: PsDesignScale;
  modifiedAt: number;
  boards: PsBoardSummary[];
  assets: PsAssetMeta[];
}

/** Pin every read to the original project. Only the manifest is optional. */
async function readFile(projectId: string, path: string) {
  assertPsHandoffPath(path);
  const root = { kind: 'project', projectId } as const;
  const rel = `${PS_HANDOFF_RESOURCE_DIR}/${path}`;
  const { fs } = window.electronAPI.design;
  const info = await fs({ op: 'stat', root, rel });
  if (!info.ok) {
    if (info.code === 'NOT_FOUND') return null;
    throw new Error(`${path}: ${info.error}`);
  }
  if (!('stat' in info)) throw new Error(`Missing PS file stat: ${path}`);
  if (!info.stat) return null;
  const { size, modifiedAt } = info.stat;
  if (!Number.isSafeInteger(size) || size < 0 || size > PS_HANDOFF_MAX_FILE_BYTES)
    throw new Error(`Invalid PS file size: ${path}`);

  const file = await fs({ op: 'readBinaryFile', root, rel });
  if (!file.ok) {
    if (file.code === 'NOT_FOUND') return null;
    throw new Error(`${path}: ${file.error}`);
  }
  if (!('data' in file) || file.size !== size || file.data.length !== Math.ceil(size / 3) * 4)
    throw new Error(`PS file changed while reading: ${path}`);
  const binary = atob(file.data);
  if (binary.length !== size) throw new Error(`Invalid PS file bytes: ${path}`);
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, data: file.data, modifiedAt };
}

async function readBitmap(projectId: string, path: string) {
  const file = await readFile(projectId, path);
  if (!file) throw new Error(`Missing PS bitmap: ${path}`);
  return { ...file, mime: assertPsBitmap(file.bytes, path) };
}

async function readDataUrl(projectId: string, path: string): Promise<string> {
  const { data, mime } = await readBitmap(projectId, path);
  return `data:${mime};base64,${data}`;
}

export async function readPsOriginal(projectId: string): Promise<PsOriginal | null> {
  const file = await readFile(projectId, 'manifest.json');
  if (!file) return null;
  const { name, scale, boards, assets } = parsePsHandoffManifest(file.bytes);
  return {
    projectId,
    name,
    scale,
    modifiedAt: file.modifiedAt,
    boards,
    assets: [...assets.values()],
  };
}

export async function readPsBoard(
  original: PsOriginal,
  boardId: string
): Promise<{ spec: PsBoardSpec; dataUrl: string }> {
  const { projectId, boards, assets } = original;
  const board = boards.find((b) => b.id === boardId);
  if (!board) throw new Error(`Unknown PS board: ${boardId}`);
  const file = await readFile(projectId, board.spec);
  if (!file) throw new Error(`Missing PS board spec: ${board.spec}`);
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));
  const spec = parsePsBoardSpec(file.bytes, board, assetById);
  const dataUrl = await readDataUrl(projectId, board.preview);
  return { spec, dataUrl };
}

export async function readPsAsset(original: PsOriginal, assetId: string): Promise<string> {
  const asset = original.assets.find((item) => item.id === assetId);
  if (!asset) throw new Error(`Unknown PS asset: ${assetId}`);
  return readDataUrl(original.projectId, asset.path);
}

/** Keep the full-resolution bitmap out of gallery state, even on decode failure. */
export async function readPsCover(original: PsOriginal): Promise<string | null> {
  const board = original.boards[0];
  if (!board) return null;
  const scale = Math.min(1, 640 / Math.max(board.width, board.height));
  const width = Math.max(1, Math.round(board.width * scale));
  const height = Math.max(1, Math.round(board.height * scale));
  try {
    const { bytes, mime } = await readBitmap(original.projectId, board.preview);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }), {
      resizeWidth: width,
      resizeHeight: height,
    });
    try {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0);
      return canvas.toDataURL('image/webp', 0.82);
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}
