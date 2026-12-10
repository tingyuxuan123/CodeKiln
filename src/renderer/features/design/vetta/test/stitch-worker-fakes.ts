import { vi } from "vitest";

/**
 * 交付拼接 Worker 的测试替身。delivery-stitch 只经由 `new Worker(blobUrl)` 与 postMessage
 * 跟 Worker 打交道，所以边界放在 Worker 构造函数上：把它拼出来的真实 Worker 源码跑起来，
 * 只把浏览器的像素 API（createImageBitmap、OffscreenCanvas、FileReader）换成记账的假货。
 *
 * 沙箱里**不给 fetch**：Worker 不能拿 data URL 去 fetch（CSP 的 connect-src 不放 data:），
 * 实现要是退回去用 fetch，这里会直接 ReferenceError。
 */
export interface StitchProbe {
	/** 起过几个 Worker。 */
	workers: number;
	/** 还没终止的 Worker 数。 */
	live: number;
	/** 每次解码：源图内容（data URL 解出来的那段文本）、裁哪一片（源图物理像素）、缩到多大（没缩为 null）。 */
	decoded: { source: string; crop: number[]; resize: number[] | null }[];
	/** 每张拼接画布：尺寸、每块画到哪一行、按什么格式编码。 */
	canvases: { width: number; height: number; drawnAt: number[]; encoded: { type: string; quality?: number } | null }[];
}

/** Blob 的文本：happy-dom 的 Blob 未必有 text()，退回 FileReader。 */
async function textOf(blob: Blob): Promise<string> {
	if (typeof blob.text === "function") return blob.text();
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(new Error("blob read failed"));
		reader.readAsText(blob);
	});
}

/** 测试里的 data URL：内容就是那段标记文本，Worker 解出来的 Blob 读回去能认出是哪一块。 */
export function imageDataUrlOf(marker: string): string {
	return `data:image/png;base64,${btoa(marker)}`;
}

class FakeFileReader {
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	result: string | ArrayBuffer | null = null;

	readAsDataURL(blob: Blob): void {
		void blob.arrayBuffer().then((buffer) => {
			const bytes = new Uint8Array(buffer);
			let binary = "";
			for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index] as number);
			this.result = `data:${blob.type};base64,${btoa(binary)}`;
			this.onload?.();
		}, () => this.onerror?.());
	}

	readAsText(blob: Blob): void {
		void textOf(blob).then(
			(text) => {
				this.result = text;
				this.onload?.();
			},
			() => this.onerror?.(),
		);
	}
}

export function installStitchWorker(options: { worker?: boolean } = {}): StitchProbe {
	const probe: StitchProbe = { workers: 0, live: 0, decoded: [], canvases: [] };
	const sources = new Map<string, Blob>();
	let nextUrl = 0;
	vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
		const url = `blob:stitch-worker-${nextUrl++}`;
		sources.set(url, blob as Blob);
		return url;
	});
	vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

	const createImageBitmap = async (
		blob: Blob,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		options: { resizeWidth?: number; resizeHeight?: number },
	) => {
		const resize = options.resizeWidth === undefined ? null : [options.resizeWidth, options.resizeHeight ?? 0];
		probe.decoded.push({ source: await textOf(blob), crop: [sx, sy, sw, sh], resize });
		return { close: () => undefined };
	};
	class FakeOffscreenCanvas {
		readonly record: StitchProbe["canvases"][number];
		constructor(
			readonly width: number,
			readonly height: number,
		) {
			this.record = { width, height, drawnAt: [], encoded: null };
			probe.canvases.push(this.record);
		}
		getContext(): unknown {
			const drawnAt = this.record.drawnAt;
			return { fillStyle: "", fillRect: () => undefined, drawImage: (_bitmap: unknown, _x: number, y: number) => drawnAt.push(y) };
		}
		async convertToBlob(options: { type: string; quality?: number }): Promise<Blob> {
			this.record.encoded = options;
			return new Blob([`${this.width}x${this.height}`], { type: options.type });
		}
	}

	class SandboxWorker {
		onmessage: ((event: { data: unknown }) => void) | null = null;
		onerror: (() => void) | null = null;
		private readonly self: { onmessage: ((event: { data: unknown }) => void) | null; postMessage(data: unknown): void };
		private readonly booted: Promise<void>;
		private terminated = false;

		constructor(url: string) {
			probe.workers += 1;
			probe.live += 1;
			this.self = {
				onmessage: null,
				postMessage: (data) =>
					setTimeout(() => {
						if (!this.terminated) this.onmessage?.({ data: structuredClone(data) });
					}, 0),
			};
			const blob = sources.get(url);
			if (!blob) throw new Error(`unknown worker url ${url}`);
			this.booted = blob.text().then((source) => {
				new Function("self", "createImageBitmap", "OffscreenCanvas", "FileReader", source)(
					this.self,
					createImageBitmap,
					FakeOffscreenCanvas,
					FakeFileReader,
				);
			});
		}

		postMessage(data: unknown): void {
			const copy = structuredClone(data);
			void this.booted.then(() => this.self.onmessage?.({ data: copy }));
		}

		terminate(): void {
			if (!this.terminated) probe.live -= 1;
			this.terminated = true;
		}
	}
	// worker: false 模拟起不了 Worker 的环境：delivery-stitch 应退回页面线程上同一份代码。
	vi.stubGlobal("Worker", options.worker === false ? undefined : SandboxWorker);
	vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
	vi.stubGlobal("FileReader", FakeFileReader);
	// 页面线程上跑同一份代码时用的是全局的 createImageBitmap（happy-dom 的只认自家的 Blob）。
	vi.stubGlobal("createImageBitmap", createImageBitmap);
	return probe;
}
