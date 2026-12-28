import { parse } from "@babel/parser";

export type LayerStyle = Record<string, string | number>;

export interface EditableLayer {
	/** 根元素 children 的下标，未开放编辑的 DOM 节点也占位。 */
	index: number;
	/** JSX 起始行（从 1 开始）；同一行可能有多个图层。 */
	line: number;
	kind: "text" | "shape" | "image" | "group";
	style: LayerStyle;
	text?: string;
}

export type LayerPatch = { style?: LayerStyle; text?: string };

const LIMIT = 100_000; // 与月维转换器的坐标范围一致
const GEOMETRY = ["left", "top", "width", "height"];
const GROUP_KEYS = new Set([...GEOMETRY, "opacity", "visibility"]);

function color(value: string): boolean {
	if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return true;
	const match = /^(rgba?)\(([^()]*)\)$/i.exec(value);
	if (!match) return false;
	const parts = match[2].split(",").map((part) => part.trim());
	if (parts.length !== (match[1].length === 4 ? 4 : 3)) return false;
	return parts.every((part, i) =>
		i === 3 ? /^(?:\d+|\d*\.\d+)$/.test(part) && Number(part) <= 1 : /^\d{1,3}$/.test(part) && Number(part) <= 255,
	);
}

function validStyle(key: string, value: unknown): boolean {
	if (typeof value === "number" && Math.abs(value) <= LIMIT) {
		switch (key) {
			case "left":
			case "top":
				return true;
			case "width":
			case "height":
			case "fontSize":
				return value > 0;
			case "borderRadius":
				return value >= 0;
			case "opacity":
				return value >= 0 && value <= 1;
			case "fontWeight":
				return value >= 1 && value <= 1000;
		}
	}
	if (typeof value !== "string" || value.length > 256) return false;
	switch (key) {
		case "visibility":
			return value === "hidden" || value === "visible";
		case "textAlign":
			return ["left", "center", "right", "justify"].includes(value);
		case "fontFamily":
			return value.split(",").every((part) => {
				const name = /^(["']?)([\p{L}\p{N} ._-]+)\1$/u.exec(part.trim());
				return Boolean(name?.[2].trim());
			});
		case "color":
		case "background":
			return color(value);
		case "border":
		case "outline": {
			if (value === "none") return true;
			const line = /^(\d+|\d*\.\d+)px +(?:solid|dashed|dotted) +(.+)$/.exec(value);
			return !!line && Number(line[1]) <= LIMIT && color(line[2]);
		}
		default:
			return false;
	}
}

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
type LayerSource = { layer: EditableLayer; css: StyleSource; text?: Range & { raw: boolean } };

function tag(element: Element): string | null {
	const { name } = element.openingElement;
	return name.type === "JSXIdentifier" ? name.name : null;
}

function frameRoot(source: string): Element | null {
	const { program } = parse(source, { sourceType: "module", plugins: ["jsx", "typescript"], attachComment: false });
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
		if (["transform", "translate", "scale", "rotate"].includes(key) && value !== "none") return false;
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

function readLayer(element: Element, index: number): LayerSource | null {
	const css = readStyle(element);
	if (!css) return null;
	const { style } = css;
	if (
		style.position !== "absolute" ||
		!unshifted(style, false) ||
		!GEOMETRY.every((key) => validStyle(key, style[key]))
	)
		return null;
	const children = element.children.filter(content);
	if (!children.every(isStatic)) return null;
	const layer: EditableLayer = { index, line: element.loc!.start.line, style, kind: "shape" };
	const only = children.length === 1 ? children[0] : null;
	const literal = only?.type === "JSXExpressionContainer" ? only.expression : only;
	if (tag(element) === "img") {
		if (children.length) return null;
		layer.kind = "image";
	} else if (style.overflow === "hidden" && only?.type === "JSXElement" && tag(only) === "img") {
		layer.kind = "image";
	} else if (literal?.type === "StringLiteral" || (literal?.type === "JSXText" && !literal.value.includes("\n"))) {
		layer.kind = "text";
		layer.text = literal.value;
		return { layer, css, text: { start: literal.start!, end: literal.end!, raw: literal.type === "JSXText" } };
	} else if (children.length) {
		layer.kind = "group";
	}
	return { layer, css };
}

function scan(source: string): LayerSource[] {
	try {
		const root = frameRoot(source);
		if (!root) return [];
		const style = readStyle(root)?.style;
		if (!style || style.position !== "relative" || !unshifted(style, true)) return [];
		const layers: LayerSource[] = [];
		let index = 0;
		for (const child of root.children) {
			if (!content(child) || (child.type === "JSXText" && !child.value.trim())) continue;
			// 组件/片段/表达式会产生零到多个 DOM 节点，不能再拿源码下标对应预览。
			if (child.type !== "JSXElement") return [];
			const name = tag(child);
			if (!name || name[0] < "a" || name[0] > "z" || ["title", "meta", "link", "style", "script"].includes(name))
				return [];
			const item = readLayer(child, index++);
			if (item) layers.push(item);
		}
		return layers;
	} catch {
		return [];
	}
}

export function parseLayers(source: string): EditableLayer[] {
	return scan(source).map(({ layer }) => layer);
}

// 替换后仍是单行 JS 字面量，不能让文本拼成 JSX 或改变后续月维图层行号。
function literal(value: string | number): string {
	return JSON.stringify(value)
		.replaceAll("<", "\\u003c")
		.replaceAll("\u2028", "\\u2028")
		.replaceAll("\u2029", "\\u2029");
}

export function patchLayer(source: string, index: number, patch: LayerPatch): string | null {
	if (!Number.isInteger(index) || index < 0 || !isValidLayerPatch(patch)) return null;
	const target = scan(source).find(({ layer }) => layer.index === index);
	if (!target) return null;
	const { layer, css, text } = target;
	const edits: (Range & { value: string })[] = [];
	const additions: string[] = [];
	for (const [key, value] of Object.entries(patch.style ?? {})) {
		if (layer.kind === "group" && !GROUP_KEYS.has(key)) return null;
		if (layer.style[key] === value) continue;
		const range = css.values.get(key);
		if (range) edits.push({ ...range, value: literal(value) });
		else additions.push(`${literal(key)}:${literal(value)}`);
	}
	if (additions.length) edits.push({ start: css.tail, end: css.tail, value: `,${additions.join(",")}` });
	if (patch.text !== undefined && patch.text !== layer.text) {
		if (!text) return null;
		const value = literal(patch.text);
		edits.push({ ...text, value: text.raw ? `{${value}}` : value });
	}
	// 后向应用，原始 AST 区间不受其他替换的长度影响。没有编辑时完整保留原串。
	for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
		source = source.slice(0, start) + value + source.slice(end);
	}
	return source;
}
