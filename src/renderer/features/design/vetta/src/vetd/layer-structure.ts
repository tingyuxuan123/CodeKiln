import { elementRules, type ElementLayer } from "@design-engine/src/element-styles";
import { elementRevision } from "@design-engine/src/source-revision";
import { staticJsxTree, type StaticJsxNode } from "./jsx-element-patch";
import { createLayerNode, imageReference, literal, type LayerSpec } from "./layer-mutations";
import type { LayerStyle } from "./layer-source";
import { validStyle } from "./layer-style";

export type DropPosition = "before" | "inside" | "after";
type Node = StaticJsxNode;
type Edit = { start: number; end: number; value: string };
type Point = { left: number; top: number };
type Box = Point & { width: number; height: number };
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

/** A snapshot owns all ranges and AST paths. Measured nodes must additionally prove source,
 * tag, revision and single-instance identity. Never fall back to the index of a DOM row. */
export function layerTree(source: string, frameId: string, measured?: readonly ElementLayer[]) {
	if (elementRules(source)?.length !== 0 || !frameId || frameId.startsWith("_")) return null;
	const parsed = staticJsxTree(source);
	if (!parsed) return null;
	const { nodes } = parsed;
	const revision = elementRevision(source);
	const location = (node: Node) => `frames/${frameId}.tsx:${node.line}:${node.column}`;
	const refs = new Map([...nodes.values()].map((node) => [location(node), node]));
	const verified = new Map<Node, ElementLayer>();
	const paths = measured?.map((item) => {
		const node = item.source && refs.get(item.source);
		if (!node || item.instances !== 1 || item.tag !== node.tag || item.revision !== revision || item.transformedParent) return undefined;
		verified.set(node, item);
		return node.path;
	});
	const target = (path: string) => {
		const node = nodes.get(path);
		return node && (!measured || verified.has(node)) ? node : undefined;
	};
	const at = (node: Node) => node.parent === null ? undefined : nodes.get(node.parent);
	const body = (node: Node) => source.slice(node.start, node.end);
	const rewrite = (edits: Edit[], start = 0, end = source.length) => {
		let out = "";
		for (const edit of edits.sort((a, b) => a.start - b.start)) {
			if (edit.start < start || edit.end > end) return null;
			out += source.slice(start, edit.start) + edit.value;
			start = edit.end;
		}
		return out + source.slice(start, end);
	};
	function box(node: Node): Box | null {
		const item = verified.get(node);
		const css = item?.style ?? node.style;
		const { left, top, width, height } = css;
		if (typeof left !== "number" || typeof top !== "number" || !finite({ left, top }) || typeof width !== "number" ||
			typeof height !== "number" || !validStyle("width", width) || !validStyle("height", height)) return null;
		if (item) return { left, top, width, height };
		const parent = at(node);
		const origin = parent && parent.parent !== null ? box(parent) : { left: 0, top: 0 };
		return origin && { left: origin.left + left, top: origin.top + top, width, height };
	}
	function local(point: Point, parent: Node) {
		if (!free(parent)) return point;
		const origin = parent.parent === null && !measured ? { left: 0, top: 0 } : box(parent);
		if (!origin || parent.style.transform || parent.style.border || parent.style.borderWidth) return null;
		const next = { left: point.left - origin.left, top: point.top - origin.top };
		return finite(next) ? next : null;
	}
	function place(node: Node, point: Point | null) {
		const translated = node.style.translate !== undefined && node.style.translate !== "none";
		const foldTranslate = translated && !!measured && typeof node.style.translate === "string" && pixelTranslate.test(node.style.translate.trim());
		if (node.style.transform || (translated && !foldTranslate) || node.style.inset || node.style.margin || node.style.rotate) return null;
		if (!point && node.style.position !== "absolute" && !foldTranslate) return body(node);
		if (point && !finite(point)) return null;
		const changes: Record<string, string | number> = point
			? { position: "absolute", left: point.left, top: point.top }
			: node.style.position === "absolute" ? { position: "static" } : {};
		if (foldTranslate) changes.translate = "none";
		const edits: Edit[] = [], extra: string[] = [];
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
	const accepts = (node?: Node) => !!node && node.plain && container.test(node.tag) && !node.style.transform && !node.style.rotate;
	function append(node: Node, jsx: string, edits: Edit[] = []) {
		if (!accepts(node)) return null;
		if (node.close !== null) edits.push({ start: node.close, end: node.close, value: jsx });
		else {
			if (!/\/\s*>$/.test(body(node))) return null;
			edits.push({ start: source.lastIndexOf("/", node.end - 1), end: node.end, value: `>${jsx}</${node.tag}>` });
		}
		return rewrite(edits);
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
		const members = paths.map(target).filter((node): node is Node => !!node).sort((a, b) => a.start - b.start);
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
		const children = (flex?.order ?? members.map((_, i) => i)).map((i) => place(members[i], absolute && !auto
			? { left: boxes[i].left - bounds.left, top: boxes[i].top - bounds.top } : null));
		if (children.includes(null)) return null;
		const wrapper = `<div data-layer-name="${auto ? "自动布局" : "编组"}" style={${JSON.stringify(style)}}>${children.join("")}</div>`;
		return rewrite(members.map(({ start, end }, i) => ({ start, end, value: i === 0 ? wrapper : "" })));
	}
	function ungroupLayer(path: string) {
		const node = target(path);
		if (!node?.plain || !node.children.length || node.tag !== "div" || !accepts(node)) return null;
		const parent = at(node);
		if (!parent?.plain || !accepts(parent)) return null;
		let value = "";
		for (const key of node.children) {
			const child = target(key);
			if (!child) return null;
			const position = box(child);
			const point = free(parent) && position ? local(position, parent) : null;
			if (free(parent) && !point) return null;
			const next = place(child, point);
			if (!next) return null;
			value += next;
		}
		return rewrite([{ start: node.start, end: node.end, value }]);
	}
	function reparentLayer(from: string, to: string, where: DropPosition) {
		const node = target(from), dest = target(to);
		if (!node || !dest || node === dest || !at(node)?.plain || !["inside", "before", "after"].includes(where)) return null;
		const parent = where === "inside" ? dest : at(dest);
		if (!parent?.plain || !accepts(parent) || parent.start >= node.start && parent.end <= node.end) return null;
		const sameParent = at(node) === parent;
		if (sameParent) {
			const siblings = parent.children;
			const fromIdx = siblings.indexOf(node.path);
			const toIdx = siblings.indexOf(dest.path);
			if ((where === "before" && fromIdx + 1 === toIdx) || (where === "after" && fromIdx - 1 === toIdx)) return source;
		}
		let value: string | null;
		if (sameParent) {
			value = body(node);
		} else {
			const position = box(node);
			const point = free(parent) && position ? local(position, parent) : null;
			if (free(parent) && !point) return null;
			value = place(node, point);
		}
		if (!value) return null;
		const remove = { start: node.start, end: node.end, value: "" };
		if (where === "inside") return append(parent, value, [remove]);
		const start = where === "before" ? dest.start : dest.end;
		return rewrite([{ start, end: start, value }, remove]);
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
		return rewrite(paths.map((path) => {
			const { start, end } = nodes.get(path)!;
			return { start, end, value: "" };
		}));
	}
	return { nodes, paths, location, target, box, insertLayer, insertIcon, replaceImage, groupLayers, ungroupLayer, reparentLayer, renameLayer,
		canDelete, deleteLayers, canInsert: (path: string) => accepts(target(path)), wrapWithAutoLayout: (paths: readonly string[]) => groupLayers(paths, true) };
}
