import { expect, it, vi } from "vitest";
import { buildFrameAssetPrompt, importFrameAsset, MAX_FRAME_ASSET_BYTES } from "../src/assets/frame-assets";

const target = {
	dir: "designs/coffee.vetd",
	frame: { id: "index", file: "frames/index.tsx", width: 1440, height: 900 },
};
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const selectedPng = () => new File([Uint8Array.from(atob(PNG), (char) => char.charCodeAt(0))], "店铺 Hero.jpg");

it("补素材仅限指定画框，有必要时用当前可用的工具直接生成并落入 assets/", () => {
	const prompt = buildFrameAssetPrompt(target, "zh");
	expect(prompt).toContain("designs/coffee.vetd/frames/index.tsx");
	expect(prompt).toContain("1440×900");
	expect(prompt).toContain("主体");
	expect(prompt).toContain("留白");
	expect(prompt).toContain("如果 generate_image 当前可用");
	expect(prompt).toContain("无需另行询问");
	expect(prompt).toContain("不可用时不要尝试调用");
	expect(prompt).toContain("assets/");
	expect(prompt).not.toContain("请我选来源再动手");
});

it("英文界面也允许按需直接生成，不把补素材当整稿重做", () => {
	const prompt = buildFrameAssetPrompt(target, "en");
	expect(prompt).toContain("If generate_image is currently available");
	expect(prompt).toContain("without a separate confirmation");
	expect(prompt).toContain("only this frame");
});

it("采用用户的图片时，使用包内路径并限定局部替换", () => {
	const prompt = buildFrameAssetPrompt(target, "en", "assets/hero.png");
	expect(prompt).toContain("assets/hero.png");
	expect(prompt).toContain("designs/coffee.vetd/frames/index.tsx");
	expect(prompt).toContain("replaceable");
	expect(prompt).toContain("Do not generate or download");
});

it("把原始图片字节写到原设计包的独立素材文件，不信任原扩展名", async () => {
	const write = vi.fn(async () => true);
	const asset = await importFrameAsset(selectedPng(), () => true, write);
	expect(asset).toMatch(/^assets\/image-[0-9a-f]{64}\.png$/);
	expect(write).toHaveBeenCalledExactlyOnceWith(asset, PNG);
});

it("同一图片改名后仍复用素材路径，不同内容不会共用", async () => {
	const write = async () => true;
	const original = selectedPng();
	const path = await importFrameAsset(original, () => true, write);
	const renamed = new File([await original.arrayBuffer()], "different.png");
	expect(await importFrameAsset(renamed, () => true, write)).toBe(path);
	const changed = new File([await original.arrayBuffer(), "v2"], original.name);
	expect(await importFrameAsset(changed, () => true, write)).not.toBe(path);
});

it("哈希路径已被手工替换时，使用新路径并在重试时找到该副本", async () => {
	const file = selectedPng();
	let original: string | undefined;
	const write = async (rel: string) => {
		original ??= rel;
		return rel === original ? "conflict" as const : true;
	};
	const copy = await importFrameAsset(file, () => true, write);
	expect(copy).not.toBe(original);
	expect(copy).toMatch(/\.png$/);
	expect(await importFrameAsset(file, () => true, write)).toBe(copy);
});

it("拒绝换了后缀的非位图；超限时在分配缓冲区前停止", async () => {
	const write = vi.fn();
	const oversized = { name: "hero.png", size: MAX_FRAME_ASSET_BYTES + 1, arrayBuffer: vi.fn() };
	await expect(importFrameAsset(oversized, () => true, write)).rejects.toThrow();
	expect(oversized.arrayBuffer).not.toHaveBeenCalled();
	await expect(importFrameAsset(new File(["<svg></svg>"], "hero.png"), () => true, write)).rejects.toThrow();
	expect(write).not.toHaveBeenCalled();
});

it("读取期间切换画布，不向旧包或新包写素材", async () => {
	const write = vi.fn();
	const file = selectedPng();
	let current = true;
	const delayed = { name: file.name, size: file.size, arrayBuffer: async () => {
		current = false;
		return file.arrayBuffer();
	} };
	await expect(importFrameAsset(delayed, () => current, write)).resolves.toBeNull();
	expect(write).not.toHaveBeenCalled();
});
