import { parse } from "@babel/parser";
import { elementRules } from "@design-engine/src/element-styles";
import {
	asStructure,
	centeredOrigin,
	cloneSelection,
	imageBindings,
	imageSource,
	insert,
	type LayerSpec,
	literal,
	remove,
	rename,
	reorder,
	reorderSelection,
	replaceImage,
} from "./layer-mutations";
import { validStyle } from "./layer-style";

export { layerOrder, type LayerSpec } from "./layer-mutations";

export type LayerStyle = Record<string, string | number>;

export interface EditableLayer {
	/** 根元素 children 的下标，未开放编辑的 DOM 节点也占位。 */
	index: number;
	/** JSX 起始行（从 1 开始）；同一行可能有多个图层。 */
	line: number;
	column?: number;
	tag?: string;
	/** Verified absolute layer with editable, centered rotation/flip and measured geometry. */
	handDrawn?: boolean;
	kind: "text" | "shape" | "image" | "group";
	style: LayerStyle;
	/** 实测的可见范围。编辑几何仍以未裁切的矩形为准。 */
	clip?: { left: number; top: number; width: number; height: number };
	/** 裁剪图只有 objectFit 取自内图，位置和尺寸始终属于外框。 */
	crop?: boolean;
	name?: string;
	text?: string;
}

export type LayerPatch = { style?: LayerStyle; text?: string };
export type IndexedPatch = { index: number; patch: LayerPatch };

const GEOMETRY = ["left", "top", "width", "height"];
const GROUP_KEYS = new Set([...GEOMETRY, "opacity", "visibility", "transform", "minWidth", "minHeight", "maxWidth", "maxHeight",
	"display", "flexDirection", "flexWrap", "justifyContent", "alignItems", "alignSelf", "gap", "rowGap", "columnGap", "flexGrow", "flexShrink",
	"padding", "paddingTop", "paddingLeft", "paddingBottom", "paddingRight", "boxSizing"]);

function validFields(value: unknown, accept: (key: string, field: unknown) => boolean): boolean {
	if (!value || typeof value !== "object") return false;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	return Reflect.ownKeys(value).every((key) => {
		const field = Object.getOwnPropertyDescriptor(value, key);
		return typeof key === "string" && !!field?.enumerable && "value" in field && accept(key, field.value);
	});
}

/** 输入预览与写回共用字段白名单。是否能改文案/富文本还取决于目标层。 */
export function isValidLayerPatch(patch: unknown): patch is LayerPatch {
	return validFields(patch, (key, value) => {
		if (key === "text") return typeof value === "string";
		return key === "style" && validFields(value, validStyle);
	});
}

type Statement = ReturnType<typeof parse>["program"]["body"][number];
type Expression = Extract<Statement, { type: "ExpressionStatement" }>["expression"];
type Element = Extract<Expression, { type: "JSXElement" }>;
type Child = Element["children"][number];
type Range = { start: number; end: number };
type StyleSource = { style: LayerStyle; values: Map<string, Range>; tail: number };
type LayerSource = {
	element: Element;
	layer: EditableLayer;
	css: StyleSource;
	crop?: StyleSource;
	text?: Range & { raw: boolean };
};

function tag(element: Element): string | null {
	const { name } = element.openingElement;
	return name.type === "JSXIdentifier" ? name.name : null;
}

function frameRoot(program: ReturnType<typeof parse>["program"]): Element | null {
	const defaults = program.body.filter((node) => node.type === "ExportDefaultDeclaration");
	if (defaults.length !== 1) return null;
	const fn = defaults[0].declaration;
	if (fn.type !== "FunctionDeclaration" && fn.type !== "FunctionExpression" && fn.type !== "ArrowFunctionExpression")
		return null;
	if (fn.async || fn.generator || fn.params.length) return null;
	let body = fn.body;
	if (body.type === "BlockStatement") {
		const first = body.body[0];
		if (body.body.length !== 1 || first.type !== "ReturnStatement" || !first.argument) return null;
		body = first.argument;
	}
	return body.type === "JSXElement" && tag(body) === "div" ? body : null;
}

/** 只记字面量的区间，不重印对象。重复、展开和计算键会使属性来源不唯一。 */
function readStyle(element: Element): StyleSource | null {
	const style: LayerStyle = {};
	const values = new Map<string, Range>();
	const attributes = new Set<string>();
	let tail = 0;
	for (const attr of element.openingElement.attributes) {
		if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") return null;
		const name = attr.name.name;
		if (attributes.has(name) || name === "children" || name === "dangerouslySetInnerHTML") return null;
		attributes.add(name);
		const expr = attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr.value;
		if (name !== "style") {
			// 月维 src={image0} 引用本地导入；只认作不透明的引用，不解析也不执行。
			if (tag(element) === "img" && name === "src" && expr?.type === "Identifier") continue;
			if (
				expr &&
				expr.type !== "StringLiteral" &&
				expr.type !== "NumericLiteral" &&
				expr.type !== "BooleanLiteral"
			)
				return null;
			continue;
		}
		if (expr?.type !== "ObjectExpression") return null;
		for (const prop of expr.properties) {
			if (prop.type !== "ObjectProperty" || prop.computed || prop.shorthand) return null;
			const { key, value } = prop;
			const field = key.type === "Identifier" ? key.name : key.type === "StringLiteral" ? key.value : null;
			if (!field || field === "__proto__" || values.has(field)) return null;
			if (value.type === "StringLiteral" || value.type === "NumericLiteral") style[field] = value.value;
			else if (
				value.type === "UnaryExpression" &&
				value.operator === "-" &&
				value.argument.type === "NumericLiteral" &&
				value.argument.start === value.start! + 1
			)
				style[field] = -value.argument.value;
			else return null;
			if (typeof style[field] === "number" && !Number.isFinite(style[field])) return null;
			values.set(field, { start: value.start!, end: value.end! });
			tail = prop.end!;
		}
	}
	return { style, values, tail };
}

function unshifted(style: LayerStyle, root: boolean): boolean {
	for (const [key, value] of Object.entries(style)) {
		if (key === "display" && value === "contents") return false;
		if (key === "transform" && (root ? value !== "none" : !validStyle(key, value))) return false;
		if (key === "transformOrigin" && !centeredOrigin(value)) return false;
		if (/^(?:-?(?:webkit|moz|ms|o)-?transform|transform-|transformBox)/i.test(key)) return false;
		if (["translate", "scale", "rotate"].includes(key) && value !== "none") return false;
		if (key === "zoom" && value !== 1) return false;
		// inset: 0 也能覆盖子层的 left/top；不能同时依赖两份坐标。
		if (!root && key.startsWith("inset")) return false;
		const origin =
			root &&
			(key.startsWith("padding") || key.startsWith("inset") || ["top", "left", "right", "bottom"].includes(key));
		if (key.startsWith("margin") || origin) {
			if (value !== 0 && value !== "0" && value !== "0px") return false;
		}
	}
	return true;
}

function content(child: Child): boolean {
	if (child.type === "JSXExpressionContainer") return child.expression.type !== "JSXEmptyExpression";
	return child.type !== "JSXText" || !child.value.includes("\n") || child.value.trim() !== "";
}

function isStatic(child: Child): boolean {
	if (child.type === "JSXText") return true;
	if (child.type === "JSXExpressionContainer")
		return child.expression.type === "StringLiteral" || child.expression.type === "JSXEmptyExpression";
	return (
		child.type === "JSXElement" &&
		["span", "div", "img"].includes(tag(child) ?? "") &&
		!!readStyle(child) &&
		child.children.every(isStatic)
	);
}

function importedImage(element: Element, assets: ReadonlyMap<string, string>) {
	const src = imageSource(element);
	return src?.type === "Identifier" && assets.has(src.name);
}

function readCrop(image: Element, assets: ReadonlyMap<string, string>): StyleSource | null {
	if (tag(image) !== "img" || image.children.some(content) || !importedImage(image, assets)) return null;
	const css = readStyle(image);
	if (!css || css.style.position !== "absolute" || !unshifted(css.style, false)) return null;
	const { left, top, width, height, objectFit } = css.style;
	if (!validStyle("left", left) || !validStyle("top", top)) return null;
	if (width !== "100%" && (typeof width !== "number" || !validStyle("width", width))) return null;
	if (height !== "100%" && (typeof height !== "number" || !validStyle("height", height))) return null;
	if (objectFit !== undefined && !validStyle("objectFit", objectFit)) return null;
	if (css.style.objectPosition !== undefined && !validStyle("objectPosition", css.style.objectPosition)) return null;
	return css;
}

function readLayer(element: Element, index: number, assets: ReadonlyMap<string, string>, source: string): LayerSource | null {
	const css = readStyle(element);
	if (!css) return null;
	const { style } = css;
	if (
		style.position !== "absolute" ||
		!unshifted(style, false) ||
		!GEOMETRY.every((key) => typeof style[key] === "number" && validStyle(key, style[key]))
	)
		return null;
	const children = element.children.filter(content);
	if (!children.every(isStatic)) return null;
	const { line, column } = element.loc!.start;
	const layer: EditableLayer = { index, line, column, tag: tag(element) ?? undefined, style, kind: "shape" };
	for (const attr of element.openingElement.attributes) {
		if (attr.type !== "JSXAttribute" || attr.name.name !== "data-layer-name") continue;
		const name = attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr.value;
		if (name?.type === "StringLiteral" && name.value.length <= 128) layer.name = name.value;
	}
	const only = children.length === 1 ? children[0] : null;
	const literal = only?.type === "JSXExpressionContainer" ? only.expression : only;
	if (tag(element) === "img") {
		if (children.length || !importedImage(element, assets)) return null;
		layer.kind = "image";
	} else if (tag(element) === "div" && validStyle("overflow", style.overflow) && only?.type === "JSXElement") {
		const crop = readCrop(only, assets);
		if (crop) {
			layer.kind = "image";
			layer.crop = true;
			layer.style = { ...style };
			delete layer.style.objectFit;
			delete layer.style.objectPosition;
			if (crop.style.objectFit !== undefined) layer.style.objectFit = crop.style.objectFit;
			if (crop.style.objectPosition !== undefined) layer.style.objectPosition = crop.style.objectPosition;
			return { element, layer, css, crop };
		}
		layer.kind = "group";
	} else if (literal?.type === "StringLiteral" || literal?.type === "JSXText") {
		layer.kind = "text";
		layer.text = literal.value;
		const text = { start: literal.start!, end: literal.end!, raw: literal.type === "JSXText" };
		if (text.raw && /[\r\n]/.test(layer.text)) {
			// AST value 已解实体且 CRLF 被折叠，不能用它的长度推回源码区间。
			const raw = source.slice(text.start, text.end);
			text.start += /^\s*[\r\n][ \t]*/.exec(raw)?.[0].length ?? 0;
			text.end -= /[ \t]*[\r\n]\s*$/.exec(raw)?.[0].length ?? 0;
			layer.text = layer.text.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean).join(" ");
		}
		return { element, layer, css, text };
	} else if (children.length) {
		layer.kind = "group";
	}
	return { element, layer, css };
}

function scanFrame(source: string, tokens = false) {
	try {
		const file = parse(source, {
			sourceType: "module",
			plugins: ["jsx", "typescript"],
			attachComment: false,
			tokens,
		});
		const root = frameRoot(file.program);
		if (!root) return null;
		const style = readStyle(root)?.style;
		if (!style || style.position !== "relative" || !unshifted(style, true)) return null;
		const layers: LayerSource[] = [];
		const assets = imageBindings(file);
		let index = 0;
		for (const child of root.children) {
			if (!content(child) || (child.type === "JSXText" && !child.value.trim())) continue;
			// 组件/片段/表达式会产生零到多个 DOM 节点，不能再拿源码下标对应预览。
			if (child.type !== "JSXElement") return null;
			const name = tag(child);
			if (!name || name[0] < "a" || name[0] > "z" || ["title", "meta", "link", "style", "script"].includes(name))
				return null;
			const item = readLayer(child, index++, assets, source);
			if (item) layers.push(item);
		}
		return { source, file, root, layers, assets, count: index };
	} catch {
		return null;
	}
}

/** @internal 保留 AST 区间只用于同一版源码的结构操作，绝不跨版本复用。 */
export type LayerFrame = NonNullable<ReturnType<typeof scanFrame>>;

function scan(source: string): LayerSource[] {
	return scanFrame(source)?.layers ?? [];
}

export function parseLayers(source: string): EditableLayer[] {
	return scan(source).map(({ layer }) => layer);
}

/** Keep ASTs out of React state. Collect capabilities and the displayed list in one scan. */
export function inspectLayerSource(source: string | null, recursive = false) {
	const frame = source === null ? null : scanFrame(source);
	const layers = frame?.layers.map(({ layer }) => layer) ?? [];
	const structural = !!asStructure(frame);
	// Nested boxes use the live tree's global geometry, not the flat preview's direct-child indices.
	if (recursive && source !== null && (layers.some((layer) => layer.kind === "group") || elementRules(source)?.length !== 0 ||
		(frame && /flex|grid/.test(String(readStyle(frame.root)?.style.display))))) return { layers: [], structural: false, rendered: true };
	const flatImage = frame?.count === 1 && frame.root.children.some((child) => child.type === "JSXElement" && tag(child) === "img" && readStyle(child)?.style.position !== "absolute");
	const rendered = source !== null && !structural && !flatImage && (!frame || layers.length < frame.count);
	return { layers: rendered ? [] : layers, structural, rendered };
}

export function normalizeLayerPatch(layer: EditableLayer, patch: LayerPatch): LayerPatch {
	if (!patch.style) return patch;
	const style = { ...patch.style };
	if (layer.kind === "text") {
		if ((layer.style.display === "flex" || layer.style.display === "inline-flex") && style.textAlign !== undefined) {
			const column = String(layer.style.flexDirection).startsWith("column");
			const reverse = column ? layer.style.flexWrap === "wrap-reverse" : layer.style.flexDirection === "row-reverse";
			style[column ? "alignItems" : "justifyContent"] = style.textAlign === "center" ? "center" :
				(style.textAlign === "right") !== reverse ? "flex-end" : "flex-start";
		}
		// 插入换行后仍由 flex 控制对齐，但只有单行文字的贴框行高跟随高度。
		if (
			typeof style.height === "number" &&
			style.lineHeight === undefined &&
			(layer.style.display === "flex" || layer.style.whiteSpace === "pre") &&
			!/[\r\n]/.test(patch.text ?? layer.text ?? "") &&
			layer.style.lineHeight === `${layer.style.height}px`
		) {
			style.lineHeight = `${style.height}px`;
		}
	}
	if (Object.keys(style).some(key => /^border(?:Top|Right|Bottom|Left)?$/.test(key))) style.boxSizing = "border-box";
	return { ...patch, style };
}

export function patchLayer(source: string, index: number, patch: LayerPatch): string | null {
	return patchLayers(source, [{ index, patch }]);
}

export function acceptsPatch(layer: EditableLayer, patch: LayerPatch): boolean {
	return (
		isValidLayerPatch(patch) &&
		(patch.text === undefined || layer.text !== undefined) &&
		((patch.style?.objectFit === undefined && patch.style?.objectPosition === undefined) || layer.kind === "image") &&
		(layer.kind !== "group" || Object.keys(patch.style ?? {}).every((key) => GROUP_KEYS.has(key)))
	);
}

function styleEdits(css: StyleSource, style: LayerStyle) {
	const edits: (Range & { value: string })[] = [];
	const additions: string[] = [];
	for (const [key, value] of Object.entries(style)) {
		if (css.style[key] === value) continue;
		const range = css.values.get(key);
		if (range) edits.push({ ...range, value: literal(value) });
		else additions.push(`${literal(key)}:${literal(value)}`);
	}
	if (additions.length) edits.push({ start: css.tail, end: css.tail, value: `,${additions.join(",")}` });
	return edits;
}

// 月维原图靠负偏移裁剪。只有主动切换适配模式或换图才让内图随框缩放。
function fitEdits(crop: StyleSource, objectFit: string | number) {
	return styleEdits(crop, { left: 0, top: 0, width: "100%", height: "100%", objectFit });
}

function editsFor(target: LayerSource, patch: LayerPatch) {
	const { layer, css, crop, text } = target;
	patch = normalizeLayerPatch(layer, patch);
	const style = patch.style ?? {};
	const { objectFit, objectPosition, ...outer } = style;
	const edits = styleEdits(css, crop ? outer : style);
	if (crop && objectFit !== undefined) edits.push(...fitEdits(crop, objectFit));
	if (crop && objectPosition !== undefined) edits.push(...styleEdits(crop, { objectPosition }));
	if (patch.text !== undefined && patch.text !== layer.text) {
		if (!text) return null;
		const value = literal(patch.text);
		edits.push({ ...text, value: text.raw ? `{${value}}` : value });
	}
	return edits;
}

/** Validate the whole selection against one AST. DOM indices can have holes. */
export function patchLayers(source: string, patches: readonly IndexedPatch[]): string | null {
	if (!Array.isArray(patches)) return null;
	if (!patches.length) return source;
	const targets = new Map(scan(source).map((item) => [item.layer.index, item]));
	const edits: (Range & { value: string })[] = [];
	for (const entry of patches) {
		if (!entry || !Number.isInteger(entry.index)) return null;
		const target = targets.get(entry.index);
		if (!target || !acceptsPatch(target.layer, entry.patch)) return null;
		targets.delete(entry.index);
		const changes = editsFor(target, entry.patch);
		if (!changes) return null;
		edits.push(...changes);
	}
	// Assemble backwards so no range depends on the length of an earlier replacement.
	let end = source.length;
	const parts: string[] = [];
	for (const edit of edits.sort((a, b) => b.start - a.start)) {
		parts.push(source.slice(edit.end, end), edit.value);
		end = edit.start;
	}
	parts.push(source.slice(0, end));
	return parts.reverse().join("");
}

export function canEditLayerStructure(source: string): boolean {
	return asStructure(scanFrame(source)) !== null;
}

export function replaceLayerImage(source: string, index: number, asset: string): string | null {
	if (!Number.isInteger(index) || index < 0) return null;
	const frame = asStructure(scanFrame(source, true));
	const target = frame?.layers[index];
	if (!frame || target?.layer.kind !== "image") return null;
	const { crop } = target;
	return replaceImage(frame, index, asset, crop ? fitEdits(crop, crop.style.objectFit ?? "cover") : []);
}

export function insertLayer(source: string, spec: LayerSpec, atIndex?: number): string | null {
	if (!validFields(spec, (key) => GEOMETRY.includes(key) || ["kind", "text", "asset", "textSizing"].includes(key))) return null;
	if (!GEOMETRY.every((key) => typeof Reflect.get(spec, key) === "number" && validStyle(key, Reflect.get(spec, key)))) return null;
	const frame = asStructure(scanFrame(source, true));
	return frame && insert(frame, spec, atIndex);
}

export function deleteLayers(source: string, indices: readonly number[]): string | null {
	const frame = asStructure(scanFrame(source));
	return frame && remove(frame, indices);
}

type Offset = { x: number; y: number };

export function duplicateLayers(source: string, indices: readonly number[], offset?: Offset): string | null {
	return pasteLayers(source, source, indices, offset);
}

export function pasteLayers(
	source: string,
	fromSource: string,
	indices: readonly number[],
	offset?: Offset,
): string | null {
	if (offset !== undefined && !validFields(offset, (key) => key === "x" || key === "y")) return null;
	const frame = asStructure(scanFrame(source, source !== fromSource));
	const from = source === fromSource ? frame : asStructure(scanFrame(fromSource));
	return frame && from && cloneSelection(frame, from, indices, readStyle, offset);
}

export function reorderLayer(source: string, fromIndex: number, toIndex: number): string | null {
	const frame = asStructure(scanFrame(source));
	return frame && reorder(frame, fromIndex, toIndex);
}

/** order[新 DOM 下标] 是变更前的 DOM 下标，可直接交给 layerTransition。 */
export function reorderLayers(
	source: string,
	indices: readonly number[],
	mode: "front" | "back" | "raise" | "lower",
): { source: string; order: number[] } | null {
	const frame = asStructure(scanFrame(source));
	return frame && reorderSelection(frame, indices, mode);
}

export function renameLayer(source: string, index: number, name: string): string | null {
	const frame = asStructure(scanFrame(source));
	return frame && rename(frame, index, name);
}
