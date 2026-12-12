---
system: codekiln
name: CodeKiln
category: dev
vibe: light
tagline-en: Quiet paper-white coding workbench with Fox Orange focus
tagline-zh: 纸白工作区与狐狸橙焦点，克制精准的桌面编码工作台
author: EnsoCode
license: MIT
---

# CodeKiln

A crisp, quiet desktop AI coding workbench extracted from EnsoCode's default `kettu-light` + `fox` theme. A neutral `#f8f8f8` outer shell holds `#fcfcfc` navigation and `#ffffff` floating workbench panes separated by `6px` gaps and `1px` hairlines. Content, code, and agent process timelines stay calm in three-tier ink, while Fox Orange (`#f2581b`) appears only on live send, active controls, and focus rings.

A full worked example ships alongside this spec as `demo.html` (workbench shell, conversation timeline, process rail, code/diff panel, floating composer, and component token sheet).

## Atmosphere

Quiet precision over visual noise. Rather than heavy drop shadows, tinted sidebars, or saturated chrome, CodeKiln layers four subtle neutral luminances: `#f8f8f8` (icon rail / window shell), `#fcfcfc` (project & session sidebar), `#ffffff` (workspace, cards, popovers), and `#f4f4f5` (sunken pills, secondary controls, user prompt bubbles).

This restraint keeps multi-pane sessions—chat timelines, tool-call process rails, diffs, and terminals—legible over long sessions. Fits developer tools, agent cockpits, IDEs, settings consoles, and technical dashboards; a poor fit for marketing hero pages, editorial magazines, or playful consumer campaigns.

## Color roles

Frames take color from the tokens in `theme.css`.

- **Surfaces (4 neutral steps):**
  - `shell` (`#f8f8f8`): outer window backdrop and 56px icon rail.
  - `nav` (`#fcfcfc`): sidebar and settings navigation surface; one luminance step brighter than `shell` and one step dimmer than `surface`, separating cleanly without extra side borders.
  - `surface` / `surface-raised` (`#ffffff`): main workspace canvas, cards, and popovers; cards stay paper-white and separate via `1px solid border` hairlines.
  - `panel` (`#f4f4f5`): neutral secondary fill for segmented tracks, secondary buttons, and user message bubbles.
- **Ink hierarchy (3 tiers):**
  - `surface-foreground` / `primary` (`#1f1f1f`): headings, body text, solid primary buttons (`primary-foreground` `#ffffff`), and active monochrome icons. Never swap `primary` to orange or blue, or suggested cards and pickers flood the screen with color.
  - `muted` (`#5c5c5c`): secondary labels, metadata, inactive icons, and collapsible tool output.
  - `subtle` (`#686868`) & `faint` (`#949494`): timestamps, keyboard shortcuts, and disabled send icon.
- **Brand accent vs. selection (strict separation):**
  - `brand` / `accent` (`#f2581b`, Fox Orange, with `brand-foreground` `#ffffff`): strictly reserved for the active Send action, active toggles/checkboxes/radios, live running step ring, and focus rings (`shadow-focus`).
  - `hover` (`rgb(0 0 0 / 4%)`): transient pointer hover on rows and ghost buttons—never used for persistent active items.
  - `selection` (`rgb(0 0 0 / 6%)`) + `selection-border` (`rgb(0 0 0 / 16%)`): persistent active conversation rows, selected segmented pills, and active setting cards. Always neutral black alpha—never tinted orange.
- **Hairlines & semantic status:**
  - `border` (`rgb(0 0 0 / 10%)`): 1px card, pane, and divider hairlines.
  - `border-strong` (`rgb(0 0 0 / 16%)`): input controls, shortcut keycaps, and selection outlines.
  - `success` (`#2e7550`), `danger` (`#ac3b2d`), `warning` (`#936600`), `info` (`#48525f`) — all paired with `#ffffff` foreground on solid badges, or 12% alpha fill + semantic text on subtle badges.
- **Dark mode counterpart (reference only when building explicit dark views):**
  - Kettu Dark uses `#0e0e10` shell, `#141416` surface, `#212124` raised cards/popovers, `#2a2a2d` panel, `#e6e6e7` ink, `#ababad` muted, `rgb(255 255 255 / 12%)` hairlines, `rgb(255 255 255 / 8%)` selection, and `#f2581b` Fox Orange (`#ffffff` foreground).

## Typography

Base root scale is `14px`, while UI chrome and body text sit at `13px` (`calc(13rem / 14)`), `line-height: 1.4`, `font-feature-settings: "cv11"`.

- **UI & prose sans (`font-sans`):** `Inter` paired with system CJK weights (`PingFang SC`, `Microsoft YaHei`, `Noto Sans CJK SC`). In `.vetd` designs that install `@fontsource-variable/inter`, import `@fontsource-variable/inter/opsz.css` at the top of `theme.css` and set the leading family to `"Inter Variable"`.
- **Code & monospace (`font-mono`):** `JetBrains Mono` / `SF Mono` / `Menlo`. If `@fontsource-variable/jetbrains-mono` is installed in `.vetd`, set the leading family to `"JetBrains Mono Variable"`.
- **Scale:**
  - Window / pane headers & section labels: `13px`, weight `500`–`600`.
  - Sidebar items, tool rows, secondary UI: `12px`–`13px`, weight `400`–`500`.
  - Badges, keycaps, metadata timestamps: `11px` (`tabular-nums` for counts and line numbers).
  - Chat prose & user prompt bubbles: `14px`, `line-height: 1.7` (`24px` leading).
  - Composer textarea: `15px`.
  - Code blocks & diff lines: `12px`, `line-height: 1.55`.

## Spacing & layout

- **App Shell & Floating Workbench Cards:**
  - Left icon rail: `56px` (`--rail-width`) on `shell` (`#f8f8f8`).
  - Sidebar pane & split workspace panes float inside `shell` with `--workbench-gap` (`6px`) outer spacing and `--radius-2xl` (`12px`) corners, clipped by `overflow: hidden` and framed by `1px solid border`.
  - Aligned pane headers: `40px` (`--workbench-header`) height across chat tabs and right-side utility tabs so horizontal bottom hairlines align across panes.
- **Scale B Radii:**
  - `3.5px` (`radius-xs`): checkboxes, inline code pills.
  - `5px` (`radius-sm`): standard buttons (`32px` h), small buttons (`28px` h), menu items, badges (`4px`–`5px`).
  - `6px` (`radius-md`): option blocks, workspace segmented pills.
  - `8px` (`radius-lg`): dropdown menus, popovers, tool-call detail cards, toasts.
  - `10px` (`radius-xl`): floating composer card, modal dialogs, command palette.
  - `12px` (`radius-2xl`): outer floating workbench panes and sidebar card.
  - `9999px` (`radius-full`): user chat bubbles (or `16px` multi-line), status dots, switches, group chips.
- **Elevation:**
  - Flat cards never use large shadows; they rely on `1px` hairlines and surface luminance stepping.
  - Only the floating composer (`shadow-composer`), popovers/menus (`shadow-float`), tooltips (`shadow-tip`), and dialogs (`shadow-dialog`) cast crisp, low-opacity neutral shadows.

## Components

- **Icon rail button:** `36×36px` (`radius-md` `6px`), `muted` stroke icon (`18px`), `hover` tint on pointer, `selection` fill + `selection-border` when active.
- **Sidebar segmented switcher:** `panel` (`#f4f4f5`) track, `surface` (`#ffffff`) active pill with `shadow-card`.
- **Conversation row:** `34px` height, `radius-md` (`6px`), single-line truncated title in `13px`, status dot (`6px`) or subtle unread count (`tabular-nums`), active state uses `selection` (`rgb(0 0 0 / 6%)`).
- **User message bubble:** right-aligned, max width `86%`, `panel` (`#f4f4f5`) fill, `10px 16px` padding, `16px` radius, `14px / 24px` text.
- **Agent process rail:** compact rows (`12px`–`13px`) with a `1px` vertical rail (`rgb(0 0 0 / 8%)`) connecting consecutive tool icons; live step wraps its icon in a `10%` Fox Orange badge with subtle pulse; expanded details sit in a `radius-lg` (`8px`) bordered card (`bg-shell`).
- **Floating composer:** `radius-xl` (`10px`), `surface` (`#ffffff`) fill, `1px solid border`, `shadow-composer`, `focus-within` gains `shadow-focus` + `brand` border tint. Bottom toolbar holds model picker + permission badge on the left, attachment/voice + circular `28×28px` Send button on the right (`brand` `#f2581b` when ready, `rgb(0 0 0 / 6%)` + `faint` icon when empty).
- **Buttons & Badges:**
  - Primary button: `primary` (`#1f1f1f`) fill, `primary-foreground` (`#ffffff`), `32px` height (`28px` sm, `24px` xs), `6px` radius.
  - Secondary / Outline / Ghost buttons match `panel`, `border`, and `hover` respectively.
  - Badges: `20px` height (`18px` sm), `4px` radius, `11px` weight `500`; subtle semantic badges use 12% tint + full semantic ink.

## Motion

Crisp and purposeful, never bouncy or sluggish:
- Smooth deceleration curve: `cubic-bezier(0.22, 1, 0.36, 1)` (`--ease-smooth-out`).
- Quick UI transitions (hover, button state, menu close): `150ms` (`--duration-quick`).
- Menus, dropdowns, modals, tab indicators: `250ms` (`--duration-fast`).
- Live timeline process rows enter with a `200ms` `8px` vertical slide (`translate3d`); under `prefers-reduced-motion: reduce`, all motion collapses cleanly.

## Don't

- **Never flood the UI with Fox Orange (`#f2581b`)**: do not use it for active sidebar rows, header tabs, primary card borders, or every badge. Keep persistent selection neutral (`selection`).
- **Never swap `primary` to orange or blue**: `primary` is `#1f1f1f` ink so primary buttons and emphasis icons stay monochrome and calm.
- **Never flatten all surfaces to one `#ffffff` without contrast**: preserve the `shell` (`#f8f8f8`) → `nav` (`#fcfcfc`) → `surface` (`#ffffff`) → `panel` (`#f4f4f5`) stepping and `6px` workbench card gaps.
- **Never put heavy drop shadows on static cards or sidebar items**: reserve elevation for the floating composer, menus, tooltips, and dialogs.
- **Never pair soft pastel blobs, glassmorphism blurs, or thick borders (`>1px`)** with this aesthetic—it relies on crisp `1px` hairlines and optical density.
