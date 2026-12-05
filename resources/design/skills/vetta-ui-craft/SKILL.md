---
name: vetta-ui-craft
description: "Apply Vetta UI craft, typography, color, whitespace, and anti-AI-tell standards when building, polishing, or redesigning real frontend pages and components directly in the repository (React, Vue, Electron, HTML/CSS, Tailwind). Also guides translating a finished .vetd canvas design into production code."
---

# Vetta UI Craft (Production Codebase)

Use this skill when editing or redesigning **real frontend code in the user's repository**.
Unlike `vetta-ui-design` (which builds standalone `.vetd` canvas documents), here you work
directly inside the repo's existing framework, CSS tokens, component library, icon set, and
routing.

## Stay native to the repository

- **Do NOT apply `.vetd`-only rules to production files**: no `export const frame`, no
  `vetd_install`, no Iconify-only restriction if the repo already uses Lucide/Heroicons/etc.,
  and no `h-full` canvas-box constraint where real scrolling viewports belong.
- **Inspect existing tokens and primitives first**: read the project's theme variables, CSS
  tokens, shared button/card/dialog/form primitives, and adjacent screens before editing so the
  result feels native and cohesive rather than pasted in.
- **Preserve behavior**: do not break handlers, state, keyboard shortcuts, accessibility, or
  existing tests while upgrading the visual layer.

## Core Vetta craft principles (production adaptation)

1. **One thing seen first** — every screen or panel has one unmistakable visual focal point and
   primary action; demote secondary controls instead of giving every block equal weight.
2. **Space and alignment before lines and boxes** — separate groups with spacing, alignment, and
   subtle surface tone shifts first. Ask of every border, divider, and wrapper card what it does
   that whitespace cannot. Never nest card-in-card or add 3–6px colored side-stripes.
3. **Intentional color with restraint** — use the repo's semantic tokens; keep neutrals clean and
   tinted rather than harsh `#000`/`#fff` or raw Tailwind slate/indigo defaults; let the accent
   color mark only the primary action or active state. Always verify text/background contrast.
4. **Type with hierarchy** — at most 4 distinct text sizes per view with a clear weight/size step
   between levels. Use `tabular-nums` for numbers/metrics. Avoid italic headings and avoid
   repeating uppercase eyebrows above every section.
5. **Kill generated-UI tells** — no purple/blue gradient cards, no gradient headings, no aurora
   blobs, no decorative frosted glass over gradients, no colored glow shadows, no emoji standing
   in for icons, no 3-equal-icon-cards or 4-KPI-sparkline grids unless the data truly calls for
   them, and no invented fake metrics or placeholder names.
6. **Real states and CJK-safe copy** — cover hover, focus-visible, disabled, loading, empty, and
   error states. Keep button/tab/badge labels concise and prevent unintended two-line wrapping
   (especially for Chinese/CJK labels, which are wider than short English labels).

## Shared Vetta references (read on demand)

Read only the specific reference file(s) relevant to the page you are changing:

- Generated-UI anti-patterns: `../vetta-ui-design/references/taste/anti-patterns.md`
- Whitespace, borders, and rhythm: `../vetta-ui-design/references/taste/whitespace.md`
- Color roles, contrast, and tinted neutrals: `../vetta-ui-design/references/taste/color.md`
- Typography scale and pairing: `../vetta-ui-design/references/taste/typography.md`
- App screens, dashboards, and dense UI: `../vetta-ui-design/references/taste/app-screens.md`
- Surface craft and texture: `../vetta-ui-design/references/taste/texture.md`
- Interactive states and micro-details: `../vetta-ui-design/references/interaction.md`
- Visual verification checklist: `../vetta-ui-design/references/quality.md`

## Implementing from a `.vetd` canvas design

When the user asks to apply or implement a `.vetd` design into the repository:

1. Read `<design>.vetd/theme.css`, `<design>.vetd/DESIGN.md` (if present), the target
   `frames/*.tsx`, and any shared `components/` or `frames/_layout.tsx` they import.
2. Map the visual hierarchy, palette/tokens, spacing rhythm, typography scale, and layout onto
   the repository's actual styling system, components, icons, and real data/state bindings.
3. Strip every `.vetd`-only artifact (`export const frame`, mock-only router links, hardcoded
   canvas dimensions, placeholder demo arrays where live state exists).
4. Verify the implementation builds cleanly and check the rendered UI visually whenever browser
   or dev-server preview tools are available — inspect alignment, wrapping, contrast, and
   missing icons/tokens rather than trusting source code alone.
