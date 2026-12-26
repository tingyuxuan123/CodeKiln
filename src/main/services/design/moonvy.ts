import { setTimeout as delay } from 'node:timers/promises';
import { sniffImageMime } from '@shared/imageSniff';
import type { MoonvyBoard, MoonvyConversion } from '@shared/types/design';
import { DesignServiceError, record, tooLarge } from './errors';
import { moonvyId } from './parsers';

// Moonvy virtualizes the DOM. Only the loaded artboard stage includes off-screen boards.
export function moonvyPageScript(url: string, ids: string[]): string {
  return `(async () => {
    const target = new URL(${JSON.stringify(url)});
    const ids = new Set(${JSON.stringify(ids)});
    const [, , project, folder] = target.pathname.split('/');
    const matches = () => location.origin === target.origin && location.pathname.replace(/\\/$/, '') === target.pathname;
    if (!matches()) return null;
    const stage = document.querySelector('.stage-container')?.__vue__?.$props?.loveStage;
    const layers = stage?.allLayers?.layers;
    if (!stage?.loaded || !Array.isArray(layers)) return null;
    const dir = document.querySelector('.RepoStage')?.__vue__?.$props?.dir?.data;
    if (dir && dir.id !== folder) return null;
    const items = new Map();
    for (const {ins:item} of layers) {
      const d = item?.data;
      if (d?.type !== 'design' || d.projectId !== project || d.parentId !== folder) continue;
      if (!ids.size || ids.has(d.id)) items.set(d.id, item);
      if (items.size > 500) break;
    }
    if (!items.size || (ids.size && ids.size !== items.size)) return null;
    const selected = [...items.values()];
    if (ids.size) for(let i=0; i<selected.length; i+=4) {
      if (!matches()) return null;
      await Promise.all(selected.slice(i,i+4).map(async item=>{
        if (!item.data.files?.genome) {
          await item.fetchFull();
        }
      }));
    }
    const boards = [];
    for (const item of selected) {
      const d = item.data;
      if (!matches() || d.parentId !== folder || d.projectId !== project) return null;
      const size = d.meta?.designInfo ?? d.preview;
      boards.push({id:d.id, title:d.name, width:size?.w, height:size?.h, x:d.x, y:d.y,
        image:d.preview?.large, genome:d.files?.genome?.url ?? null,
        updatedAt:d.meta?.uploadDate ?? null});
    }
    return {name: dir?.id === folder ? dir.name : document.title.split(' - ')[0].split(' | ')[0], boards};
  })()`;
}

interface RemoteBoard extends MoonvyBoard {
  image: string;
  genome: string | null;
  updatedAt?: string;
}

function resource(value: unknown, kind: 'image' | 'json'): value is string {
  if (typeof value !== 'string' || value.length > 320) return false;
  const match = /^https:\/\/fs\.moonvy\.com\/[a-zA-Z0-9_-]+\.(png|jpe?g|webp|json)$/.exec(value);
  return !!match && (match[1] === 'json') === (kind === 'json');
}

const dimension = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 16384;
const position = (v: unknown) => (typeof v === 'number' && Math.abs(v) < 1e6 ? Math.round(v) : 0);
const label = (value: unknown) =>
  typeof value === 'string'
    ? value
        .replace(/[{}"'`\\\s]+/g, ' ')
        .trim()
        .slice(0, 60)
    : '';

const stamp = (v: unknown): string | null =>
  typeof v === 'string'
    ? v.trim().slice(0, 64) || null
    : typeof v === 'number' && Number.isFinite(v)
      ? String(v)
      : null;

export function readMoonvyProject(raw: unknown, ids: string[]) {
  if (!record(raw) || !Array.isArray(raw.boards) || raw.boards.length > 500)
    throw new DesignServiceError('FAILED', 'Invalid Moonvy folder');
  const boards = new Map<string, RemoteBoard>();
  for (const b of raw.boards) {
    if (
      !record(b) ||
      !moonvyId(b.id) ||
      !dimension(b.width) ||
      !dimension(b.height) ||
      b.width * b.height > 64 * 1024 * 1024 ||
      !resource(b.image, 'image') ||
      (ids.length && !ids.includes(b.id))
    )
      continue;
    const updatedAt = stamp(b.updatedAt);
    boards.set(b.id, {
      id: b.id,
      title: label(b.title) || 'Moonvy',
      width: b.width,
      height: b.height,
      x: position(b.x),
      y: position(b.y),
      image: b.image,
      genome: resource(b.genome, 'json') ? b.genome : null,
      ...(updatedAt ? { updatedAt } : {}),
    });
  }
  if (!boards.size || (ids.length && boards.size !== ids.length))
    throw new DesignServiceError('NOT_FOUND', 'Moonvy artboards unavailable');
  return {
    name: label(raw.name) || 'Moonvy',
    boards: [...boards.values()].sort((a, b) => a.y - b.y || a.x - b.x),
  };
}

function sliceImages(genome: unknown): Map<string, string> {
  const result = new Map<string, string>();
  if (!record(genome) || !record(genome.images) || !Array.isArray(genome.pages)) return result;
  const stack = [genome.pages[0]];
  let remaining = 4096;
  while (stack.length) {
    const node: unknown = stack.pop();
    if (--remaining < 0) tooLarge();
    if (!record(node) || (record(node.blend) && node.blend.visible === false)) continue;
    if (record(node.slices) && record(node.slices.base)) {
      const id = node.slices.base.id;
      const img =
        typeof id === 'string' && Object.hasOwn(genome.images, id) ? genome.images[id] : null;
      if (typeof id === 'string' && record(img) && resource(img.url, 'image'))
        result.set(id, img.url);
    }
    if (Array.isArray(node.children)) {
      if (node.children.length + stack.length > remaining) tooLarge();
      stack.push(...node.children);
    }
  }
  return result;
}

const MIB = 1024 * 1024;
type LocalBoard = MoonvyBoard & { original: string; genome: unknown; slices: Map<string, string> };

async function pool<T>(items: T[], run: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, items.length) }, async () => {
      while (next < items.length) await run(items[next++]);
    })
  );
}

export class MoonvyDownloadError extends DesignServiceError {
  constructor(
    readonly boardId: string,
    code: 'FAILED' | 'TIMEOUT'
  ) {
    super(code, 'Could not download Moonvy artboard');
  }
}

type MoonvyFetch = (url: string, init: RequestInit) => Promise<Response>;

// A fatal response invalidates the batch. Stop the other workers, including backoff waits.
export async function downloadMoonvyBoards(
  boards: RemoteBoard[],
  owner: AbortSignal,
  fetcher: MoonvyFetch
) {
  const controller = new AbortController();
  try {
    return await downloadBatch(boards, AbortSignal.any([owner, controller.signal]), fetcher);
  } finally {
    controller.abort();
  }
}

class TemporaryResponse extends Error {}

async function downloadBatch(boards: RemoteBoard[], signal: AbortSignal, fetcher: MoonvyFetch) {
  let budget = 48 * MIB;
  const assets: MoonvyConversion['assets'] = [];
  const images = new Map<string, Promise<string>>();
  const genomes = new Map<string, Promise<unknown>>();
  const attempt = async (url: string, kind: 'image' | 'json', deadline: AbortSignal) => {
    const response = await fetcher(url, {
      credentials: 'omit',
      redirect: 'manual',
      signal: deadline,
    });
    deadline.throwIfAborted();
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403)
        throw new DesignServiceError('PERMISSION_DENIED', 'Moonvy access denied');
      if (response.status === 408 || response.status === 429 || response.status >= 500)
        throw new TemporaryResponse();
      throw new Error('Unavailable Moonvy resource');
    }
    let left = Math.min(budget, kind === 'json' ? 2 * MIB : 12 * MIB);
    if (Number(response.headers.get('content-length')) > left) {
      await response.body.cancel();
      tooLarge();
    }
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        deadline.throwIfAborted();
        if (done) break;
        left -= value.byteLength;
        budget -= value.byteLength;
        if (left < 0 || budget < 0) tooLarge();
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks);
  };
  // Retry the entire GET (including body reads), never the folder or already completed assets.
  const download = async (url: string, kind: 'image' | 'json'): Promise<Buffer> => {
    if (!resource(url, kind))
      throw new DesignServiceError('HOST_NOT_ALLOWED', 'Invalid Moonvy resource');
    for (let index = 0; ; index++) {
      signal.throwIfAborted();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      try {
        return await attempt(url, kind, deadline);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof DesignServiceError) throw error;
        const transient =
          deadline.aborted ||
          error instanceof TemporaryResponse ||
          (error instanceof Error &&
            (error.name === 'TypeError' ||
              error.name === 'TimeoutError' ||
              /^net::ERR_(?:CONNECTION_|TIMED_OUT|NETWORK_CHANGED|HTTP2_|QUIC_)/.test(
                error.message
              )));
        if (!transient || index >= 2) throw deadline.reason ?? error;
        await delay(250 * 2 ** index, undefined, { signal });
      }
    }
  };
  const image = (url: string) => {
    const existing = images.get(url);
    if (existing) return existing;
    if (images.size >= 384) tooLarge();
    const index = images.size + 1;
    const pending = download(url, 'image').then((bytes) => {
      const type = sniffImageMime(bytes);
      if (type !== 'image/png' && type !== 'image/jpeg' && type !== 'image/webp')
        throw new Error('Invalid Moonvy image');
      const name = `moonvy-${index}.${type.slice(6)}`;
      assets.push({ name, data: bytes.toString('base64') });
      return name;
    });
    images.set(url, pending);
    return pending;
  };
  // The renderer already has the trusted selection. Only return an ID, not a URL or page error.
  const required = async (id: string, task: Promise<unknown>) => {
    try {
      await task;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof DesignServiceError) throw error;
      throw new MoonvyDownloadError(
        id,
        error instanceof Error && error.name === 'TimeoutError' ? 'TIMEOUT' : 'FAILED'
      );
    }
  };
  // Missing slices can fall back to a crop. Never swallow limits, denial or cancellation.
  const optional = (error: unknown) => {
    signal.throwIfAborted();
    if (error instanceof DesignServiceError) throw error;
    return null;
  };
  await pool(boards, async ({ id, genome: url }) => {
    if (url && !genomes.has(url))
      genomes.set(
        url,
        download(url, 'json').then((bytes) => JSON.parse(bytes.toString('utf8')))
      );
    if (url) await required(id, genomes.get(url)!);
  });
  await pool(boards, async (b) => {
    await required(b.id, image(b.image));
  });
  const local: LocalBoard[] = await Promise.all(
    boards.map(async ({ image: src, genome: url, updatedAt: _updatedAt, ...board }) => ({
      ...board,
      original: await image(src),
      genome: url ? await genomes.get(url) : null,
      slices: new Map<string, string>(),
    }))
  );
  const entries = local.flatMap((board) =>
    [...sliceImages(board.genome)].map(([id, url]) => ({ id, url, board }))
  );
  await pool(entries, async ({ id, url, board }) => {
    const name = await image(url).catch(optional);
    if (name) board.slices.set(id, name);
  });
  return { boards: local, assets };
}
