/**
 * 对比度门禁的两张表：应用自身主题令牌的 pair，与插件主题九色调色板的 pair。
 * 表是唯一来源，样式测试与运行时主题校验都读它，避免门禁与运行时各写一套阈值。
 */

import { type ContrastPair, type ContrastReport, contrastIssues } from './contrast';
import type { ThemePalette } from './theme/types';

/** 正文与大字号文本。 */
const TEXT = 4.5;
/** 非文本控件（描边、输入框、图标填充）。 */
const UI = 3;

/**
 * `src/renderer/styles/*.css` 里应用主题令牌的对比度要求。
 * 键是 CSS 自定义属性名，因此与样式源码逐字对应。
 */
export const TOKEN_PAIRS: readonly ContrastPair[] = [
  { fg: '--foreground', bg: '--background', min: TEXT, kind: 'text' },
  { fg: '--foreground', bg: '--card', min: TEXT, kind: 'text' },
  { fg: '--foreground', bg: '--panel', min: TEXT, kind: 'text' },
  { fg: '--foreground', bg: '--shell', min: TEXT, kind: 'text' },
  { fg: '--card-foreground', bg: '--card', min: TEXT, kind: 'text' },
  { fg: '--popover-foreground', bg: '--popover', min: TEXT, kind: 'text' },
  { fg: '--muted-foreground', bg: '--background', min: TEXT, kind: 'text' },
  { fg: '--muted-foreground', bg: '--panel', min: TEXT, kind: 'text' },
  { fg: '--muted-foreground', bg: '--muted', min: TEXT, kind: 'text' },
  { fg: '--secondary-foreground', bg: '--secondary', min: TEXT, kind: 'text' },
  // `--accent` 在多数浅色方案里是叠层（如 `rgb(0 0 0 / 4%)`），必须声明它压在哪。
  { fg: '--accent-foreground', bg: '--accent', base: '--panel', min: TEXT, kind: 'text' },
  { fg: '--primary-foreground', bg: '--primary', min: TEXT, kind: 'text' },
  { fg: '--destructive-foreground', bg: '--destructive', min: TEXT, kind: 'text' },
  { fg: '--success-foreground', bg: '--success', min: TEXT, kind: 'text' },
  { fg: '--warning-foreground', bg: '--warning', min: TEXT, kind: 'text' },
  { fg: '--info-foreground', bg: '--info', min: TEXT, kind: 'text' },
  { fg: '--brand-foreground', bg: '--brand', min: TEXT, kind: 'text' },
  // `--border` 是 1px 分隔细线（Kettu 的层次体系靠明度差），WCAG 1.4.11 只约束
  // 控件的边界，因此只有 `--input`（输入框描边）进表。
  { fg: '--input', bg: '--panel', min: UI, kind: 'ui' },
];

/**
 * 插件主题 `ThemePalette` 的对比度要求。字段名与 `ThemePalette` 一致。
 *
 * 只收「调色板层面能判断」的组合：正文压画布/面板/下沉面，次要文字压画布与面板，
 * 强调色是图标与填充。两处刻意不收：
 * - `textSubtle`：第三档辅助文字，多数真实主题按 3.5:1 左右设计，硬套 4.5 会拦住所有主题；
 *   它该由使用处的字号与语义单独决定。
 * - `borderStrong`：调色板只有一个描边档，判断不了它是分隔线还是控件边界，
 *   3:1 只对后者成立，交给具体控件去看。
 */
export const PALETTE_PAIRS: readonly ContrastPair[] = [
  { fg: 'text', bg: 'canvas', min: TEXT, kind: 'text' },
  { fg: 'text', bg: 'surface', min: TEXT, kind: 'text' },
  { fg: 'text', bg: 'sunken', min: TEXT, kind: 'text' },
  { fg: 'textMuted', bg: 'canvas', min: TEXT, kind: 'text' },
  { fg: 'textMuted', bg: 'surface', min: TEXT, kind: 'text' },
  { fg: 'accent', bg: 'canvas', min: UI, kind: 'ui' },
];

/**
 * 已知且被接受的偏差：门禁不因它们变红，但它们必须继续存在，也不会被悄悄忘记。
 * 一旦某项被修好，测试会报「记录已过期」，要求删掉这一行；
 * 一旦某项变得更糟（低于 `floor`），仍然报错——豁免不是无底洞。
 */
export interface ContrastDeviation {
  fg: string;
  bg: string;
  /** 接受这条偏差时的最低比值，低于它照样算违规。 */
  floor: number;
  /** 为什么暂时接受。 */
  reason: string;
}

export const KNOWN_TOKEN_PAIR_DEVIATIONS: readonly ContrastDeviation[] = [
  {
    fg: '--primary-foreground',
    bg: '--primary',
    floor: 3.7,
    reason:
      '白字压海洋蓝填充是 3.75:1，只够大字与非文本底线；主按钮里的 13px 小字仍不足 4.5:1，需调 --primary 深度',
  },
  {
    fg: '--warning-foreground',
    bg: '--warning',
    floor: 4,
    reason: '白字压琥珀填充 4.04:1，差 0.46；调深 --warning 会牵动警示条的观感，待单独确认',
  },
  {
    fg: '--brand-foreground',
    bg: '--brand',
    floor: 3.3,
    reason:
      '强调色填充上的图标与短标签，最差是狐狸橙 3.39:1；发送键是图标（3:1 达标），小字场景待逐处核对',
  },
  {
    fg: '--input',
    bg: '--panel',
    floor: 1.2,
    reason:
      '输入框描边是 16% 黑细线（1.21–1.73:1），远低于 WCAG 1.4.11 的控件 3:1；Kettu 细线体系的选择，需单独定色',
  },
];

/** 按 `ThemePalette` 校验一份插件主题调色板。 */
export function paletteContrastIssues(palette: ThemePalette): ContrastReport {
  return contrastIssues({ ...palette }, PALETTE_PAIRS);
}
