import { composeTranslate, elementRules, type ElementLayer, type ElementRule } from "@design-engine/src/element-styles";
import { elementRevision } from "@design-engine/src/source-revision";
import { isDrawnLayer, staticJsxTree, staticStyleEdits, type StaticJsxNode } from "./jsx-element-patch";
import { createLayerNode, imageReference, imageSource, layerImports, literal, reorderBlock, z, type LayerSpec } from "./layer-mutations";
import type { LayerStyle } from "./layer-source";
import { parseStroke, validStyle } from "./layer-style";

export type DropPosition = "before" | "inside" | "after";
type Node = StaticJsxNode;
type Edit = { start: number; end: number; value: string };
type Point = { left: number; top: number };
type Box = Point & { width: number; height: number };
type Offset = { x: number; y: number };
export type LayerOrderCommand = "raise" | "lower" | "front" | "back";
export type TreeEdit = { source: string; paths: string[] };
export type TreeCopy = {
	parent: string;
	count: number;
	explicitZ: boolean;
	render(offset: Offset, order: number | undefined, resolve: (asset: string) => string): string | null;
};
const container = /^(?:div|main|section|article|aside|nav|header|footer|form|figure|button)$/;
const pixelTranslate = /^(?:none|(?:-?(?:\d+|\d*\.\d+)px|0)(?:\s+(?:-?(?:\d+|\d*\.\d+)px|0))?)$/;
const svgAttrs: Record<string, string[]> = {
	path: ["d"], circle: ["cx", "cy", "r"], ellipse: ["cx", "cy", "rx", "ry"],
	line: ["x1", "x2", "y1", "y2"], polyline: ["points"], polygon: ["points"],
	rect: ["x", "y", "width", "height", "rx", "ry"],
};

/** Even the icon picker passes data, not a JSX or SVG string. */
function geometry(input: unknown) {
	if (!Array.isArray(input) || !input.length || input.length > 128) return null;
	let result = "";
	for (const pair of input) {
		if (!Array.isArray(pair) || pair.length !== 2) return null;
		const [tag, attrs] = pair;
		if (typeof tag !== "string" || !Object.hasOwn(svgAttrs, tag) || !attrs || Object.getPrototypeOf(attrs) !== Object.prototype) return null;
		let fields = "";
		for (const [name, value] of Object.entries(attrs)) {
			if (tag === "circle" && name === "fill" && value === "currentColor") { fields += ' fill="currentColor"'; continue; }
			if (!svgAttrs[tag].includes(name) || typeof value !== "string" || value.length > 4096) return null;
			const chars = name === "d" ? /^[MmZzLlHhVvCcSsQqTtAaEe\d+., \-]+$/ : /^[Ee\d+., \-]+$/;
			if (!chars.test(value)) return null;
			fields += ` ${name}="${value}"`;
		}
		if (!fields) return null;
		result += `<${tag}${fields} />`;
	}
	return result;
}

function finite(point: Point) {
	return Number.isFinite(point.left) && Number.isFinite(point.top) && validStyle("left", point.left) && validStyle("top", point.top);
}

function pixels(value: string | number) {
	if (typeof value === "number") return value;
	return /^-?(?:\d+(?:\.\d+)?|\.\d+)px$/.test(value) ? Number.parseFloat(value) : NaN;
}

function portableStyle(node: Node) {
	return Object.entries(node.style).every(([key, value]) => {
		if (validStyle(key, value)) return true;
		switch (key) {
			case "position": return value === "absolute" || value === "relative" || value === "static";
			case "left": case "top": case "width": case "height": return validStyle(key, pixels(value));
			case "backgroundColor": return validStyle("color", value);
			case "backgroundImage": case "maxWidth": return value === "none";
			case "translate": return typeof value === "string" && composeTranslate(value, 0, 0) !== null;
			case "zIndex": return Number.isInteger(z(node)) && Math.abs(z(node)) <= 2147483647;
			default: return false;
		}
	});
}

function free(node: Node) {
	const { position, display } = node.style;
	return (position === "relative" || position === "absolute") && !/flex|grid/.test(String(display)) &&
		!/(?:^|\s)(?:inline-)?(?:flex|grid)(?:\s|$)/.test(node.className);
}

function boundsOf(boxes: Box[]): Box {
	const left = Math.min(...boxes.map((box) => box.left)), top = Math.min(...boxes.map((box) => box.top));
	return { left, top, width: Math.max(...boxes.map((box) => box.left + box.width)) - left,
		height: Math.max(...boxes.map((box) => box.top + box.height)) - top };
}

function layout(boxes: Box[]) {
	const span = (axis: "left" | "top") => Math.max(...boxes.map((b) => b[axis])) - Math.min(...boxes.map((b) => b[axis]));
	const row = span("left") >= span("top");
	const start = row ? "left" : "top", extent = row ? "width" : "height";
	const order = boxes.map((_, i) => i).sort((a, b) => boxes[a][start] - boxes[b][start]);
	const gaps = order.slice(1).map((i, j) => boxes[i][start] - boxes[order[j]][start] - boxes[order[j]][extent]);
	const gap = Math.max(0, Math.round(gaps.reduce((total, n) => total + n, 0) / Math.max(gaps.length, 1)));
	return { order, style: { display: "flex", flexDirection: row ? "row" : "column", gap } };
}

// A helper's opening tag lives in its definition. Moving or deleting it in its
// parent must instead splice the JSX invocation, preserving both functions.
export const layerSlot = (node: Node) => node.call ?? node;

// Instance keys include DOM indices, ancestor text and whether an ancestor has a
// same-tag sibling. Do not rebind saved rules by index after a structural change.
// Only retain edits where the original opening tags survive in the same slots.
function preservesRules(nodes: Map<string, Node>, protectedNodes: Node[], edits: Edit[], after: string) {
	const next = staticJsxTree(after)?.nodes;
	if (!nodes.has("") || !next?.has("")) return false;
	function originalOffset(offset: number) {
		let result = offset;
		for (const edit of edits) {
			if (edit.start > offset) break;
			if (edit.end > offset) return null;
			result += edit.value.length - (edit.end - edit.start);
		}
		return result;
	}
	function content(tree: Map<string, Node>, node: Node): string {
		let i = 0, text = "";
		for (const child of node.element.children) {
			if (child.type === "JSXElement") text += content(tree, tree.get(node.children[i++])!);
			else if (child.type === "JSXText") {
				// A newline created by splicing JSX can also remove a literal space.
				text += child.value.split(/\r\n?|\n/).map((line, i, lines) => {
					let value = line.replace(/\t/g, " ");
					if (i > 0) value = value.replace(/^ +/, "");
					if (i < lines.length - 1) value = value.replace(/ +$/, "");
					return value;
				}).filter(Boolean).join(" ");
			} else if (child.type === "JSXExpressionContainer") {
				const expr = child.expression;
				if (expr.type === "StringLiteral" || expr.type === "NumericLiteral") text += expr.value;
				if (expr.type === "UnaryExpression" && expr.argument.type === "NumericLiteral") text += -expr.argument.value;
			}
		}
		return text;
	}
	function repeated(tree: Map<string, Node>, node: Node) {
		return node.parent !== null && tree.get(node.parent)!.children.some((p) => p !== node.path && tree.get(p)!.tag === node.tag);
	}
	const seen = new Set<Node>();
	for (const protectedNode of protectedNodes) {
		let node: Node | undefined = protectedNode;
		while (node && !seen.has(node)) {
			seen.add(node);
			const other = next.get(node.path);
			if (!other || originalOffset(node.start) !== other.start || originalOffset(layerSlot(node).start) !== layerSlot(other).start ||
				repeated(nodes, node) !== repeated(next, other) || content(nodes, node) !== content(next, other)) return false;
			node = node.parent === null ? undefined : nodes.get(node.parent);
		}
	}
	return true;
}

/** A snapshot owns all ranges and AST paths. Measured nodes must additionally prove source,
 * tag, revision and single-instance identity. Never fall back to the index of a DOM row. */
export function layerTree(source: string, frameId: string, measured?: readonly ElementLayer[]) {
	const rules = elementRules(source);
	if (!rules || (rules.length && !measured) || !frameId || frameId.startsWith("_")) return null;
	const parsed = staticJsxTree(source);
	if (!parsed) return null;
	const { nodes } = parsed;
	const revision = elementRevision(source);
	const location = (node: Node) => `frames/${frameId}.tsx:${node.line}:${node.column}`;
	const refs = new Map([...nodes.values()].map((node) => [location(node), node]));
	const verified = new Map<Node, ElementLayer>();
	const saved = new Set(rules.map((rule) => rule.key));
	const protectedNodes: Node[] = [];
	const covered = new Set(rules.map(({ key }) => key.split(":")[0]));
	const paths = measured?.map((item) => {
		const node = item.source && refs.get(item.source);
		if (!node || item.instances !== 1 || item.tag !== node.tag || item.revision !== revision || item.transformedParent) return undefined;
		if (covered.has(item.key.split(":")[0])) {
			if (saved.has(item.key) || item.legacyKey && saved.has(item.legacyKey)) protectedNodes.push(node);
			return undefined;
		}
		verified.set(node, item);
		return node.path;
	});
	const target = (path: string) => {
		const node = nodes.get(path);
		return node && (!measured || verified.has(node)) ? node : undefined;
	};
	const at = (node: Node) => node.parent === null ? undefined : nodes.get(node.parent);
	const body = (node: Node) => source.slice(node.start, node.end);
	const slotBody = (node: Node) => source.slice(layerSlot(node).start, layerSlot(node).end);
	const rewrite = (edits: Edit[], start = 0, end = source.length) => {
		let out = "";
		for (const edit of edits.sort((a, b) => a.start - b.start)) {
			if (edit.start < start || edit.end > end) return null;
			out += source.slice(start, edit.start) + edit.value;
			start = edit.end;
		}
		return out + source.slice(start, end);
	};
	function restructure(edits: Edit[]) {
		const after = rewrite(edits);
		if (!after || !rules!.length) return after;
		return protectedNodes.length === rules!.length && preservesRules(nodes, protectedNodes, edits, after) ? after : null;
	}
	function box(node: Node): Box | null {
		const item = verified.get(node);
		const css = item?.style ?? node.style;
		const { left, top, width, height } = css;
		if (typeof left !== "number" || typeof top !== "number" || !finite({ left, top }) || typeof width !== "number" ||
			typeof height !== "number" || !validStyle("width", width) || !validStyle("height", height)) return null;
		if (item) return { left, top, width, height };
		const parent = at(node);
		const origin = parent ? childOrigin(parent) : { left: 0, top: 0 };
		return origin && { left: origin.left + left, top: origin.top + top, width, height };
	}
	// getBoundingClientRect includes the border, but CSS insets start at the padding edge.
	function childOrigin(parent: Node): Point | null {
		const origin = parent.parent === null && !measured ? { left: 0, top: 0 } : box(parent);
		if (!origin || parent.style.transform) return null;
		const inset = verified.get(parent)?.borderInset;
		if (inset) return { left: origin.left + inset.left, top: origin.top + inset.top };
		// Unmeasured static frames: only resolve unambiguous literal widths, never guess CSS units.
		const offset = { left: 0, top: 0 };
		for (const [field, value] of Object.entries(parent.style)) {
			if (!/^border(?:Top|Left)?(?:Width)?$/.test(field)) continue;
			const width = value === "none" || value === 0 ? 0 : field.endsWith("Width")
				? typeof value === "number" ? value : /^\d+(?:\.\d+)?px$/.test(value) ? Number.parseFloat(value) : undefined
				: parseStroke(value)?.width;
			if (width === undefined || width < 0 || !validStyle("left", width)) return null;
			if (!field.includes("Top")) offset.left = width;
			if (!field.includes("Left")) offset.top = width;
		}
		return { left: origin.left + offset.left, top: origin.top + offset.top };
	}
	function local(point: Point, parent: Node) {
		if (!free(parent)) return point;
		const origin = childOrigin(parent);
		if (!origin) return null;
		const next = { left: point.left - origin.left, top: point.top - origin.top };
		return finite(next) ? next : null;
	}
	function styledBody(node: Node, changes: LayerStyle, edits: Edit[] = []) {
		const extra: string[] = [];
		for (const [key, value] of Object.entries(changes)) {
			const entry = node.css.values.get(key);
			if (entry) edits.push({ ...entry, value: literal(value) });
			else extra.push(`${key}:${literal(value)}`);
		}
		if (extra.length) {
			const start = node.css.tail ?? node.tagEnd;
			const value = node.css.tail === null ? ` style={{${extra.join(",")}}}` : `${node.css.values.size ? "," : ""}${extra.join(",")}`;
			edits.push({ start, end: start, value });
		}
		return rewrite(edits, node.start, node.end);
	}
	function inParent(node: Node, style: LayerStyle, edits: Edit[]) {
		const value = styledBody(node, style);
		if (!value || !node.call) return value;
		if (value !== body(node)) edits.push({ start: node.start, end: node.end, value });
		return slotBody(node);
	}
	function place(node: Node, point: Point | null, edits: Edit[]) {
		const translated = node.style.translate !== undefined && node.style.translate !== "none";
		const foldTranslate = translated && !!measured && typeof node.style.translate === "string" && pixelTranslate.test(node.style.translate.trim());
		if (node.style.transform || (translated && !foldTranslate) || node.style.inset || node.style.margin || node.style.rotate) return null;
		if (!point && node.style.position !== "absolute" && !foldTranslate) return slotBody(node);
		if (point && !finite(point)) return null;
		const changes: Record<string, string | number> = point
			? { position: "absolute", left: point.left, top: point.top }
			: node.style.position === "absolute" ? { position: "static" } : {};
		if (foldTranslate) changes.translate = "none";
		return inParent(node, changes, edits);
	}
	const accepts = (node?: Node) => !!node && node.plain && container.test(node.tag) && !node.style.transform && !node.style.rotate;
	function append(node: Node, jsx: string, edits: Edit[] = []) {
		if (!accepts(node)) return null;
		if (node.close !== null) edits.push({ start: node.close, end: node.close, value: jsx });
		else {
			if (!/\/\s*>$/.test(body(node))) return null;
			edits.push({ start: source.lastIndexOf("/", node.end - 1), end: node.end, value: `>${jsx}</${node.tag}>` });
		}
		return restructure(edits);
	}
	function insertLayer(path: string, spec: LayerSpec) {
		const node = target(path);
		if (!node || !finite(spec)) return null;
		const point = local(spec, node);
		if (!point) return null;
		const created = createLayerNode({ ...parsed!, assets: new Map() }, { ...spec, ...point }, free(node));
		if (!created) return null;
		const start = parsed!.file.program.body[0].start!;
		return append(node, created.jsx, created.additions.length ? [{ start, end: start, value: created.additions.join("") }] : []);
	}
	function replaceImage(path: string, asset: string) {
		const node = target(path);
		if (!node?.image) return null;
		const ref = imageReference(parsed!.file, parsed!.eol, asset);
		if (!ref) return null;
		const start = parsed!.file.program.body[0].start!;
		return rewrite([{ start, end: start, value: ref.additions.join("") }, { ...node.image, value: `{${ref.name}}` }]);
	}
	function insertIcon(path: string, data: unknown, left: number, top: number) {
		const node = target(path), svg = geometry(data);
		if (!node || !svg || !finite({ left, top })) return null;
		const point = local({ left, top }, node);
		if (!point) return null;
		const style = { ...(free(node) ? { position: "absolute", ...point } : {}), width: 24, height: 24, color: "#111827" };
		return append(node, `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={${JSON.stringify(style)}}>${svg}</svg>`);
	}
	function groupLayers(paths: readonly string[], auto = false) {
		if (!paths.length || new Set(paths).size !== paths.length) return null;
		const members = paths.map(target).filter((node): node is Node => !!node).sort((a, b) => layerSlot(a).start - layerSlot(b).start);
		if (members.length !== paths.length) return null;
		const parent = at(members[0]);
		if (!parent?.plain || !accepts(parent) || members.some((node) => at(node) !== parent)) return null;
		const boxes = members.map(box).filter((b): b is Box => !!b);
		if (boxes.length !== members.length) return null;
		const bounds = boundsOf(boxes);
		const origin = local(bounds, parent);
		if (!origin || !validStyle("width", bounds.width) || !validStyle("height", bounds.height)) return null;
		const absolute = free(parent);
		const style: LayerStyle = absolute ? { position: "absolute", left: origin.left, top: origin.top, width: bounds.width, height: bounds.height } : {};
		const flex = auto ? layout(boxes) : null;
		if (flex) Object.assign(style, flex.style);
		const edits: Edit[] = [];
		const children = (flex?.order ?? members.map((_, i) => i)).map((i) => place(members[i], absolute && !auto
			? { left: boxes[i].left - bounds.left, top: boxes[i].top - bounds.top } : null, edits));
		if (children.includes(null)) return null;
		const wrapper = `<div data-layer-name="${auto ? "自动布局" : "编组"}" style={${JSON.stringify(style)}}>${children.join("")}</div>`;
		return restructure([...edits, ...members.map(layerSlot).map(({ start, end }, i) => ({ start, end, value: i === 0 ? wrapper : "" }))]);
	}
	function ungroupLayer(path: string) {
		const node = target(path);
		if (!node?.plain || node.call || !node.children.length || node.tag !== "div" || !accepts(node)) return null;
		const parent = at(node);
		if (!parent?.plain || !accepts(parent)) return null;
		let value = "";
		const edits: Edit[] = [];
		for (const key of node.children) {
			const child = target(key);
			if (!child) return null;
			const position = box(child);
			const point = free(parent) && position ? local(position, parent) : null;
			if (free(parent) && !point) return null;
			const next = place(child, point, edits);
			if (!next) return null;
			value += next;
		}
		return restructure([...edits, { start: node.start, end: node.end, value }]);
	}
	function reparentLayer(from: string, to: string, where: DropPosition) {
		const node = target(from), dest = target(to);
		if (!node || !dest || node === dest || !at(node)?.plain || !["inside", "before", "after"].includes(where)) return null;
		const parent = where === "inside" ? dest : at(dest);
		if (!parent?.plain || !accepts(parent) || parent === node || parent.path.startsWith(node.path + ".")) return null;
		// A nested declaration may only be in scope inside its own function.
		const owner = (n: Node | undefined): Node | undefined => n?.call ? n : n && owner(at(n));
		if (owner(at(node)) !== owner(parent)) return null;
		const sameParent = at(node) === parent;
		if (sameParent) {
			const group = siblings([from]);
			if (group && group.dom.every(isDrawnLayer) && group.dom.some((n) => n.style.zIndex !== undefined)) {
				const order = group.visual.filter((n) => n !== node);
				const index = where === "inside" ? order.length : order.indexOf(dest) + Number(where === "after");
				order.splice(index, 0, node);
				return writeOrder(group, order)?.source ?? null;
			}
			const fromIdx = parent.children.indexOf(node.path);
			const toIdx = parent.children.indexOf(dest.path);
			if ((where === "before" && fromIdx + 1 === toIdx) || (where === "after" && fromIdx - 1 === toIdx)) return source;
		}
		let value: string | null;
		const edits: Edit[] = [];
		if (sameParent) {
			value = slotBody(node);
		} else {
			const position = box(node);
			const point = free(parent) && position ? local(position, parent) : null;
			if (free(parent) && !point) return null;
			value = place(node, point, edits);
		}
		if (!value) return null;
		edits.push({ ...layerSlot(node), value: "" });
		if (where === "inside") return append(parent, value, edits);
		const start = where === "before" ? layerSlot(dest).start : layerSlot(dest).end;
		return restructure([{ start, end: start, value }, ...edits]);
	}
	function renameLayer(path: string, name: string) {
		const node = target(path);
		if (!node || !name.trim() || name.length > 128) return null;
		const value = `{${literal(name)}}`;
		return rewrite([node.nameRange ? { ...node.nameRange, value } : { start: node.tagEnd, end: node.tagEnd, value: ` data-layer-name=${value}` }]);
	}
	function canDelete(path: string) {
		const node = target(path);
		return !!node && !!at(node)?.plain;
	}
	function deleteLayers(paths: readonly string[]) {
		if (!paths.length || !paths.every(canDelete)) return null;
		// Overlapping (ancestor/descendant or duplicate) ranges fail the whole rewrite.
		if (paths.some((path) => paths.some((parent) => path.startsWith(parent + ".")))) return null;
		return restructure(paths.map((path) => {
			const { start, end } = layerSlot(nodes.get(path)!);
			return { start, end, value: "" };
		}));
	}
	function siblings(paths: readonly string[]) {
		if (!paths.length || new Set(paths).size !== paths.length) return null;
		const members = paths.map(target).filter((node): node is Node => !!node);
		if (members.length !== paths.length) return null;
		const parent = at(members[0]);
		if (!parent?.plain || members.some((node) => at(node) !== parent)) return null;
		const dom = parent.children.map((path) => nodes.get(path)).filter((node): node is Node => !!node);
		if (dom.length !== parent.children.length || dom.some((node) => !Number.isInteger(z(node)) || Math.abs(z(node)) > 2147483647)) return null;
		return { parent, members, dom, visual: [...dom].sort((a, b) => z(a) - z(b)) };
	}
	function reorderLayers(paths: readonly string[], mode: LayerOrderCommand): TreeEdit | null {
		const group = siblings(paths);
		if (!group) return null;
		const next = reorderBlock(group.visual, new Set(group.members), mode);
		return next && writeOrder(group, next);
	}
	function writeOrder(group: NonNullable<ReturnType<typeof siblings>>, next: Node[]): TreeEdit | null {
		const { members, dom, visual } = group;
		if (next.every((node, i) => node === visual[i])) return { source, paths: members.map((node) => node.path) };
		const normalize = dom.some((node) => node.style.zIndex !== undefined);
		const edits: Edit[] = [];
		const slots = new Map<Node, string>();
		for (const [i, node] of next.entries()) {
			const value = normalize ? inParent(node, { zIndex: i }, edits) : slotBody(node);
			if (!value) return null;
			if (node !== dom[i] || value !== slotBody(node)) edits.push({ ...layerSlot(dom[i]), value });
			slots.set(node, dom[i].path);
		}
		const after = restructure(edits);
		return after ? { source: after, paths: members.map((node) => slots.get(node)!) } : null;
	}
	// A session-local snapshot, never JSX from the OS clipboard. Only named, inert
	// layer content can move between frames; imports are rebound in the destination.
	function copyLayers(paths: readonly string[]): TreeCopy | null {
		const group = siblings(paths);
		if (!group || !accepts(group.parent)) return null;
		const chosen = new Set(group.members);
		const copies = group.visual.filter((node) => chosen.has(node));
		type Asset = { start: number; end: number; asset: string };
		const refs = new Map<Node, Asset[]>();
		function portable(node: Node, images: Asset[]): boolean {
			const svg = node.tag === "svg" || Object.hasOwn(svgAttrs, node.tag);
			if (!svg && !/^(?:div|span|p|section|article|header|footer|main|aside|nav|figure|h[1-6]|img|br)$/.test(node.tag)) return false;
			if (!portableStyle(node) || !/^[\w\s:/.-]*$/.test(node.className)) return false;
			for (const [key, attr] of node.attrs) {
				if (["style", "className", "data-layer-name", "aria-label", "aria-hidden"].includes(key)) continue;
				if (node.tag === "img" && (key === "src" || key === "alt")) continue;
				if (!svg) return false;
				const value = attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr.value;
				if (value?.type !== "StringLiteral" && value?.type !== "NumericLiteral") return false;
				if (key === "fill" || key === "stroke") {
					if (value.value === "currentColor" || value.value === "none" || validStyle("color", value.value)) continue;
				} else if (["viewBox", "width", "height", "strokeWidth", "strokeLinecap", "strokeLinejoin"].includes(key) || svgAttrs[node.tag]?.includes(key)) continue;
				return false;
			}
			if (node.tag === "img") {
				const image = imageSource(node.element);
				const asset = image?.type === "Identifier" && parsed!.assets.get(image.name);
				if (!image || !asset) return false;
				images.push({ start: image.start!, end: image.end!, asset });
			}
			return node.children.every((path) => {
				const child = nodes.get(path);
				return !!child && !child.call && portable(child, images);
			});
		}
		for (const node of copies) {
			const images: Asset[] = [];
			if (!portable(node, images)) return null;
			refs.set(node, images);
		}
		return {
			parent: group.parent.path, count: copies.length, explicitZ: copies.some((node) => node.style.zIndex !== undefined),
			render(offset, order, resolve) {
				let jsx = "";
				for (const node of copies) {
					const patch: LayerStyle = {};
					if (order !== undefined) patch.zIndex = order;
					// Preserve intrinsic dimensions and authored transforms. Flow children
					// occupy the next natural slot, not a forced absolute-position box.
					if (node.style.position === "absolute") {
						for (const [name, delta] of [["left", offset.x], ["top", offset.y]] as const) {
							if (!delta) continue;
							const value = node.style[name], next = pixels(value) + delta;
							if (!validStyle(name, next)) return null;
							patch[name] = typeof value === "string" ? `${next}px` : next;
						}
					}
					const value = styledBody(node, patch, refs.get(node)!.map((ref) => ({ ...ref, value: resolve(ref.asset) })));
					if (!value) return null;
					jsx += value;
				}
				return jsx;
			},
		};
	}
	function pasteLayers(path: string, copy: TreeCopy, offset: Offset): TreeEdit | null {
		const parent = nodes.get(path);
		if (!parent || !accepts(parent) || !finite({ left: offset.x, top: offset.y })) return null;
		if (measured && !target(path) && !parent.children.some(target)) return null;
		const children = parent.children.map((key) => nodes.get(key)!);
		let order: number | undefined;
		if (copy.explicitZ || children.some((child) => child.style.zIndex !== undefined)) {
			order = Math.min(2147483647, Math.max(0, ...children.map(z)) + 1);
			if (!Number.isInteger(order)) return null;
		}
		const assets = layerImports({ ...parsed!, assets: new Map() });
		const jsx = copy.render(offset, order, assets.resolve);
		if (!jsx) return null;
		const start = parsed!.file.program.body[0].start!;
		const after = append(parent, jsx, assets.additions.length ? [{ start, end: start, value: assets.additions.join("") }] : []);
		const paths = Array.from({ length: copy.count }, (_, i) => `${path ? path + "." : ""}${parent.children.length + i}`);
		return after ? { source: after, paths } : null;
	}
	function patchStyles(changes: readonly ElementRule[]) {
		const matches = new Map([...verified].map(([node, item]) => [item.key, { node, item }]));
		const edits: Edit[] = [];
		for (const { key, style, text } of changes) {
			const match = matches.get(key);
			if (!match || text !== undefined) return null;
			if (rules!.some((rule) => rule.key.startsWith(key.split(":")[0] + "."))) return null;
			matches.delete(key);
			const next = staticStyleEdits(source, match.node, match.item, style);
			if (!next) return null;
			edits.push(...next);
		}
		return rewrite(edits);
	}
	return { nodes, paths, location, target, box, patchStyles, copyLayers, pasteLayers, reorderLayers, siblings, insertLayer, insertIcon, replaceImage, groupLayers, ungroupLayer, reparentLayer, renameLayer,
		canDelete, deleteLayers, canInsert: (path: string) => accepts(target(path)), wrapWithAutoLayout: (paths: readonly string[]) => groupLayers(paths, true) };
}
