import { RASTER_DB_NAME, saveTiles, TILE_STORE, type TileRecord, tileKeyOf } from "../raster-cache";
import { CAPTURE_PIXEL_BUDGET, type TileRect } from "./types";

/**
 * 截图摄入：宿主交回的 data URL → 块的 Blob（必要时缩放、裁切），顺带派生低倍层的块，并把
 * 它们写进 IndexedDB。
 *
 * 全部在 Worker 里做。宿主 RPC 交回的那一个字符串是页面主线程上唯一经手的像素数据，
 * 原样转给 Worker：base64 解码、图片解码、缩放、编码、落库都不碰画布的主线程（以前
 * 这些加上整图拼接在主线程上，冷启动一次就是 1.7–31s 的长任务）。
 *
 * 与上游的一处宿主差异：渲染层 CSP 的 connect-src 只放行 'self' 与 local-image:，不放行
 * data:，而 blob: Worker 继承同一份策略，所以这里**不能** `fetch(dataUrl)`——data URL 由
 * {@link decodeDataUrl} 自己解成字节。它只用 atob/Blob 这类 Worker 里也有的全局量，可以
 * 原样 toString 进 Worker。
 */

/** 摄入的一块：从源图里取哪一片、出成多大、落库时带什么元数据。 */
export interface IngestTile {
	rect: TileRect;
	record: Omit<TileRecord, "blob">;
	/**
	 * 同时从这一块缩出来并落库的低倍层（倍率降序，各自的 record.ratio）。基础块才有：
	 * 低倍层与基础层出自同一次排版，放大缩小时画面不跳。
	 */
	derived: Omit<TileRecord, "blob">[];
}

export interface IngestJob {
	cacheKey: string;
	dataUrl: string;
	/** 源图实际的设备像素比（宿主结果的 scaleFactor）。 */
	sourceRatio: number;
	/** 源图覆盖 frame 的哪一片（CSS px）。 */
	sourceRect: TileRect;
	targetRatio: number;
	quality: number;
	tiles: IngestTile[];
}

export interface IngestedTile {
	blob: Blob;
	/** 与 IngestTile.derived 一一对应；起不了 Worker 时为空（不派生）。 */
	derived: Blob[];
	/** 写进库里了（事务提交成功）。没写成的，内存里那份就是唯一的一份。 */
	persisted: boolean;
}

export type Ingest = (job: IngestJob) => Promise<IngestedTile[]>;

/** 带 Worker 的摄入：随位图库一起关掉，Worker 和它的数据库连接都不留到下一份设计。 */
export interface IngestService extends Ingest {
	dispose(): void;
}

/** Worker 里一次摄入的资源上限：像素留在内存里，不设上限的话一张长图就能顶穿 Worker。 */
interface IngestLimits {
	/** 每张输出画布的像素上限（分块网格按它规划，这里只是兜底）。 */
	maxTilePixels: number;
	/** 解码源图的像素上限：比这块需要的还大时，解码阶段就缩下来。 */
	maxSourcePixels: number;
	/** 同时按住的 data URL 份数上限：排队中的每一份都攥着一整张图。 */
	maxQueued: number;
}

interface WorkerJob extends IngestJob {
	id: number;
	keys: string[];
	derivedKeys: string[][];
}

interface WorkerEnv {
	dbName: string;
	tileStore: string;
	limits: IngestLimits;
}

interface WorkerReply {
	id: number;
	tiles: IngestedTile[] | null;
	error?: string;
}

/**
 * data URL → Blob，不经过 fetch（见文件头的 CSP 说明）。
 *
 * 会被 toString 拼进 Worker，所以只能引用 Worker 里也有的全局量：atob、Blob、Uint8Array、
 * decodeURIComponent。宿主交回的都是 base64 的 JPEG，非 base64 的按百分号编码的文本收下。
 */
export function decodeDataUrl(dataUrl: string): Blob {
	const comma = dataUrl.indexOf(",");
	if (!dataUrl.startsWith("data:") || comma < 0) throw new Error("not a data URL");
	const header = dataUrl.slice(5, comma);
	const base64 = header.toLowerCase().endsWith(";base64");
	const mime = header.slice(0, header.length - (base64 ? 7 : 0)).trim() || "text/plain";
	const payload = dataUrl.slice(comma + 1);
	if (!base64) return new Blob([decodeURIComponent(payload)], { type: mime });
	const binary = atob(payload);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return new Blob([bytes], { type: mime });
}

/**
 * Worker 里跑的一次摄入。会被 toString 拼进 Worker，所以只用 Worker 里也有的全局量、
 * 不引用模块内的任何名字（打包压缩后会改名，导致 Worker 里 ReferenceError）。
 * 数据库连接与 data URL 解码器均由调用方传入。
 */
async function ingestInWorker(
	job: WorkerJob,
	db: IDBDatabase | null,
	tileStore: string,
	limits: IngestLimits,
	decode: (dataUrl: string) => Blob,
): Promise<IngestedTile[]> {
	const source = decode(job.dataUrl);
	let bitmap: ImageBitmap | null = null;
	const encode = async (
		width: number,
		height: number,
		draw: (context: OffscreenCanvasRenderingContext2D) => void,
	) => {
		const canvas = new OffscreenCanvas(width, height);
		const context = canvas.getContext("2d");
		if (!context) throw new Error("2D context unavailable");
		context.imageSmoothingQuality = "high";
		draw(context);
		return canvas.convertToBlob({ type: "image/jpeg", quality: job.quality });
	};
	/**
	 * 解码源图。宿主在 125%/150% 这类小数缩放下出的是显示器倍率的图，可能比这一块需要的
	 * 还大；超过上限就在解码时缩下来，别让一张图顶穿 Worker 的内存。缩放后各块的裁切按
	 * 实际解码尺寸换算（见下面 sx/sy）。
	 */
	const decodeSource = async (): Promise<ImageBitmap> => {
		const expectedWidth = Math.max(1, Math.round(job.sourceRect.width * job.sourceRatio));
		const expectedHeight = Math.max(1, Math.round(job.sourceRect.height * job.sourceRatio));
		const pixels = expectedWidth * expectedHeight;
		if (pixels <= limits.maxSourcePixels) return createImageBitmap(source);
		const shrink = Math.sqrt(limits.maxSourcePixels / pixels);
		return createImageBitmap(source, {
			resizeWidth: Math.max(1, Math.floor(expectedWidth * shrink)),
			resizeHeight: Math.max(1, Math.floor(expectedHeight * shrink)),
			resizeQuality: "high",
		});
	};
	const results: IngestedTile[] = [];
	try {
		for (const tile of job.tiles) {
			const width = Math.max(1, Math.round(tile.rect.width * job.targetRatio));
			const height = Math.max(1, Math.round(tile.rect.height * job.targetRatio));
			if (width * height > limits.maxTilePixels) throw new Error("tile exceeds the pixel budget");
			const sourceWidth = Math.round(job.sourceRect.width * job.sourceRatio);
			const sourceHeight = Math.round(job.sourceRect.height * job.sourceRatio);
			const whole =
				tile.rect.x === job.sourceRect.x &&
				tile.rect.y === job.sourceRect.y &&
				tile.rect.width === job.sourceRect.width &&
				tile.rect.height === job.sourceRect.height;
			const resample = !whole || Math.abs(sourceWidth - width) > 1 || Math.abs(sourceHeight - height) > 1;
			if (resample || tile.derived.length > 0) bitmap ??= await decodeSource();
			const decoded = bitmap;
			// 裁切坐标按实际解码尺寸换算：源图被解码时缩过的话，scaleFactor 已经对不上像素了。
			const scaleX = decoded ? decoded.width / Math.max(1, job.sourceRect.width) : job.sourceRatio;
			const scaleY = decoded ? decoded.height / Math.max(1, job.sourceRect.height) : job.sourceRatio;
			const sx = (tile.rect.x - job.sourceRect.x) * scaleX;
			const sy = (tile.rect.y - job.sourceRect.y) * scaleY;
			const sw = tile.rect.width * scaleX;
			const sh = tile.rect.height * scaleY;
			// 源图就是这一块、尺寸也对（宿主取整差一两个像素不算）：原样收下，不重编码。
			let blob = source;
			if (resample && decoded) {
				blob = await encode(width, height, (context) => context.drawImage(decoded, sx, sy, sw, sh, 0, 0, width, height));
			}
			// 低倍层逐级往下缩（1 → 0.5 → 0.125），每级只从上一级取：源图只解一次，缩得也比一步到位干净。
			const derived: Blob[] = [];
			let from = decoded;
			let region = [sx, sy, sw, sh];
			let previous: ImageBitmap | null = null;
			try {
				for (const record of tile.derived) {
					if (!from) break;
					const dw = Math.max(1, Math.round(tile.rect.width * record.ratio));
					const dh = Math.max(1, Math.round(tile.rect.height * record.ratio));
					const small: ImageBitmap = await createImageBitmap(from, region[0], region[1], region[2], region[3], {
						resizeWidth: dw,
						resizeHeight: dh,
						resizeQuality: "high",
					});
					previous?.close();
					previous = small;
					derived.push(await encode(dw, dh, (context) => context.drawImage(small, 0, 0, dw, dh)));
					from = small;
					region = [0, 0, dw, dh];
				}
			} finally {
				previous?.close();
			}
			results.push({ blob, derived, persisted: false });
		}
	} finally {
		bitmap?.close();
	}
	if (db && db.objectStoreNames.contains(tileStore)) {
		let persisted = false;
		try {
			const tx = db.transaction(tileStore, "readwrite");
			const store = tx.objectStore(tileStore);
			job.tiles.forEach((tile, position) => {
				const result = results[position];
				store.put({ ...tile.record, blob: result.blob }, job.keys[position]);
				tile.derived.forEach((record, level) => {
					const pixels = result.derived[level];
					if (pixels) store.put({ ...record, blob: pixels }, job.derivedKeys[position][level]);
				});
			});
			persisted = await new Promise<boolean>((resolve) => {
				tx.oncomplete = () => resolve(true);
				tx.onerror = () => resolve(false);
				tx.onabort = () => resolve(false);
			});
		} catch (error) {
			persisted = false;
		}
		for (const result of results) result.persisted = persisted;
	}
	return results;
}

/** Worker 内的连接：不带版本号打开（跟随页面建好的版本），页面要升级时先让路。 */
function workerBody(env: WorkerEnv): string {
	return `const decodeDataUrl = ${decodeDataUrl.toString()};
const ingestInWorker = ${ingestInWorker.toString()};
const env = ${JSON.stringify(env)};
let dbPromise = null;
const openDb = () => {
	if (dbPromise) return dbPromise;
	dbPromise = new Promise((resolve) => {
		try {
			const request = indexedDB.open(env.dbName);
			request.onupgradeneeded = () => request.transaction && request.transaction.abort();
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => {
					db.close();
					dbPromise = null;
				};
				resolve(db);
			};
			request.onerror = () => {
				dbPromise = null;
				resolve(null);
			};
		} catch (error) {
			dbPromise = null;
			resolve(null);
		}
	});
	return dbPromise;
};
const MAX_CONCURRENT = 2;
let active = 0;
const queue = [];
const drain = () => {
	while (active < MAX_CONCURRENT && queue.length > 0) {
		const job = queue.shift();
		active += 1;
		openDb()
			.then((db) => ingestInWorker(job, db, env.tileStore, env.limits, decodeDataUrl))
			.then(
				(tiles) => self.postMessage({ id: job.id, tiles }),
				(error) => self.postMessage({ id: job.id, tiles: null, error: String(error && error.message || error) }),
			)
			.then(() => {
				active -= 1;
				drain();
			});
	}
};
self.onmessage = (event) => {
	// 排队的每一份都攥着一整张 data URL：超过上限就直接退回，调度器按失败退避重试。
	if (queue.length >= env.limits.maxQueued) {
		self.postMessage({ id: event.data.id, tiles: null, error: "ingest queue full" });
		return;
	}
	queue.push(event.data);
	drain();
};`;
}

/** 摄入 Worker 的资源上限；与分块网格的像素预算同源，改了那边要一起看。 */
const INGEST_LIMITS: IngestLimits = {
	maxTilePixels: CAPTURE_PIXEL_BUDGET,
	maxSourcePixels: CAPTURE_PIXEL_BUDGET * 2,
	maxQueued: 8,
};

/**
 * 起一个摄入 Worker。插件经模块联邦加载，Worker 入口的产物路径不由插件决定，所以用
 * 内联源码 + Blob URL（与页面同源，任何加载方式下都起得来）。
 *
 * 起不了 Worker 的环境（不该出现在 Electron 里）退回主线程：只把 data URL 转成 Blob
 * 原样收下，不缩放、不派生低倍层——显示照样对，只是多占点内存。
 */
export function createIngest(): IngestService {
	let worker: Worker | null | undefined;
	let disposed = false;
	let nextId = 0;
	const pending = new Map<number, { resolve(tiles: IngestedTile[]): void; reject(error: Error): void }>();

	const start = (): Worker | null => {
		if (worker !== undefined || disposed) return worker ?? null;
		worker = null;
		if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return worker;
		const url = URL.createObjectURL(
			new Blob(
				[workerBody({ dbName: RASTER_DB_NAME, tileStore: TILE_STORE, limits: INGEST_LIMITS })],
				{ type: "text/javascript" },
			),
		);
		try {
			const created = new Worker(url);
			created.onmessage = (event: MessageEvent<WorkerReply>) => {
				const reply = pending.get(event.data.id);
				pending.delete(event.data.id);
				if (!reply) return;
				if (event.data.tiles) reply.resolve(event.data.tiles);
				else reply.reject(new Error(event.data.error ?? "ingest failed"));
			};
			// Worker 整个挂了：在途的全部按失败交回，之后改走主线程。
			created.onerror = () => {
				worker = null;
				created.terminate();
				for (const reply of pending.values()) reply.reject(new Error("ingest worker crashed"));
				pending.clear();
			};
			worker = created;
		} catch {
			worker = null;
		} finally {
			URL.revokeObjectURL(url);
		}
		return worker;
	};

	const ingest = (job: IngestJob): Promise<IngestedTile[]> => {
		if (disposed) return Promise.reject(new Error("ingest disposed"));
		const target = start();
		if (!target) return ingestOnMainThread(job);
		const id = nextId++;
		const message: WorkerJob = {
			...job,
			id,
			keys: job.tiles.map((tile) => tileKeyOf(job.cacheKey, tile.record.frameId, tile.record.ratio, tile.record.index)),
			derivedKeys: job.tiles.map((tile) =>
				tile.derived.map((record) => tileKeyOf(job.cacheKey, record.frameId, record.ratio, record.index)),
			),
		};
		return new Promise((resolve, reject) => {
			pending.set(id, { resolve, reject });
			target.postMessage(message);
		});
	};
	const dispose = (): void => {
		disposed = true;
		// 终止 Worker 也就关掉了它开着的数据库连接：不然下一次升级库要被它挡住。
		worker?.terminate();
		worker = null;
		for (const reply of pending.values()) reply.reject(new Error("ingest disposed"));
		pending.clear();
	};
	return Object.assign(ingest, { dispose });
}

async function ingestOnMainThread(job: IngestJob): Promise<IngestedTile[]> {
	if (job.tiles.length !== 1) throw new Error("tile cropping needs a worker");
	// 与 Worker 同一条路：CSP 不放行 data:，不能 fetch。
	const blob = decodeDataUrl(job.dataUrl);
	const persisted = await saveTiles(job.cacheKey, [{ ...job.tiles[0].record, blob }]);
	return [{ blob, derived: [], persisted }];
}
