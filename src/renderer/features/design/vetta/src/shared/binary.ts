/**
 * 图片 data URL 的头部解析：不解码整张图就能拿到像素尺寸。
 *
 * 离屏截图交回的 PNG / JPEG 动辄几十兆像素，为了填 FullFrameImage 的 pixelWidth /
 * pixelHeight 去 loadImage 一次，等于把整张 RGBA 位图解进内存（30MP ≈ 120MB）。PNG 的
 * IHDR 与前 64KB 里的 JPEG SOF 段就够用；解析不出来时返回 null，调用方再退回解码。
 */

/** data URL 逗号之后的 base64 载荷；没有逗号就当作整串都是载荷。 */
export function dataUrlBase64Payload(dataUrl: string): string {
	const comma = dataUrl.indexOf(",");
	return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

/** 只解载荷开头的若干字符：够读文件头，不必为了一张大图解整串 base64。 */
function headBytes(payload: string, chars: number): Uint8Array {
	const binary = atob(payload.slice(0, chars));
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return bytes;
}

export function probeImageDimensionsFromDataUrl(dataUrl: string): { width: number; height: number } | null {
	const payload = dataUrlBase64Payload(dataUrl);
	if (payload.length < 32) return null;
	// PNG IHDR 在前 24 字节里（32 个 base64 字符）。
	if (dataUrl.startsWith("data:image/png")) {
		const head = headBytes(payload, 36);
		if (head.length >= 24 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
			const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
			const width = view.getUint32(16, false);
			const height = view.getUint32(20, false);
			if (width > 0 && height > 0) return { width, height };
		}
		return null;
	}
	// JPEG 的 SOF0/SOF2 段几乎总在前 64KB 的文件头里。
	if (dataUrl.startsWith("data:image/jpeg") || dataUrl.startsWith("data:image/jpg")) {
		const maxChars = Math.min(payload.length, 87_384); // ~64KB 原始字节，按 4 对齐
		const aligned = maxChars - (maxChars % 4);
		if (aligned < 16) return null;
		const head = headBytes(payload, aligned);
		if (head.length < 4 || head[0] !== 0xff || head[1] !== 0xd8) return null;
		let offset = 2;
		while (offset + 4 < head.length) {
			if (head[offset] !== 0xff) break;
			const marker = head[offset + 1] as number;
			offset += 2;
			if (marker === 0xd9 || marker === 0xda) break;
			if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
			if (offset + 2 > head.length) break;
			const segLen = ((head[offset] as number) << 8) | (head[offset + 1] as number);
			if (
				(marker >= 0xc0 && marker <= 0xc3) ||
				(marker >= 0xc5 && marker <= 0xc7) ||
				(marker >= 0xc9 && marker <= 0xcb) ||
				(marker >= 0xcd && marker <= 0xcf)
			) {
				if (offset + 7 <= head.length) {
					const height = ((head[offset + 3] as number) << 8) | (head[offset + 4] as number);
					const width = ((head[offset + 5] as number) << 8) | (head[offset + 6] as number);
					if (width > 0 && height > 0) return { width, height };
				}
				break;
			}
			offset += segLen;
		}
	}
	return null;
}
