import type { EditableLayer, LayerFrame, LayerStyle } from "./layer-source";
import { validStyle } from "./layer-style";

export type LayerSpec = {
	kind: "rect" | "ellipse" | "text" | "line" | "image";
	left: number;
	top: number;
	width: number;
	height: number;
	text?: string;
	asset?: string;
	textSizing?: "hug" | "wrap";
};

type Node = LayerFrame["layers"][number];
type Element = Node["element"];
type Edit = { start: number; end: number; value: string };
type ImageRef = { start: number; end: number; asset: string };
type Structure = LayerFrame & { refs: ImageRef[][]; eol: string };

// 已导入位图的包内标识，不接受 src、URL、子目录、查询参数或可执行资源。
const ASSET =
	/^assets\/(?:image-[a-f0-9]{64}(?:-[2-8])?\.(?:png|jpg|webp|gif)|(?:moonvy|original|slice)-[a-zA-Z0-9_-]{1,150}\.(?:png|jpe?g|webp|gif|avif))$/;
const MAX_Z = 2147483647;

export function centeredOrigin(value: string | number): boolean {
	return typeof value === "string" && /^(?:center|50%)(?:\s+(?:center|50%))?$/.test(value.trim());
}

// 保持单行字面量，不能让文本拼成 JSX 或改变后续月维图层行号。
export function literal(value: string | number): string {
	return JSON.stringify(value)
		.replaceAll("<", "\\u003c")
		.replaceAll("\u2028", "\\u2028")
		.replaceAll("\u2029", "\\u2029");
}

export function z(layer: Pick<EditableLayer, "style">): number {
	const value = layer.style.zIndex;
	if (value === undefined || value === "auto") return 0;
	if (typeof value === "string" && !/^[+-]?\d+$/.test(value.trim())) return NaN;
	return Number(value);
}

/** 从底到顶。排序只作用于副本；保留原始 DOM 下标，用于选择和锁定。 */
export function layerOrder(layers: readonly EditableLayer[]): EditableLayer[] {
	return [...layers].sort((a, b) => z(a) - z(b) || a.index - b.index);
}

/** srcSet 可能覆盖 src，不能确定当前显示的图。结构操作还要核对标识符的本地 import。 */
export function imageSource(element: Element) {
	const { attributes } = element.openingElement;
	if (attributes.some((a) => a.type === "JSXAttribute" && String(a.name.name).toLowerCase() === "srcset"))
		return null;
	const src = attributes.find((a) => a.type === "JSXAttribute" && a.name.name === "src");
	if (src?.type !== "JSXAttribute") return null;
	const expr = src.value?.type === "JSXExpressionContainer" ? src.value.expression : src.value;
	return expr?.type === "Identifier" || (expr?.type === "StringLiteral" && expr.value) ? expr : null;
}

function images(element: Element, assets: Map<string, string>, refs: ImageRef[]): boolean {
	const { name } = element.openingElement;
	if (name.type !== "JSXIdentifier" || !["div", "img", "span"].includes(name.name)) return false;
	if (name.name === "img") {
		const id = imageSource(element);
		if (id?.type !== "Identifier") return false;
		const asset = assets.get(id.name);
		if (!asset) return false;
		refs.push({ start: id.start!, end: id.end!, asset });
	}
	return element.children.every((child) => child.type !== "JSXElement" || images(child, assets, refs));
}

/** A JSX identifier alone is not proof of an imported bitmap. Resolve once for both edit paths. */
export function imageBindings(file: ReturnType<typeof import("@babel/parser").parse>): Map<string, string> {
	const assets = new Map<string, string>();
	for (const statement of file.program.body) {
		if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || statement.attributes?.length)
			continue;
		const path = statement.source.value;
		if (!path.startsWith("../") || !ASSET.test(path.slice(3))) continue;
		for (const specifier of statement.specifiers) {
			if (specifier.type === "ImportDefaultSpecifier") assets.set(specifier.local.name, path.slice(3));
		}
	}
	// 无参、仅 return 的函数体仍可能有一个局部绑定：具名函数表达式自身。
	const fn = file.program.body.find((stmt) => stmt.type === "ExportDefaultDeclaration")?.declaration;
	if (fn?.type === "FunctionExpression" && fn.id) assets.delete(fn.id.name);
	return assets;
}

/** 普通补丁可以跳过静态占位节点；结构操作必须对每个 DOM 槽位都有唯一的 AST 对应。 */
export function asStructure(frame: LayerFrame | null): Structure | null {
	if (!frame || frame.layers.length !== frame.count) return null;
	const refs: ImageRef[][] = [];
	for (const { element, layer } of frame.layers) {
		const order = z(layer);
		const found: ImageRef[] = [];
		if (!Number.isInteger(order) || Math.abs(order) > MAX_Z || !images(element, frame.assets, found)) return null;
		refs.push(found);
	}
	return { ...frame, refs, eol: frame.source.includes("\r\n") ? "\r\n" : "\n" };
}

// 全部区间均基于同一次解析。一次拼接保留帧元数据、注释和未改动的 JSX。
function rewrite(source: string, edits: Edit[], start = 0, end = source.length): string {
	let result = "";
	for (const edit of edits.sort((a, b) => a.start - b.start)) {
		result += source.slice(start, edit.start) + edit.value;
		start = edit.end;
	}
	return result + source.slice(start, end);
}

function selected(frame: Structure, indices: readonly number[]): Node[] | null {
	if (!Array.isArray(indices) || !indices.length || indices.length > frame.count) return null;
	const set = new Set(indices);
	if (set.size !== indices.length) return null;
	for (const i of set) if (!Number.isInteger(i) || !frame.layers[i]) return null;
	return frame.layers.filter((node) => set.has(node.layer.index));
}

export function remove(frame: Structure, indices: readonly number[]): string | null {
	const targets = selected(frame, indices);
	if (!targets) return null;
	const { source } = frame;
	const edits = targets.map(({ element }) => {
		let start = element.start!;
		let end = element.end!;
		// 仅在该 JSX 独占整行时连同缩进和结尾换行一起删除。
		const before = source.lastIndexOf("\n", start - 1) + 1;
		const after = source.indexOf("\n", end);
		if (after >= 0 && !source.slice(before, start).trim() && !source.slice(end, after).trim()) {
			start = before;
			end = after + 1;
		}
		return { start, end, value: "" };
	});
	return rewrite(source, edits);
}

export function rename(frame: Structure, index: number, name: string): string | null {
	if (!Number.isInteger(index) || typeof name !== "string" || name.length > 128) return null;
	const node = frame.layers[index];
	if (!node) return null;
	if (node.layer.name === name) return frame.source;
	const opening = node.element.openingElement;
	const attr = opening.attributes.find((a) => a.type === "JSXAttribute" && a.name.name === "data-layer-name");
	const value = literal(name);
	if (attr?.type === "JSXAttribute") {
		const expr = attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr.value;
		if (expr?.type !== "StringLiteral") return null;
		return rewrite(frame.source, [
			{ start: expr.start!, end: expr.end!, value: expr === attr.value ? `{${value}}` : value },
		]);
	}
	const at = opening.name.end!;
	return rewrite(frame.source, [{ start: at, end: at, value: ` data-layer-name={${value}}` }]);
}

// 只有结构操作能写 zIndex；普通样式补丁的白名单不变。
function renderNode(frame: Structure, node: Node, order?: number, edits: Edit[] = []): string {
	if (order !== undefined && order !== node.layer.style.zIndex) {
		const range = node.css.values.get("zIndex");
		edits.push(
			range
				? { ...range, value: String(order) }
				: { start: node.css.tail, end: node.css.tail, value: `,"zIndex":${order}` },
		);
	}
	return rewrite(frame.source, edits, node.element.start!, node.element.end!);
}

export function reorder(frame: Structure, from: number, to: number): string | null {
	if (![from, to].every((i) => Number.isInteger(i) && frame.layers[i])) return null;
	if (from === to) return frame.source;
	const order = layerOrder(frame.layers.map((node) => node.layer));
	const targetSlot = order.findIndex((layer) => layer.index === to);
	const [moving] = order.splice(
		order.findIndex((layer) => layer.index === from),
		1,
	);
	order.splice(targetSlot, 0, moving);
	return writeOrder(frame, order);
}

export function reorderSelection(frame: Structure, indices: readonly number[], mode: string) {
	const targets = selected(frame, indices);
	if (!targets) return null;
	const chosen = new Set(targets.map((node) => node.layer));
	const dom = frame.layers.map((node) => node.layer);
	const visual = layerOrder(dom);
	const next = reorderBlock(visual, chosen, mode);
	if (!next) return null;
	const source = next.every((layer, i) => layer === visual[i]) ? frame.source : writeOrder(frame, next);
	return { source, order: (source === frame.source ? dom : next).map((layer) => layer.index) };
}

export function reorderBlock<T>(visual: readonly T[], chosen: ReadonlySet<T>, mode: string) {
	let next: T[];
	if (mode === "front" || mode === "back") {
		const moving = visual.filter((layer) => chosen.has(layer));
		const rest = visual.filter((layer) => !chosen.has(layer));
		next = mode === "front" ? rest.concat(moving) : moving.concat(rest);
	} else if (mode === "raise" || mode === "lower") {
		next = visual.slice();
		// 从移动方向的前端反扫，未选中的邻层可穿过整个连续块，每个选中层只移动一次。
		const step = mode === "raise" ? 1 : -1;
		for (let i = step === 1 ? next.length - 2 : 1; i >= 0 && i < next.length; i -= step) {
			const j = i + step;
			if (chosen.has(next[i]) && !chosen.has(next[j])) [next[i], next[j]] = [next[j], next[i]];
		}
	} else return null;

	return next;
}

function writeOrder(frame: Structure, order: readonly EditableLayer[]): string {
	const normalize = order.some((layer) => layer.style.zIndex !== undefined);
	return rewrite(
		frame.source,
		frame.layers.map(({ element }, slot) => ({
			start: element.start!,
			end: element.end!,
			value: renderNode(frame, frame.layers[order[slot].index], normalize ? slot : undefined),
		})),
	);
}

// 追加时只给新节点设置顶层层级，同一批按视觉顺序排在同一层，原 DOM 索引不变。
function topZ(frame: Structure, copies: Node[] = []): number | undefined {
	const explicit = (node: Node) => node.layer.style.zIndex !== undefined;
	if (!frame.layers.some(explicit) && !copies.some(explicit)) return undefined;
	return Math.min(MAX_Z, frame.layers.reduce((top, node) => Math.max(top, z(node.layer)), 0) + 1);
}

export function layerImports(frame: Pick<Structure, "assets" | "file" | "eol">) {
	const existing = new Map([...frame.assets].map(([name, path]) => [path, name]));
	const additions: string[] = [];
	let used: Set<string> | undefined;
	let next = 0;
	function resolve(asset: string): string {
		const known = existing.get(asset);
		if (known) return known;
		// 词法 token 也涵盖解构绑定、转义的标识符和未声明引用，避免新 import 遮蔽原代码。
		used ??= new Set(frame.file.tokens?.map((token) => token.value));
		while (used.has(`image${next}`)) next++;
		const name = `image${next++}`;
		additions.push(`import ${name} from "../${asset}";${frame.eol}`);
		existing.set(asset, name);
		return name;
	}
	return { resolve, additions };
}

function importEdits(frame: Structure, additions: string[]): Edit[] {
	if (!additions.length) return [];
	const at = frame.file.program.body[0].start!;
	return [{ start: at, end: at, value: additions.join("") }];
}

export function imageReference(file: LayerFrame["file"], eol: string, asset: string) {
	if (typeof asset !== "string" || !ASSET.test(asset)) return null;
	// A general JSX frame can shadow existing imports. Use a provably unused binding.
	const paths = layerImports({ file, eol, assets: new Map() });
	return { name: paths.resolve(asset), additions: paths.additions };
}

export function replaceImage(frame: Structure, index: number, asset: string, edits: Edit[]): string | null {
	if (typeof asset !== "string" || !ASSET.test(asset) || frame.refs[index]?.length !== 1) return null;
	const ref = frame.refs[index][0];
	if (asset !== ref.asset) {
		const paths = layerImports(frame);
		edits.push({ ...ref, value: paths.resolve(asset) });
		edits.push(...importEdits(frame, paths.additions));
	}
	return rewrite(frame.source, edits);
}

function addNodes(frame: Structure, index: number, nodes: string[], additions: string[]): string | null {
	const { source, root, layers, eol } = frame;
	const edits = importEdits(frame, additions);
	if (root.openingElement.selfClosing) {
		// Babel 允许 / 与 > 之间有空白或注释，只移除真正的 JSX 闭合斜杠。
		const afterAttrs = root.openingElement.attributes.at(-1)!.end!;
		const slash = frame.file.tokens?.find(
			(t) => t.start >= afterAttrs && t.end < root.end! && t.type.label === "/",
		);
		if (!slash) return null;
		edits.push({ start: slash.start, end: slash.end, value: "" });
		edits.push({ start: root.end!, end: root.end!, value: `${nodes.join("")}</div>` });
	} else {
		const before = layers[index];
		const anchor = before ?? layers.at(-1);
		const start = anchor?.element.start ?? root.closingElement!.start!;
		const prefix = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
		const gap = prefix.trim() ? "" : eol + prefix;
		const indent = !anchor && gap ? "  " : "";
		const at = before || !anchor ? start : anchor.element.end!;
		const body = indent + nodes.join(gap + indent);
		edits.push({ start: at, end: at, value: before || !anchor ? body + gap : gap + body });
	}
	return rewrite(source, edits);
}

export function insert(frame: Structure, spec: LayerSpec, at = frame.count): string | null {
	if (!Number.isInteger(at) || at < 0 || at > frame.count) return null;
	const node = createLayerNode(frame, spec, true, topZ(frame));
	return node && addNodes(frame, at, [node.jsx], node.additions);
}

/** Free and flow insertion share the asset whitelist, import naming and literal encoder. */
export function createLayerNode(frame: Pick<Structure, "assets" | "file" | "eol">, spec: LayerSpec, absolute: boolean, order?: number) {
	const { kind, left, top, width, height, asset, text, textSizing } = spec;
	if (![left, top, width, height].every(Number.isFinite) || !validStyle("left", left) || !validStyle("top", top) || !validStyle("width", width) || !validStyle("height", height)) return null;
	if (asset !== undefined && kind !== "image") return null;
	if (text !== undefined && (kind !== "text" || typeof text !== "string")) return null;
	if (textSizing !== undefined && (kind !== "text" || (textSizing !== "hug" && textSizing !== "wrap"))) return null;
	const style: LayerStyle = absolute ? { position: "absolute", left, top, width, height } : { width, height };
	if (order !== undefined) style.zIndex = order;
	const paths = layerImports(frame);
	let jsx: string;
	switch (kind) {
		case "image": {
			if (typeof asset !== "string" || !ASSET.test(asset)) return null;
			style.maxWidth = "none";
			jsx = `<img src={${paths.resolve(asset)}} alt="" style={${JSON.stringify(style)}} />`;
			break;
		}
		case "text":
			if (textSizing === "hug") {
				style.width = "fit-content";
				style.height = "auto";
				Object.assign(style, { fontSize: 16, lineHeight: "22px", whiteSpace: "pre", overflowWrap: "normal", color: "#111827" });
			} else if (textSizing === "wrap") {
				style.height = "auto";
				Object.assign(style, { fontSize: 16, lineHeight: "22px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "#111827" });
			} else {
				Object.assign(style, { fontSize: 16, whiteSpace: "pre-wrap", color: "#111827" });
			}
			jsx = `<div style={${JSON.stringify(style)}}>{${literal(text ?? "")}}</div>`;
			break;
		case "ellipse":
		case "line":
		case "rect":
			style.background = kind === "line" ? "#111827" : "#d9d9d9";
			if (kind === "ellipse") style.borderRadius = "50%";
			jsx = `<div style={${JSON.stringify(style)}} />`;
			break;
		default:
			return null;
	}
	return { jsx, additions: paths.additions };
}

// 复制比原位修改更严格：只转移月维布局字面量和已有可编辑样式，不搬运其它属性或上下文依赖。
const layout = new Map<string, string[]>([
	["position", ["absolute", "relative"]],
	["display", ["flex", "block", "none"]],
	["alignItems", ["center"]],
	["whiteSpace", ["pre", "pre-wrap"]],
	["maxWidth", ["none"]],
]);
type ReadStyle = (element: Element) => Node["css"] | null;

function portable(node: Node, readStyle: ReadStyle, element = node.element): boolean {
	const outer = element === node.element;
	const css = outer ? node.css : (node.crop ?? readStyle(element));
	if (!css) return false;
	const isImage = element.openingElement.name.type === "JSXIdentifier" && element.openingElement.name.name === "img";
	for (const attr of element.openingElement.attributes) {
		if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") return false;
		if (attr.name.name === "src" && isImage) continue;
		if (!["style", "alt", "data-layer-name"].includes(attr.name.name)) return false;
	}
	for (const [key, value] of Object.entries(css.style)) {
		if (outer && key === "zIndex") continue;
		if (key === "objectFit" && !isImage) return false;
		if (key === "transformOrigin" && centeredOrigin(value)) continue;
		if (css === node.crop && (key === "width" || key === "height") && value === "100%") continue;
		if (!validStyle(key, value) && !layout.get(key)?.includes(String(value))) return false;
	}
	return element.children.every((child) => child.type !== "JSXElement" || portable(node, readStyle, child));
}

export function cloneSelection(
	frame: Structure,
	from: Structure,
	indices: readonly number[],
	readStyle: ReadStyle,
	offset = { x: 16, y: 16 },
): string | null {
	if (!validStyle("left", offset.x) || !validStyle("top", offset.y)) return null;
	const copies = selected(from, indices);
	if (!copies) return null;
	const order = topZ(frame, copies);
	const paths = layerImports(frame);
	const nodes: string[] = [];
	for (const layer of layerOrder(copies.map((node) => node.layer))) {
		const node = from.layers[layer.index];
		if (!portable(node, readStyle)) return null;
		const edits: Edit[] = [];
		for (const [key, delta] of [
			["left", offset.x],
			["top", offset.y],
		] as const) {
			if (!delta) continue;
			const value = Number(layer.style[key]) + delta;
			if (!validStyle(key, value)) return null;
			edits.push({ ...node.css.values.get(key)!, value: String(value) });
		}
		if (frame !== from) {
			for (const ref of from.refs[layer.index]) edits.push({ ...ref, value: paths.resolve(ref.asset) });
		}
		nodes.push(renderNode(from, node, order, edits));
	}
	return addNodes(frame, frame.count, nodes, paths.additions);
}
