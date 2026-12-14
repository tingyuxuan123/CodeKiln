/**
 * 画廊封面的合成：把画布上各 frame 的位图按 manifest 坐标拼成一张全景图。
 *
 * Worker 逐块读缩略层、解码、重排并编码；不为封面起引擎，不让位图像素进入页面主线程。
 */
import type { VetdFrameEntry } from "../vetd/manifest-types";
import { RASTER_DB_NAME, RASTER_STORE, rasterKeyOf, saveCover, TILE_STORE, type TileRecord } from "./raster-cache";
import { HALF_RATIO, THUMB_RATIO } from "./raster/types";

/**
 * 长边上限。全景是原比例的（画廊卡片自己 object-cover 裁切），frame 横排时宽高比
 * 可以到几十比一，不设上限就会得到一张又长又没用的巨图。
 */
const MAX_EDGE = 2048;
/** 封面用 jpeg：与 frame 位图同样的理由，同像素下体积小一个量级。 */
const COVER_QUALITY = 0.82;
/** 画不出任何 frame 时的底色，与画布背景同色系。 */
const COVER_BACKGROUND = "#f8fafc";

export interface CoverPlan {
	/** 参与合成的 frame 的外接矩形（画布坐标）。 */
	readonly bounds: { x: number; y: number; width: number; height: number };
	/** 画布坐标 → 位图像素的缩放系数，恒 ≤ 1（不放大，放大只会更糊）。 */
	readonly scale: number;
	readonly width: number;
	readonly height: number;
}

/**
 * 封面的取景与尺寸：外接矩形按原比例缩到长边不超过 `maxEdge`。
 *
 * 保持原比例是刻意的——卡片自己 object-cover 裁切，封面本身要如实反映画布布局。
 * 副作用是 frame 横排的设计会得到很扁的一张图，卡片里只看得到中间一段。
 * 会被 toString 拼进封面 Worker，不能引用模块级常量（打包压缩后会改名）。
 */
export function planCover(
	frames: readonly { x: number; y: number; width: number; height: number }[],
	maxEdge = 2048,
): CoverPlan | null {
	if (frames.length === 0) return null;
	let left = Number.POSITIVE_INFINITY;
	let top = Number.POSITIVE_INFINITY;
	let right = Number.NEGATIVE_INFINITY;
	let bottom = Number.NEGATIVE_INFINITY;
	for (const frame of frames) {
		left = Math.min(left, frame.x);
		top = Math.min(top, frame.y);
		right = Math.max(right, frame.x + frame.width);
		bottom = Math.max(bottom, frame.y + frame.height);
	}
	const width = right - left;
	const height = bottom - top;
	if (!(width > 0) || !(height > 0)) return null;
	const scale = Math.min(1, maxEdge / Math.max(width, height));
	return {
		bounds: { x: left, y: top, width, height },
		scale,
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

type CoverFrame = Pick<VetdFrameEntry, "x" | "y" | "width" | "height"> & { key: string };
const coverConfig = { db: RASTER_DB_NAME, index: RASTER_STORE, tiles: TILE_STORE, edge: MAX_EDGE,
	quality: COVER_QUALITY, background: COVER_BACKGROUND, thumb: THUMB_RATIO, half: HALF_RATIO };

/** 这段函数随 Blob Worker 打包：只依赖参数和 Worker 全局。 */
async function drawCover(
	frames: CoverFrame[],
	config: typeof coverConfig,
	plan: typeof planCover,
	cancelled: () => boolean,
): Promise<string | null> {
	const read = <T>(request: IDBRequest<T>): Promise<T | null> => new Promise((resolve) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => resolve(null);
	});
	const open = indexedDB.open(config.db);
	open.onupgradeneeded = () => open.transaction?.abort();
	const db = await read(open);
	if (!db) return null;
	db.onversionchange = () => db.close();
	try {
		if (cancelled() || !db.objectStoreNames.contains(config.index) || !db.objectStoreNames.contains(config.tiles)) return null;
		const index = db.transaction(config.index).objectStore(config.index);
		const records = await Promise.all(frames.map((frame) => read(index.get(frame.key))));
		const pieces = frames.flatMap((frame, position) => {
			const record = records[position];
			return record?.v === 2 && Number.isSafeInteger(record.tiles) && record.tiles > 0 && record.tiles <= 4_096
				? [{ frame, tiles: record.tiles as number }]
				: [];
		});
		const layout = plan(pieces.map(({ frame }) => frame), config.edge);
		if (!layout || cancelled()) return null;
		const canvas = new OffscreenCanvas(layout.width, layout.height);
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;
		ctx.fillStyle = config.background;
		ctx.fillRect(0, 0, layout.width, layout.height);
		let drawn = false;
		const levels = layout.scale <= config.thumb ? [config.thumb, config.half] : [config.half, config.thumb];
		for (const { frame, tiles } of pieces) {
			for (let i = 0; i < tiles; i += 1) {
				if (cancelled()) return null;
				let record: TileRecord | null = null;
				for (const level of levels) {
					const next = await read(db.transaction(config.tiles).objectStore(config.tiles).get(`${frame.key}::${level}::${i}`));
					if (next?.blob instanceof Blob && next.rect && next.frameWidth > 0 && next.frameHeight > 0) {
						record = next;
						break;
					}
				}
				if (!record || cancelled()) continue;
				const sx = layout.scale * frame.width / record.frameWidth;
				const sy = layout.scale * frame.height / record.frameHeight;
				const width = Math.max(1, Math.min(layout.width, Math.round(record.rect.width * sx)));
				const height = Math.max(1, Math.min(layout.height, Math.round(record.rect.height * sy)));
				const image = await createImageBitmap(record.blob, { resizeWidth: width, resizeHeight: height }).catch(() => null);
				if (!image) continue;
				try {
					ctx.drawImage(image, (frame.x - layout.bounds.x) * layout.scale + record.rect.x * sx,
						(frame.y - layout.bounds.y) * layout.scale + record.rect.y * sy);
					drawn = true;
				} finally { image.close(); }
			}
		}
		if (!drawn || cancelled()) return null;
		const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: config.quality });
		return await new Promise<string | null>((resolve) => {
			const reader = new FileReader();
			reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
			reader.onerror = () => resolve(null);
			reader.readAsDataURL(blob);
		});
	} finally { db.close(); }
}

let coverWorker: Worker | null | undefined;
let nextId = 0;
const replies = new Map<number, (data: string | null) => void>();

function getCoverWorker(): Worker | null {
	if (coverWorker !== undefined) return coverWorker;
	if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
	const workerSource = `const draw = ${drawCover.toString()};
const plan = ${planCover.toString()};
const config = ${JSON.stringify(coverConfig)};
const queue = [];
let active = null;
let cancelled = false;
async function drain() {
	if (active !== null) return;
	while (queue.length) {
		const job = queue.shift();
		active = job.id;
		cancelled = false;
		const data = await draw(job.frames, config, plan, () => cancelled).catch(() => null);
		if (!cancelled) self.postMessage({id: active, data});
		active = null;
	}
}
self.onmessage = ({data: job}) => {
	if (job.type === 'cancel') {
		if (active === job.id) cancelled = true;
		const index = queue.findIndex((queued) => queued.id === job.id);
		if (index >= 0) queue.splice(index, 1);
	} else { queue.push(job); void drain(); }
};`;
	const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
	try {
		const worker = new Worker(url);
		worker.onmessage = (event: MessageEvent<{ id: number; data: string | null }>) => replies.get(event.data.id)?.(event.data.data);
		worker.onerror = () => {
			coverWorker = null;
			worker.terminate();
			for (const finish of replies.values()) finish(null);
		};
		coverWorker = worker;
	} catch { coverWorker = null; }
	finally { URL.revokeObjectURL(url); }
	return coverWorker;
}

export async function composeCover(
	vetdPath: string,
	frames: readonly VetdFrameEntry[],
	signal?: AbortSignal,
): Promise<string | null> {
	if (frames.length === 0 || signal?.aborted) return null;
	const worker = getCoverWorker();
	if (!worker) return null;
	const id = nextId++;
	return new Promise((resolve) => {
		const finish = (value: string | null): void => {
			replies.delete(id);
			signal?.removeEventListener("abort", abort);
			resolve(value);
		};
		const abort = (): void => {
			try { worker.postMessage({ type: "cancel", id }); } finally { finish(null); }
		};
		replies.set(id, finish);
		signal?.addEventListener("abort", abort, { once: true });
		try {
			worker.postMessage({ type: "compose", id, frames: frames.map(({ id: frameId, x, y, width, height }) => ({
				key: rasterKeyOf(vetdPath, frameId), x, y, width, height,
			})) });
		} catch { finish(null); }
	});
}

/** 同一份稿每次只保留最后一版排队输入。 */
const coverQueue = new Map<string, readonly VetdFrameEntry[]>();
let draining = false;

async function drainCovers(): Promise<void> {
	draining = true;
	try {
		for (const [path, frames] of coverQueue) {
			coverQueue.delete(path);
			const data = await composeCover(path, frames).catch(() => null);
			if (data) await saveCover(path, data).catch(() => undefined);
		}
	} finally {
		draining = false;
	}
}

export function refreshCover(vetdPath: string, frames: readonly VetdFrameEntry[]): void {
	coverQueue.set(vetdPath, frames);
	if (!draining) void drainCovers();
}
