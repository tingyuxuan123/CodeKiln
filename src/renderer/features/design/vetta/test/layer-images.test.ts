import { moonvyFrame } from "@shared/design/moonvyLayers";
import { describe, expect, it } from "vitest";
import {
	acceptsPatch,
	duplicateLayers,
	inspectLayerSource,
	parseLayers,
	pasteLayers,
	patchLayer,
	patchLayers,
	replaceLayerImage,
} from "../src/vetd/layer-source";

const asset = `assets/image-${"c".repeat(64)}-2.png`;
const box = `position:'absolute',left:16,top:23,width:90,height:30`;
const frame = (body: string) => `import image0 from '../assets/moonvy-1.png';
export default () => <div style={{position:'relative',width:400,height:240}}>${body}</div>`;
const img = `<img alt="same image0" src={image0} style={{${box},objectFit:'contain'}} />`;
const inner = `position:'absolute',left:-16,top:-23,width:400,height:240,maxWidth:'none'`;
const crop = (style = inner) =>
	`<div style={{${box},overflow:'hidden'}}><img alt="old" src={image0} style={{${style}}} /></div>`;

describe("本地图片替换", () => {
	it("直接图片只替换选中的 src，复用目标资产的别名，不动其他引用或样式", () => {
		const source = `import hero from '../${asset}';\n${frame(img + img)}`;
		const next = replaceLayerImage(source, 1, asset)!;
		expect(next).toBe(source.replace(img + img, img + img.replace("{image0}", "{hero}")));
		expect(replaceLayerImage(next, 1, asset)).toBe(next);
		expect(parseLayers(next)[1]).not.toHaveProperty("crop");
	});

	it("月维原图裁剪改图后贴合外框，保留同源相邻图层、原素材和原始框坐标", () => {
		const { source } = moonvyFrame({
			title: "月维",
			width: 400,
			height: 240,
			original: "moonvy-1.png",
			slices: new Map(),
			genome: {
				pages: [16, 120].map((x) => ({ type: "layer", _psKind: "pixel", rect: { x, y: 23, w: 90, h: 30 } })),
			},
		});
		expect(inspectLayerSource(source).layers[0]).toMatchObject({ kind: "image", crop: true });
		const next = replaceLayerImage(source, 0, asset)!;
		expect(next).toContain(`import image1 from "../${asset}";`);
		expect(next).toContain('import image0 from "../assets/moonvy-1.png";');
		expect(next).toContain(
			'<img src={image1} alt="" style={{"position":"absolute","left":0,"top":0,"width":"100%","height":"100%","maxWidth":"none","objectFit":"cover"}}',
		);
		expect(next).toContain(source.split("\n").find((line) => line.includes('"left":120'))!);
		expect(inspectLayerSource(next)).toMatchObject({
			structural: true,
			layers: [
				{
					crop: true,
					style: { left: 16, top: 23, width: 90, height: 30, overflow: "hidden", objectFit: "cover" },
				},
				{ crop: true, style: { left: 120 } },
			],
		});
		expect(replaceLayerImage(next, 0, asset)).toBe(next);
	});

	it("拒绝非白名单素材、错位、非图层、动态内图和含多张图的包裹层", () => {
		for (const bad of [
			"assets/a.png",
			"../assets/moonvy-1.png",
			"https://example.com/x.png",
			"assets/moonvy-x.svg",
		]) {
			expect(replaceLayerImage(frame(img), 0, bad)).toBeNull();
		}
		for (const index of [NaN, -1, 0.5, 1]) expect(replaceLayerImage(frame(img), index, asset)).toBeNull();
		for (const body of [
			`<div style={{${box}}} />`,
			`<div style={{${box},overflow:'hidden'}}>${img}${img}</div>`,
			crop().replace("{image0}", "{resolveUrl()}"),
			crop().replace("{image0}", "{missing}"),
			crop("width:400,height:240"),
			crop(`${inner},...style`),
			crop(`${inner},transform:'translateX(12px)'`),
			img.replace("alt=", 'srcSet="other.png 2x" alt='),
		])
			expect(replaceLayerImage(frame(body), 0, asset), body).toBeNull();
	});
});

describe("裁剪图片属性", () => {
	it("不把变量、远程导入、类型或同名函数绑定当作可改写的本地静态图片", () => {
		const patch = { style: { objectFit: "fill" } };
		for (const body of [img, crop()]) {
			const trusted = frame(body);
			for (const source of [
				trusted.replace("import image0 from '../assets/moonvy-1.png';", "const image0 = getImage();"),
				trusted.replace("../assets/moonvy-1.png", "https://example.com/image.png"),
				trusted.replace("import image0", "import type image0"),
				trusted.replace("() => ", "(function image0() { return ") + "; })",
				trusted.replace("{image0}", "'https://example.com/external.png'"),
			]) {
				expect(parseLayers(source).some((item) => item.kind === "image"), source).toBe(false);
				expect(patchLayer(source, 0, patch)).toBeNull();
			}
			expect(patchLayer(trusted, 0, patch)).not.toBeNull();
		}
	});

	it("缩放只改外框；切换适配模式才归零内图偏移，连同外框其他属性原子写回", () => {
		const source = frame(crop() + img);
		const resized = patchLayer(source, 0, { style: { width: 120, height: 42, overflow: "visible" } })!;
		expect(resized).toBe(
			source.replace("width:90,height:30,overflow:'hidden'", 'width:120,height:42,overflow:"visible"'),
		);
		expect(parseLayers(resized)[0]).toMatchObject({ kind: "image", crop: true });
		const next = patchLayers(resized, [
			{ index: 0, patch: { style: { left: 7, opacity: 0.8, objectFit: "contain" } } },
			{ index: 1, patch: { style: { objectFit: "fill" } } },
		])!;
		expect(next).toContain(`left:7,top:23,width:120,height:42,overflow:"visible","opacity":0.8}}><img alt="old"`);
		expect(next).toContain(`left:0,top:0,width:"100%",height:"100%",maxWidth:'none',"objectFit":"contain"`);
		expect(parseLayers(next)).toMatchObject([
			{ crop: true, style: { objectFit: "contain" } },
			{ style: { objectFit: "fill" } },
		]);
		expect(patchLayer(next, 0, { style: { objectFit: "contain" } })).toBe(next);
		expect(parseLayers(duplicateLayers(next, [0])!)[2]).toMatchObject({
			crop: true,
			style: { left: 23, objectFit: "contain" },
		});
		expect(parseLayers(pasteLayers(frame(""), next, [0])!)[0].crop).toBe(true);
	});

	it("已有内图 objectFit 作为图层属性透出，即使选中相同模式也转为随框适配", () => {
		const source = frame(crop(`${inner},objectFit:'contain'`));
		expect(parseLayers(source)[0].style.objectFit).toBe("contain");
		for (const next of [
			patchLayer(source, 0, { style: { objectFit: "contain" } }),
			replaceLayerImage(source, 0, asset),
		]) {
			expect(next).toContain(`left:0,top:0,width:"100%",height:"100%",maxWidth:'none',objectFit:'contain'`);
		}
	});

	it("不向形状或无法确认几何的内图写入 objectFit；批量任一失败即拒绝整批", () => {
		for (const body of [
			`<div style={{${box}}} />`,
			crop("width:400,height:240"),
			crop(`${inner},transform:'scale(2)'`),
			crop().replace("src={image0}", ""),
			crop().replace("alt=", 'srcSet="other.png 2x" alt='),
		]) {
			const source = frame(img + body);
			const patch = { style: { objectFit: "cover" } };
			expect(acceptsPatch(parseLayers(source)[1], patch)).toBe(false);
			expect(
				patchLayers(source, [
					{ index: 0, patch },
					{ index: 1, patch },
				]),
			).toBeNull();
		}
	});

	it("填充模式仅允许 100%，内图裁切位置与外框调色可同时写回", () => {
		const source = frame(crop());
		expect(patchLayer(source, 0, { style: { width: "100%" } })).toContain('width:"100%"');
		expect(patchLayer(source, 0, { style: { width: "99%" } })).toBeNull();
		const style = { objectFit: "cover", objectPosition: "65% 25%", filter: "blur(2px) brightness(150%)" };
		const edited = patchLayer(source, 0, { style })!;
		expect(edited.split("<img")[1]).toContain('"objectPosition":"65% 25%"');
		expect(edited.split("<img")[0]).toContain('"filter":"blur(2px) brightness(150%)"');
		expect(parseLayers(edited)[0]).toMatchObject({ crop: true, style });
		for (const body of [
			crop(`${inner},filter:'url(test)'`),
			crop(`${inner},mixBlendMode:'unsafe'`),
			crop(`${inner},backdropFilter:'blur(300px)'`),
			crop(`${inner},objectFit:'inherit'`),
			`<div style={{${box}}}><span style={{width:'99%'}}>Hi</span></div>`,
		])
			expect(pasteLayers(frame(""), frame(body), [0]), body).toBeNull();
	});
});
