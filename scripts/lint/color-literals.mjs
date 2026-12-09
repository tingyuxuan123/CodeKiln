#!/usr/bin/env node
/**
 * 颜色字面量门禁：主题令牌之外不允许出现直接的颜色值。
 *
 * 规则（与 Kettu 的三道闸同一思路，但按本仓库的样式结构收紧）：
 * - 声明 `--*` 的块是唯一合法位置——那里就是令牌定义本身。
 * - 其它声明里出现 hex、`rgb()/rgba()/hsl()/hsla()`，或整个值就是具名颜色，都算违规。
 *   `color-mix(in oklch, var(--brand) 85%, black)` 这类「以 token 为主、具名为辅」的
 *   写法不在字面量禁令内：它表达的是对主题色的运算，不是另起一个颜色。
 * - vendored 子系统（默认导出的设计画布样式）不参与扫描。
 * - 确需保留的一次性装饰色登记在 ALLOWED_LITERALS，按「文件 + 选择器 + 属性」精确放行；
 *   清单只减不增，新增即意味着本该先定义令牌。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';

const ROOT = path.resolve(import.meta.dirname, '../..');

/** 单独编译、不属于应用主题体系的目录。 */
export const VENDORED_DIRS = ['src/renderer/features/design/vetta'];

const SCAN_EXTENSIONS = ['.css', '.html'];

const HEX = /#[0-9a-f]{3,8}\b/i;
const COLOR_FUNCTION = /\b(?:rgba?|hsla?)\(/i;
const BARE_NAMED =
  /^(?:white|black|red|green|blue|gray|grey|silver|maroon|navy|teal|olive|purple|orange|yellow|aqua|fuchsia|lime)$/i;

/**
 * 已有的存量豁免。每一条都是「应当提升为令牌、但这次不改视觉」的登记项；
 * 修好一条就删一条，测试会要求理由非空。
 */
export const ALLOWED_LITERALS = [
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-skeleton',
    prop: 'background',
    reason: 'Open Vetta monoTheme 的骨架底色，与生成图区域的对比度绑定，不属于应用主题',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-skeleton',
    prop: 'border-color',
    reason: '同上，生成图骨架的细描边',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-label',
    prop: 'color',
    reason: '压在图上的白色标签，颜色由图像决定而不是主题',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-label',
    prop: 'text-shadow',
    reason: '压在图上的文字阴影，需要与图像亮度对抗',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-label > svg',
    prop: 'filter',
    reason: '同上，图标投影保证在任何图像上都可读',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-action',
    prop: 'background',
    reason: '浮在生成图上的操作条，底色是半透明黑而不是主题面板',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-action',
    prop: 'color',
    reason: '同上，操作条文字固定为白',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-action:hover',
    prop: 'background',
    reason: '操作条悬停时把半透明黑加深一档，不引入主题面板色',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-action:hover',
    prop: 'color',
    reason: '操作条悬停时不换字色，固定白以保证在深色底上的可读性',
  },
  {
    file: 'src/renderer/styles/shared.css',
    selector: '.imagegen-action:focus-visible',
    prop: 'outline',
    reason: '压在图上的焦点环固定为白，跟随主题色会在亮图上消失',
  },
  {
    file: 'src/renderer/styles/globals.css',
    selector: '.browser-agent-glow',
    prop: 'border-image',
    reason: 'Agent 持有浏览器 tab 时的渐变描边，语义是「agent 在控制」，不随主题',
  },
  {
    file: 'src/renderer/styles/globals.css',
    selector: '.browser-agent-glow',
    prop: 'box-shadow',
    reason: '同上，内发光用同一组渐变色的混合值',
  },
  {
    file: 'src/renderer/styles/globals.css',
    selector: '.browser-stage-checker',
    prop: 'background-color',
    reason: '透明背景的棋盘格底，与主题无关，必须保持中性白',
  },
  {
    file: 'src/renderer/styles/globals.css',
    selector: '.browser-stage-checker',
    prop: 'background-image',
    reason: '同上，棋盘格的两条渐变',
  },
  {
    file: 'src/renderer/styles/cloudLight.css',
    selector:
      "html[data-light-palette='cloud-light'] [data-slot='chat-view'] .group\\/user > .bg-muted ::selection",
    prop: 'background-color',
    reason: '用户消息气泡内的选区叠色，需要压在 --muted 上而不是画布上',
  },
  {
    file: 'src/renderer/styles/cloudLight.css',
    selector:
      "html[data-light-palette='cloud-light'] [data-slot='composer'] button.bg-brand:disabled",
    prop: 'background-color',
    reason: '发送键禁用态的中性灰，方案内已有对应的 --cloud-send-inactive 文字色，待一并提令牌',
  },
  {
    file: 'src/renderer/styles/kettuLight.css',
    selector:
      "html[data-light-palette='kettu-light'] [data-slot='composer'] button.bg-brand:disabled",
    prop: 'background-color',
    reason: '同 cloud-light：禁用态中性叠色，待与 --kettu-send-inactive 一起提令牌',
  },
];

const normalizeSelector = (selector) => selector.replace(/\s+/g, ' ').trim();

/** 仓库相对路径统一成 posix：豁免清单与 vendored 前缀都按 `/` 书写。 */
export const toRepoPath = (relative) => relative.split(path.sep).join('/');

const allowedFor = (file, selector, prop) =>
  ALLOWED_LITERALS.some(
    (entry) => entry.file === file && entry.selector === selector && entry.prop === prop
  );

function hasLiteral(value) {
  const text = value.trim();
  if (HEX.test(text) || COLOR_FUNCTION.test(text)) return true;
  return BARE_NAMED.test(text);
}

function declarationsOf(rule) {
  return (rule.nodes ?? []).filter((node) => node.type === 'decl');
}

/**
 * 扫描一段 CSS 文本。`file` 用于命中允许清单，需要与清单里的写法一致（仓库相对路径）。
 * 返回 `{ file, line, selector, prop, value }` 列表。
 */
export function scanCss(css, { file }) {
  const violations = [];
  const tree = postcss.parse(css, { from: file });

  const check = (node, selector) => {
    if (node.type !== 'decl') return;
    if (node.prop.startsWith('--')) return;
    if (!hasLiteral(node.value)) return;
    const normalized = normalizeSelector(selector);
    if (allowedFor(file, normalized, node.prop)) return;
    violations.push({
      file,
      line: node.source?.start.line ?? 0,
      selector: normalized,
      prop: node.prop,
      value: normalizeSelector(node.value),
    });
  };

  tree.walkRules((rule) => {
    for (const node of declarationsOf(rule)) check(node, rule.selector);
  });
  // 顶层直接写的声明（不在规则里）同样受约束。
  for (const node of tree.nodes ?? []) check(node, '(top level)');

  return violations;
}

function* walkFiles(dir, { skip }) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    const relative = toRepoPath(path.relative(ROOT, full));
    if (skip.some((prefix) => relative === prefix || relative.startsWith(`${prefix}/`))) continue;
    const stats = statSync(full);
    if (stats.isDirectory()) yield* walkFiles(full, { skip });
    else if (SCAN_EXTENSIONS.includes(path.extname(name))) yield full;
  }
}

/** 扫描若干仓库相对目录；HTML 只做整文 hex 检查（当前没有，留作防线）。 */
export async function scanFiles(dirs = ['src/renderer']) {
  const skip = [...VENDORED_DIRS, 'node_modules', 'dist', 'out'];
  const violations = [];
  for (const dir of dirs) {
    for (const full of walkFiles(path.join(ROOT, dir), { skip })) {
      const file = toRepoPath(path.relative(ROOT, full));
      const text = readFileSync(full, 'utf8');
      if (path.extname(full) === '.css') {
        violations.push(...scanCss(text, { file }));
        continue;
      }
      for (const [index, line] of text.split('\n').entries()) {
        if (!HEX.test(line) && !COLOR_FUNCTION.test(line)) continue;
        violations.push({
          file,
          line: index + 1,
          selector: '(html)',
          prop: '',
          value: line.trim(),
        });
      }
    }
  }
  return violations;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const violations = await scanFiles(['src/renderer']);
  if (violations.length === 0) {
    console.log(`颜色字面量：0 处违规（存量豁免 ${ALLOWED_LITERALS.length} 条）`);
    process.exit(0);
  }
  for (const violation of violations) {
    console.error(
      `${violation.file}:${violation.line} ${violation.selector} { ${violation.prop}: ${violation.value} }`
    );
  }
  console.error(
    `\n颜色字面量：${violations.length} 处违规。把颜色定义成主题令牌，再在声明里引用 var(--token)。`
  );
  process.exit(1);
}
