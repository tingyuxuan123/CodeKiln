import { parse } from "@babel/parser";
import { composeTranslate, type ElementLayer, validElementRule, validElementSource, validElementText } from "@design-engine/src/element-styles";
import { centeredOrigin, imageBindings, imageSource, literal } from "./layer-mutations";
import type { LayerPatch, LayerStyle } from "./layer-source";
import { validStyle } from "./layer-style";

type Statement = ReturnType<typeof parse>["program"]["body"][number];
type Expression = Extract<Statement, { type: "ExpressionStatement" }>["expression"];
type Tree = Extract<Expression, { type: "JSXElement" | "JSXFragment" }>;
type Element = Extract<Tree, { type: "JSXElement" }>;
type Attribute = Extract<Element["openingElement"]["attributes"][number], { type: "JSXAttribute" }>;
type Attributes = Map<string, Attribute>;
type Range = { start: number; end: number };
type Edit = Range & { value: string };
type Label = Range & { text: string; wrap: boolean };
type Action = "delete" | "earlier" | "later";

function range(node: { start?: number | null; end?: number | null }): Range {
	return { start: node.start!, end: node.end! };
}

function tag(element: Element) {
	const { name } = element.openingElement;
	return name.type === "JSXIdentifier" ? name.name : "";
}

function intrinsic(element: Element) {
	const name = tag(element);
	return !element.openingElement.typeParameters && /^[a-z][a-z0-9]*$/.test(name) &&
		!/^(script|style|title|meta|link|base|iframe|object|embed|template|noscript|html|head|body)$/.test(name);
}

function attributes(element: Element): Attributes | null {
	const attrs: Attributes = new Map();
	for (const attr of element.openingElement.attributes) {
		if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") return null;
		const name = attr.name.name;
		if (attrs.has(name) || ["data-vetd-source", "data-vetd-revision", "children", "dangerouslySetInnerHTML"].includes(name)) return null;
		attrs.set(name, attr);
	}
	return attrs;
}

function attrValue(attr?: Attribute) {
	return attr?.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr?.value;
}

type Component = Extract<Statement, { type: "FunctionDeclaration" }> | Extract<Expression, { type: "FunctionExpression" | "ArrowFunctionExpression" }>;
type Locals = ReadonlyMap<Element, Element>;

// Only unconditional returns, never follow arbitrary JS, attribute values, callbacks or map templates.
function returned(fn: Component): Tree | null {
	if (fn.async || fn.generator) return null;
	let expr = fn.body;
	if (expr.type === "BlockStatement") {
		const last = expr.body.at(-1);
		if (last?.type !== "ReturnStatement" || !last.argument) return null;
		if (expr.body.slice(0, -1).some((node) => !["VariableDeclaration", "FunctionDeclaration", "ExpressionStatement",
			"TSTypeAliasDeclaration", "TSInterfaceDeclaration", "EmptyStatement"].includes(node.type))) return null;
		expr = last.argument;
	}
	return expr.type === "JSXElement" || expr.type === "JSXFragment" ? expr : null;
}

// A source that happens to render once is not necessarily single-use. Require one
// private binding and one explicit call in the reachable JSX. Counting all identifier
// tokens also rejects shadowing, aliases, recursion and uses in hidden branches.
function frameTree(source: string) {
	const file = parse(source, { sourceType: "module", plugins: ["jsx", "typescript"], attachComment: false, tokens: true });
	const fn = file.program.body.find((s) => s.type === "ExportDefaultDeclaration")?.declaration;
	if (!fn || (fn.type !== "FunctionDeclaration" && fn.type !== "FunctionExpression" && fn.type !== "ArrowFunctionExpression")) return null;
	const root = returned(fn);
	if (!root) return null;
	const bindings = new Map<string, Component>();
	const scope = range(fn);
	const preludes = [{ start: scope.start, end: root.start! }];
	for (const stmt of [...file.program.body, ...(fn.body.type === "BlockStatement" ? fn.body.body : [])]) {
		if (stmt.type === "FunctionDeclaration" && stmt.id) bindings.set(stmt.id.name, stmt);
		if (stmt.type !== "VariableDeclaration" || stmt.kind !== "const") continue;
		for (const { id, init } of stmt.declarations) {
			if (id.type === "Identifier" && (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression")) bindings.set(id.name, init);
		}
	}
	const uses = new Map<string, number>();
	for (const token of file.tokens ?? []) {
		if ((token.type.label === "name" || token.type.label === "jsxName") && bindings.has(token.value)) {
			uses.set(token.value, (uses.get(token.value) ?? 0) + 1);
		}
	}
	const locals = new Map<Element, Element>();
	function follow(node: Tree) {
		if (node.type === "JSXElement" && !intrinsic(node)) {
			const name = tag(node);
			const binding = bindings.get(name);
			if (!binding || !/^[A-Z]/.test(name) || binding.params.length || uses.get(name) !== 2 ||
				!node.openingElement.selfClosing || node.openingElement.attributes.length || node.openingElement.typeParameters) return;
			if (binding.start! > scope.start && binding.end! < scope.end && (node.start! < scope.start || node.end! > scope.end)) return;
			const result = returned(binding);
			if (result?.type !== "JSXElement" || !intrinsic(result)) return;
			locals.set(node, result);
			preludes.push({ start: binding.start!, end: result.start! });
			follow(result);
			return;
		}
		if (node.type === "JSXElement" && !attributes(node)) return;
		for (const child of node.children) if (child.type === "JSXElement" || child.type === "JSXFragment") follow(child);
	}
	if (bindings.size) follow(root);
	return { file, root, locals, preludes };
}

type Target = { element: Element; attrs: Attributes; parent?: Tree; call?: Element; locals: Locals };

function locate(source: string, frameId: string, item: ElementLayer): Target | null {
	if (!validElementSource(item?.source) || item.instances !== 1 || !item.tag) return null;
	if (typeof frameId !== "string" || !frameId || frameId.startsWith("_")) return null;
	const file = `frames/${frameId}.tsx:`;
	if (!item.source.startsWith(file)) return null;
	function visit(node: Tree, locals: Locals, parent?: Tree, componentSlot = false): Target | null {
		if (node.type === "JSXElement") {
			const definition = locals.get(node);
			const call = definition ? node : undefined;
			if (definition) node = definition;
			const native = intrinsic(node);
			const { name } = node.openingElement;
			if (!native && name.type !== "JSXMemberExpression" && !(name.type === "JSXIdentifier" && /^[A-Z]/.test(name.name))) return null;
			const attrs = attributes(node);
			if (!attrs) return null;
			// Babel 中每个开标签独占一个行列对（行从 1、UTF-16 列从 0 开始）。
			const { line, column } = node.openingElement.loc!.start;
			if (`${file}${line}:${column}` === item.source) {
				if (!native || tag(node) !== item.tag) return null;
				return { element: node, attrs, parent: componentSlot ? undefined : parent, call, locals };
			}
			// 组件只允许下钻显式 children，不改变传入的数量与顺序。Fragment 不重置这个边界。
			componentSlot = !native;
		}
		for (const child of node.children) {
			if (child.type !== "JSXElement" && child.type !== "JSXFragment") continue;
			const found = visit(child, locals, node, componentSlot);
			if (found) return found;
		}
		return null;
	}
	try {
		const frame = frameTree(source);
		return frame && visit(frame.root, frame.locals);
	} catch {
		return null;
	}
}

// 与 JSX 编译时的行折叠一致。空白缩进行不属于文案，改写时仍保留在原处。
function jsxText(value: string) {
	const lines = value.replaceAll("\t", " ").split(/\r\n?|\n/);
	return lines.map((line, i) => {
		if (i) line = line.replace(/^ +/, "");
		if (i < lines.length - 1) line = line.replace(/ +$/, "");
		return line;
	}).filter(Boolean).join(" ");
}

function labels(source: string, { element, attrs }: Target, item: ElementLayer): Label[] | null {
	if (!validElementText(item.text) || attrs.has("contentEditable")) return null;
	if (item.placeholder) {
		if (tag(element) !== "input" && tag(element) !== "textarea") return null;
		const attr = attrs.get("placeholder");
		const value = attrValue(attr);
		return value?.type === "StringLiteral" && value.value === item.text
			? [{ ...range(value), text: value.value, wrap: value === attr?.value }] : null;
	}
	if (tag(element) === "input" || tag(element) === "textarea") return null;
	const slots: Label[] = [];
	let line = 0;
	for (const child of element.children) {
		if (child.type === "JSXElement") {
			if (tag(child) === "br") line++;
			else if (!child.openingElement.selfClosing && !["button", "svg"].includes(tag(child)) && child.children.length) return null;
			continue;
		}
		const node = child.type === "JSXExpressionContainer" ? child.expression : child;
		if (node.type === "JSXEmptyExpression") continue;
		if (node.type !== "StringLiteral" && node.type !== "JSXText") return null;
		const wrap = node.type === "JSXText";
		const text = wrap ? jsxText(node.value) : node.value;
		if (!text.trim()) continue;
		if (slots.length !== line) return null;
		let { start, end } = range(node);
		if (wrap) {
			const raw = source.slice(start, end);
			start += /^[ \t\r\n]*[\r\n][ \t]*/.exec(raw)?.[0].length ?? 0;
			end -= /[ \t]*[\r\n][ \t\r\n]*$/.exec(raw)?.[0].length ?? 0;
		}
		slots.push({ start, end, text, wrap });
	}
	return slots.length === line + 1 && slots.map((s) => s.text).join("\n") === item.text ? slots : null;
}

function textEdits(slots: Label[] | null, text: string): Edit[] | null {
	if (!slots) return null;
	const lines = slots.length === 1 ? [text] : text.split(/\r\n?|\n/);
	if (lines.length !== slots.length) return null;
	const edits: Edit[] = [];
	for (const [i, slot] of slots.entries()) {
		if (slot.text === lines[i]) continue;
		// 旧稿读取器按子串找 footer，用户文案中的相同片段不能伪造标记。
		const value = literal(lines[i]).replaceAll("// @vetd-element-styles ", "\\u002f/ @vetd-element-styles ");
		edits.push({ ...slot, value: slot.wrap ? `{${value}}` : value });
	}
	return edits;
}

function simpleValue(value: { type: string }) {
	return value.type === "StringLiteral" || value.type === "NumericLiteral";
}

// 不重印对象；与本次修改无关的值可以是表达式，目标值则必须是可单独替换的字面量。
function readStyle(attrs: Attributes) {
	const classValue = attrValue(attrs.get("className"));
	const className = classValue?.type === "StringLiteral" ? classValue : null;
	if (attrs.has("className") && !className) return null;
	const style = attrValue(attrs.get("style"));
	const values = new Map<string, Range & { property: Range; key: Range; current: string | number | undefined }>();
	if (!attrs.has("style")) return { className, values, tail: null };
	if (style?.type !== "ObjectExpression") return null;
	let tail = style.start! + 1;
	for (const prop of style.properties) {
		if (prop.type !== "ObjectProperty" || prop.computed || prop.shorthand) return null;
		const { key, value } = prop;
		const field = key.type === "Identifier" ? key.name : key.type === "StringLiteral" ? key.value : null;
		if (!field || field === "__proto__" || values.has(field)) return null;
		let current: string | number | undefined;
		if (value.type === "StringLiteral" || value.type === "NumericLiteral") current = value.value;
		else if (value.type === "UnaryExpression" && value.operator === "-" && value.argument.type === "NumericLiteral" &&
			value.argument.start === value.start! + 1) current = -value.argument.value;
		values.set(field, { ...range(value), property: range(prop), key: range(key), current });
		tail = prop.end!;
	}
	return { className, values, tail };
}

// 只认画框脚手架和 Tailwind 主题中的语义颜色。bg-base 是底色，text-base 却是字号。
const themeColors = new Set([
	"background", "bg", "canvas", "foreground", "surface", "surface-raised", "surface-foreground", "panel", "danger",
	"primary", "primary-foreground", "secondary", "secondary-foreground", "muted", "muted-foreground",
	"accent", "accent-foreground", "card", "card-foreground", "destructive", "destructive-foreground",
	"popover", "popover-foreground", "border", "ring", "input", "input-bar-bg", "chart-1", "chart-2", "chart-3", "chart-4", "chart-5",
]);
// 仅命中 Tailwind 默认色族的标准色阶；text-body-14 等自定义字号也会以数字结尾。
const paletteShade = /^(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe)-(?:50|[1-9]00|950)$/;

function themeConflict(base: string, style: LayerStyle) {
	const match = /^(text|bg)-([a-z0-9-]+)(?:\/.+)?$/.exec(base);
	if (!match) return false;
	const [, prefix, token] = match;
	const color = themeColors.has(token) || paletteShade.test(token);
	if (prefix === "text") return style.color !== undefined && color;
	return style.background !== undefined && (token === "base" || color);
}

// 只清理明确冲突的基础工具类；不把 text-left 误作颜色，也不删除 hover:/md: 等变体。
const utilities: Record<string, RegExp> = {
	color: /^text-(?:black|white|transparent|current|inherit|\[(?:#|color:|rgb|hsl|oklch).+\])(?:\/.+)?$/,
	background: /^(?:bg-(?:black|white|transparent|current|inherit|\[(?:#|color:|rgb|hsl|oklch|(?:linear|radial)-gradient).+\])(?:\/.+)?|bg-(?:gradient-to-|linear-|radial|conic-).*|(?:from|via|to)-.+)$/,
	fontSize: /^text-(?:xs|sm|base|lg|\d?xl|\[(?:length:)?[\d.]+(?:px|rem|em|%)\])$/,
	fontWeight: /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d+\])$/,
	letterSpacing: /^-?tracking-.+$/, opacity: /^opacity-.+$/, borderRadius: /^rounded(?:-.+)?$/,
	visibility: /^(visible|invisible|collapse)$/, textAlign: /^text-(left|right|center|justify|start|end)$/,
	lineHeight: /^leading-.+$/, fontStyle: /^(?:not-)?italic$/, textDecoration: /^(?:underline|overline|line-through|no-underline)$/,
	border: /^border(?:-(?!collapse|separate|spacing).+)?$/, boxShadow: /^shadow(?:-.+)?$/,
	width: /^w-.+$/, height: /^h-.+$/, paddingLeft: /^pl-.+$/, paddingRight: /^pr-.+$/, paddingTop: /^pt-.+$/, paddingBottom: /^pb-.+$/,
	minWidth: /^min-w-.+$/, minHeight: /^min-h-.+$/, maxWidth: /^max-w-.+$/, maxHeight: /^max-h-.+$/,
	display: /^(?:block|inline|inline-block|flex|inline-flex|grid|inline-grid|hidden|contents|flow-root)$/,
	flexDirection: /^flex-(?:row|col)(?:-reverse)?$/, flexWrap: /^flex-(?:wrap|wrap-reverse|nowrap)$/,
	justifyContent: /^justify-(?!items-|self-).+$/, alignItems: /^items-.+$/, alignSelf: /^self-.+$/,
	flexGrow: /^grow(?:-.+)?$/, flexShrink: /^shrink(?:-.+)?$/, gap: /^gap-.+$/, rowGap: /^gap-y-.+$/, columnGap: /^gap-x-.+$/,
	padding: /^p[xytrbl]?-.+$/, borderTop: /^border-t(?:-.+)?$/, borderBottom: /^border-b(?:-.+)?$/,
	borderRight: /^border-r(?:-.+)?$/, borderLeft: /^border-l(?:-.+)?$/, outline: /^outline(?:-(?!offset-).+)?$/,
	fontFamily: /^font-(?:sans|serif|mono|\[(?:family-name:)?["'a-zA-Z].+\])$/, textTransform: /^(?:uppercase|lowercase|capitalize|normal-case)$/,
	whiteSpace: /^whitespace-.+$/, overflowWrap: /^(?:break-(?:normal|words)|wrap-(?:break-word|anywhere|normal))$/,
	objectFit: /^object-(?:cover|contain|fill|none|scale-down)$/, objectPosition: /^object-(?:(?:top|bottom|center|left|right)(?:-\w+)?|\[.+\])$/,
	filter: /^-?(?:filter|blur|brightness|contrast|saturate|grayscale|hue-rotate)(?:-.+)?$/, backdropFilter: /^backdrop-(?:blur|filter)(?:-.+)?$/,
	mixBlendMode: /^mix-blend-.+$/, overflow: /^overflow-.+$/, boxSizing: /^box-(?:border|content)$/,
};

function cleanClasses(value: string, style: LayerStyle) {
	const patterns = Object.keys(style).map((field) => utilities[field]).filter(Boolean);
	const x = style.paddingLeft !== undefined && style.paddingRight !== undefined;
	const y = style.paddingTop !== undefined && style.paddingBottom !== undefined;
	if (x) patterns.push(/^px-.+$/);
	if (y) patterns.push(/^py-.+$/);
	if (x && y) patterns.push(/^p-.+$/);
	if (style.borderLeft !== undefined && style.borderRight !== undefined) patterns.push(/^border-x(?:-.+)?$/);
	if (style.borderTop !== undefined && style.borderBottom !== undefined) patterns.push(/^border-y(?:-.+)?$/);
	if (style.rowGap !== undefined && style.columnGap !== undefined) patterns.push(/^gap-.+$/);
	if (style.width !== undefined && style.height !== undefined) patterns.push(/^size-.+$/);
	return value.replace(/[^\r\n]+/g, (line) => {
		const next = line.replace(/\S+[ \t]?/g, (token) => {
			const base = token.trimEnd().replace(/^!|!$/g, "");
			return themeConflict(base, style) || patterns.some((pattern) => pattern.test(base)) ? "" : token;
		});
		return next === line ? line : next.trimEnd();
	});
}

type StyleSource = NonNullable<ReturnType<typeof readStyle>>;

// Only a literal, locally positioned layer can share the free-drawing controls.
// In particular, never replace a matrix, a displaced transform origin or a class transform.
function drawn(tagName: string, css: StyleSource) {
	const value = (field: string) => css.values.get(field)?.current;
	return /^(div|span|img|svg)$/.test(tagName) && !css.className?.value && value("position") === "absolute" &&
		["left", "top", "width", "height"].every((key) => validStyle(key, value(key))) &&
		[...css.values.keys()].every((key) => {
			if (key === "transform") return validStyle(key, value(key));
			if (key === "transformOrigin") return centeredOrigin(value(key) ?? "");
			if (["translate", "scale", "rotate"].includes(key)) return value(key) === "none";
			return !/^(inset|margin|right|bottom|zoom|transform|(?:webkit|moz|ms|o)transform)/i.test(key);
		});
}

export function isDrawnLayer(node: StaticJsxNode) {
	return drawn(node.tag, node.css);
}

// Older Studio versions appended backgroundImage:none, sometimes after other
// fields. Remove just that inert property and its comma; don't eat author comments.
function removeEmptyImage(source: string, css: StyleSource): Edit | null {
	const image = css.values.get("backgroundImage");
	if (image?.current !== "none") return null;
	const { start, end } = image.property;
	if (source.slice(start, end).includes("/")) return null;
	if (end !== css.tail) {
		const following = /^\s*,/.exec(source.slice(end));
		if (following) return { start, end: end + following[0].length, value: "" };
	}
	const preceding = /,\s*$/.exec(source.slice(0, start));
	return preceding ? { start: preceding.index, end, value: "" } : null;
}

function styleEdits(source: string, { element, attrs }: Pick<Target, "element" | "attrs">, item: ElementLayer, style: LayerStyle, framePaint = false): Edit[] | null {
	const css = readStyle(attrs);
	if (!css) return null;
	const { left = 0, top = 0, background, ...fields } = style;
	const edits: Edit[] = [];
	if (fields.transform !== undefined && (item.transformedParent || !drawn(tag(element), css))) return null;
	// CSSOM discards comments. Keep hidden-paint metadata in the instance rule so it
	// can be recovered after navigation. Frame paints are always read back from source.
	if (!framePaint && [background, fields.boxShadow].some(css => typeof css === "string" && css.includes("/*vetd-hidden:"))) return null;
	if (left || top) {
		if (item.inline || item.transformedParent || typeof item.translate !== "string") return null;
		const translate = composeTranslate(item.translate, Number(left), Number(top));
		if (!translate) return null;
		const existing = css.values.get("translate");
		if (existing && (typeof existing.current !== "string" ||
			composeTranslate(existing.current, 0, 0) !== composeTranslate(item.translate, 0, 0))) return null;
		// The gesture is a frame-space delta, not a new absolute origin. Keep
		// containing-block offsets, authored translations and intrinsic sizes intact.
		const absolute = css.values.get("position")?.current === "absolute" &&
			![...css.values.keys()].some((key) => /^(inset|right|bottom)/.test(key));
		if (absolute && ["left", "top"].every((key) => typeof css.values.get(key)?.current === "number")) {
			for (const [axis, delta] of Object.entries({ left, top })) {
				if (!delta) continue;
				const next = Number((Number(css.values.get(axis)!.current) + Number(delta)).toFixed(6));
				if (!validStyle(axis, next)) return null;
				fields[axis] = next;
			}
		} else fields.translate = translate;
	}
	if (framePaint && background !== undefined && !css.values.has("backgroundColor") && !css.values.has("backgroundImage")) {
		fields.background = background;
	} else if (framePaint && background !== undefined && css.values.has("backgroundImage")) {
		// Migrate only the exact legacy pair emitted below, never arbitrary author
		// longhands, quoted keys, reordered declarations, comments or image URLs.
		const image = css.values.get("backgroundImage")!;
		const color = css.values.get("backgroundColor");
		const paint = color ?? css.values.get("background");
		if (!paint || color && css.values.has("background") || !validStyle("color", paint.current)) return null;
		const prefix = color ? "backgroundColor: " : "background: ";
		const start = paint.start - prefix.length;
		if (source.slice(start, image.end) !== `${prefix}${literal(paint.current!)}, backgroundImage: "none"`) return null;
		edits.push({ start, end: image.end, value: `background: ${literal(background)}` });
	} else if (background !== undefined && !validStyle("color", background)) {
		const image = css.values.get("backgroundImage"), color = css.values.get("backgroundColor");
		if (image && (background !== "none" || image.current !== "none")) return null;
		if (color && (css.values.has("background") || !validStyle("color", color.current))) return null;
		if (image && !color && !css.values.has("background")) {
			// Keep the slot (and the original insertion point), even in a one-field object.
			edits.push({ ...image.key, value: "background" });
		} else {
			if (image) {
				const remove = removeEmptyImage(source, css);
				if (!remove) return null;
				edits.push(remove);
			}
			if (color) edits.push({ ...color.key, value: "background" });
			fields[color ? "backgroundColor" : "background"] = background;
		}
	} else if (background !== undefined) {
		if (css.values.has("background")) fields.background = background;
		if (!css.values.has("background") || css.values.has("backgroundColor")) fields.backgroundColor = background;
		if (css.values.has("backgroundImage") || /(?:^|\s)!?bg-\[(?:image:|url\()/.test(css.className?.value ?? "")) fields.backgroundImage = "none";
	}
	if (css.className) {
		const node = css.className;
		const value = cleanClasses(node.value, style);
		if (value !== node.value) {
			const start = node.start! + 1, end = node.end! - 1;
			// 转义序列或实体不能按解码后的字符下标切原文。
			if (source.slice(start, end) !== node.value) return null;
			edits.push({ start, end, value });
		}
	}
	const additions: string[] = [];
	for (const [key, value] of Object.entries(fields)) {
		const entry = css.values.get(key);
		if (!entry) {
			additions.push(`${key}: ${literal(value)}`);
			continue;
		}
		// 在原处写入会被后面的简写覆盖，不能通过重排用户的属性来改变优先级。
		const shorthand = key.startsWith("padding") ? "padding" : /^(font|lineHeight)/.test(key) ? "font" :
			/^border(Top|Right|Bottom|Left)$/.test(key) ? "border" : key.endsWith("Gap") ? "gap" : /^flex(Grow|Shrink)$/.test(key) ? "flex" : "";
		if (entry.current === undefined || (css.values.get(shorthand)?.start ?? 0) > entry.start) return null;
		if (entry.current !== value) edits.push({ ...entry, value: literal(value) });
	}
	if (additions.length) {
		const at = css.tail ?? element.openingElement.name.end!;
		const body = additions.join(", ");
		const value = css.tail === null ? ` style={{ ${body} }}` : (css.values.size ? ", " : "") + body;
		edits.push({ start: at, end: at, value });
	}
	return edits;
}

function isStatic(element: Element, locals: Locals, assets?: ReadonlyMap<string, string>): boolean {
	element = locals.get(element) ?? element;
	const attrs = attributes(element);
	if (!attrs || !intrinsic(element)) return false;
	for (const [name, attr] of attrs) {
		const value = attrValue(attr);
		if (!value || simpleValue(value) || value.type === "BooleanLiteral") continue;
		if (assets && tag(element) === "img" && name === "src" && value.type === "Identifier" && assets.has(value.name)) continue;
		if (name !== "style") return false;
		const css = readStyle(attrs);
		if (!css || [...css.values.values()].some((v) => v.current === undefined)) return false;
	}
	return element.children.every((child) => child.type === "JSXText" ||
		(child.type === "JSXExpressionContainer" && (child.expression.type === "JSXEmptyExpression" || simpleValue(child.expression))) ||
		(child.type === "JSXElement" && isStatic(child, locals, assets)));
}

/** Only explicit JSX children. Paths are revision-local, never DOM indexes supplied by a preview. */
export function staticJsxTree(source: string) {
	try {
		const frame = frameTree(source);
		if (frame?.root.type !== "JSXElement") return null;
		const { file, root, locals, preludes } = frame;
		const assets = imageBindings(file);
		// Unlike flat frames, a general frame can shadow an import in parameters,
		// destructuring or local declarations. Only trust unambiguous import bindings.
		if (assets.size) {
			for (const token of file.tokens ?? []) {
				if (assets.has(token.value) && preludes.some(({ start, end }) => token.start >= start && token.start < end)) assets.delete(token.value);
			}
		}
		const nodes = new Map<string, StaticJsxNode>();
		function visit(element: Element, path: string, parent: string | null, staticParent: boolean) {
			const definition = locals.get(element);
			const call = definition ? range(element) : undefined;
			if (definition) element = definition;
			const attrs = attributes(element);
			if (!attrs || !intrinsic(element)) return;
			const css = readStyle(attrs);
			const safe = staticParent || isStatic(element, locals, assets);
			const children: string[] = [];
			let plain = true;
			for (const child of element.children) {
				if (child.type === "JSXText" && !child.value.trim() || child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression") continue;
				if (child.type !== "JSXElement") { plain = false; continue; }
				const key = (path ? path + "." : "") + children.length;
				children.push(key);
				visit(child, key, path, safe);
			}
			if (!safe || !css) return;
			const style: LayerStyle = {};
			for (const [key, value] of css.values) if (value.current !== undefined) style[key] = value.current;
			const { line, column } = element.openingElement.loc!.start;
			const name = attrValue(attrs.get("data-layer-name"));
			const image = tag(element) === "img" && imageSource(element) && attrs.get("src")?.value;
			nodes.set(path, { ...range(element), element, call, attrs, path, parent, children, plain, tag: tag(element), line, column,
				image: image ? range(image) : undefined,
				className: css.className?.value ?? "", style, css, name: name?.type === "StringLiteral" ? name.value : undefined,
				nameRange: name?.type === "StringLiteral" ? range(attrs.get("data-layer-name")!.value!) : undefined,
				tagEnd: element.openingElement.name.end!, close: element.closingElement?.start ?? null });
		}
		visit(root, "", null, false);
		return { file, assets, nodes, eol: source.includes("\r\n") ? "\r\n" : "\n" };
	} catch { return null; }
}

export type StaticJsxNode = Range & {
	element: Element; attrs: Attributes;
	/** Structure edits in the parent act on the JSX call, not the function's return statement. */
	call?: Range;
	path: string; parent: string | null; children: string[]; plain: boolean; tag: string; line: number; column: number;
	className: string; style: LayerStyle; css: NonNullable<ReturnType<typeof readStyle>>; name?: string; nameRange?: Range;
	tagEnd: number; close: number | null; image?: Range;
};

/** Collect against the same parsed source; an earlier edit may shift later JSX columns. */
export function staticStyleEdits(source: string, node: StaticJsxNode, item: ElementLayer, style: LayerStyle) {
	return validElementRule({ key: item.key, style }) ? styleEdits(source, node, item, style) : null;
}

function siblings({ element, parent, call, locals }: Target) {
	if (!parent) return null;
	const nodes: Element[] = [];
	for (const child of parent.children) {
		if (child.type === "JSXText" && !child.value.trim()) continue;
		if (child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression") continue;
		if (child.type !== "JSXElement" || !isStatic(child, locals)) return null;
		nodes.push(child);
	}
	const index = nodes.indexOf(call ?? element);
	return { earlier: nodes[index - 1], later: nodes[index + 1] };
}

export function jsxElementCapabilities(source: string, frameId: string, item: ElementLayer) {
	const target = locate(source, frameId, item);
	const group = target && siblings(target);
	const text = !!target && !!labels(source, target, item);
	// 这里只说明有哪些编辑通道；实际写入前还得检查具体样式键是否是动态表达式。
	const direct = text || !!group || (!!target && !!readStyle(target.attrs));
	return { direct, text, delete: !!group, earlier: !!group?.earlier, later: !!group?.later };
}

function dataOnly(obj: unknown) {
	if (!obj || typeof obj !== "object" || Object.getPrototypeOf(obj) !== Object.prototype) return false;
	return Reflect.ownKeys(obj).every((key) => {
		const field = Object.getOwnPropertyDescriptor(obj, key);
		return typeof key === "string" && field?.enumerable && "value" in field;
	});
}

/** 只接受宿主手势的白名单补丁。测量结果不提供文件路径、源码区间或可拼接的 CSS。 */
export function patchJsxElement(source: string, frameId: string, item: ElementLayer, patch: LayerPatch | Action, scope?: "frame-paint"): string | null {
	const target = locate(source, frameId, item);
	if (!target) return null;
	const edits: Edit[] = [];
	if (typeof patch === "string") {
		const group = siblings(target);
		if (!group) return null;
		const a = range(target.call ?? target.element);
		if (patch === "delete") return source.slice(0, a.start) + source.slice(a.end);
		if (patch !== "earlier" && patch !== "later") return null;
		const other = group[patch];
		if (!other) return null;
		const b = range(other);
		edits.push({ ...a, value: source.slice(b.start, b.end) }, { ...b, value: source.slice(a.start, a.end) });
	} else {
		if (!dataOnly(patch) || Object.keys(patch).some((key) => key !== "text" && key !== "style")) return null;
		if (patch.style !== undefined && !dataOnly(patch.style)) return null;
		if (!validElementRule({ key: item.key, style: {}, ...patch })) return null;
		if (patch.text !== undefined) {
			const text = textEdits(labels(source, target, item), patch.text);
			if (!text) return null;
			edits.push(...text);
		}
		if (patch.style && Object.keys(patch.style).length) {
			const framePaint = scope === "frame-paint";
			if (framePaint && (patch.text !== undefined || patch.style.background === undefined || Object.keys(patch.style).length !== 1 ||
				staticJsxTree(source)?.nodes.get("")?.start !== target.element.start)) return null;
			const styles = styleEdits(source, target, item, patch.style, framePaint);
			if (!styles) return null;
			edits.push(...styles);
		}
	}
	for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
		source = source.slice(0, start) + value + source.slice(end);
	}
	return source;
}
