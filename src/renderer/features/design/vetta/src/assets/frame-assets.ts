import { sniffImageMime } from "@shared/imageSniff";
import { bytesToBase64 } from "../mockup/binary";
import type { VetdFrameEntry } from "../vetd/manifest-types";

export const MAX_FRAME_ASSET_BYTES = 10 * 1024 * 1024;
const extensions: Readonly<Record<string, string>> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
};
export const FRAME_ASSET_ACCEPT = Object.keys(extensions).join(",");

export type FrameAssetTarget = {
	dir: string;
	frame: Pick<VetdFrameEntry, "id" | "file" | "width" | "height">;
};

export function buildFrameAssetPrompt({ dir, frame }: FrameAssetTarget, locale: string, asset?: string): string {
	const source = JSON.stringify(`${dir}/${frame.file}`);
	const id = JSON.stringify(frame.id);
	const size = `${frame.width}×${frame.height}`;
	if (locale.toLowerCase().startsWith("zh")) {
		return asset
			? [
				`用我上传的图片 ${JSON.stringify(`${dir}/${asset}`)} 为画框 ${source}（${size}）补素材。`,
				"用包内相对路径导入为独立可替换的图片，只调整对应图位，保留原布局、主题、文字和按钮。若还没有唯一明确的图位，先问我放在哪里。不要搜图、另行生图或把本地图发送给图片服务。修改后只验证这个画框。",
			].join("\n")
			: [
				`请为画框 ${source}（${size}）补齐确实需要的图片素材。确认打开的是该设计，再用 vetd_screenshot 截取 frame ${id} 并查看渲染图和相关源码。只改这个画框的素材位，不改其他画框或项目源码。`,
				"自行判断哪些图位值得补，以及位置、用途、比例、主体和文字留白。能用现有素材就复用；需要真实图片时用 vetd_assets 找图并保留署名。现有素材、留白或矢量更合适时，不必加图。",
				"如果 generate_image 当前可用，且这个图位需要原创场景、背景或插画，可以直接调用生图，无需另行询问。不可用时不要尝试调用；找不到合适素材就说明缺什么。不要自动重试。把选定或生成的图片文件存入这份设计的 assets/ 并作为可替换的图片引用，保留文字、按钮和排版。修改后验证这个画框并说明补了什么。",
			].join("\n");
	}
	return asset
		? [
			`Fill an image slot in ${source} (${size}) with the image I uploaded: ${JSON.stringify(`${dir}/${asset}`)}.`,
			"Import it with a relative path as a replaceable image. Change only the intended slot and preserve the layout, theme, text and controls. If the slot isn't clear, ask me first. Do not generate or download any other image or send my upload to an image service. Verify the target frame after the edit.",
		].join("\n")
		: [
			`Fill genuinely missing image assets in ${source} (${size}). Confirm the correct design is open, then capture frame ${id} with vetd_screenshot and inspect it and the related source. Change image slots in only this frame, not other frames or production code.`,
			"Choose the slots and the source yourself. Consider placement, purpose, display ratio, subject position and space for text. Reuse suitable assets or use vetd_assets for authentic images and keep the credits. Leave the design alone if existing assets, whitespace or vectors are better.",
			"If generate_image is currently available and a needed slot calls for an original scene, background or illustration, use it directly without a separate confirmation. If unavailable, don't try to call it; report what is missing if no suitable image is available. Never retry automatically. Save the selected or generated image file under this design's assets/ as a replaceable reference, keeping layout, text and controls editable. Verify the changed frame and report what you added.",
		].join("\n");
}

export async function importFrameAsset(
	file: Pick<File, "name" | "size" | "arrayBuffer">,
	isCurrent: () => boolean,
	write: (relative: string, base64: string) => Promise<boolean | "conflict">,
): Promise<string | null> {
	if (!isCurrent()) return null;
	if (file.size <= 0 || file.size > MAX_FRAME_ASSET_BYTES) throw new Error("Image file exceeds the size limit or is empty");
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!isCurrent()) return null;
	const mime = sniffImageMime(bytes);
	const ext = mime ? extensions[mime] : undefined;
	if (!ext) throw new Error("Only PNG, JPEG, WebP and GIF images are supported");
	// Stable across renames and retries. The host also compares bytes: users can edit assets in place.
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	if (!isCurrent()) return null;
	const hash = Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
	const base64 = bytesToBase64(bytes);
	for (let i = 1; i <= 8; i++) {
		const relative = `assets/image-${hash}${i === 1 ? "" : `-${i}`}.${ext}`;
		const result = await write(relative, base64);
		if (!isCurrent() || !result) return null;
		if (result === true) return relative;
	}
	throw new Error("Too many conflicting image files");
}
