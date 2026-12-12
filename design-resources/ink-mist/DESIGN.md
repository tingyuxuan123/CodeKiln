---
system: ink-mist
name: Ink Mist
category: editorial
vibe: light
tagline-en: Ink-wash mist, vertical brush calligraphy and one cinnabar seal
tagline-zh: 水墨晕染、竖排书法与一枚朱砂印的东方留白风
author: EnsoCode
license: MIT
---

# Ink Mist

A worked example ships alongside this spec as `demo.html`: the home page of 露白茶舍, a fictional tea house celebrating the 白露 solar term, followed by its seasonal notes, a tea menu, the rules of the style and a set of off-style counter-examples.

## Atmosphere

A hanging scroll at dawn. The top of the page is bare rice paper; a soft vermilion sun sits high on one side, a few geese cross the sky in thin brush strokes, and a spray of bamboo leans in from a corner. Below, the paper dissolves into layered grey mist: distant ochre peaks, then ridge after ridge of cooler grey, each nearer layer a step darker, with a pale river winding through.

The title is written, not typeset: two or three large brush characters set vertically, the largest thing on the page by far, with a small cinnabar seal tucked beside them. A short classical line runs in thin vertical columns next to the title, framed by hairlines. Everything else is quiet, generous white space.

Fits cultural and seasonal pages (solar terms, festivals), tea, wine, incense and craft brands, museums and exhibitions, poetry, literature and reading apps, wellness and retreat sites, and gift or packaging campaigns. A poor fit for dense dashboards, developer tools, finance tables and anything that must feel fast or technical.

## Color roles

Frames take colour from the tokens in `theme.css`.

- `surface` is rice paper, the ground of every screen. `surface-raised` is a slightly whiter sheet for an inset note; it never casts a shadow.
- `surface-foreground` / `primary` / `ink` is 焦墨, the darkest ink: titles, calligraphy, body text and the solid primary button (`primary-foreground` on it).
- The ink scale `ink-thick`, `ink-mid` (= `muted`), `ink-light`, `ink-faint` gives the five ink tones. Secondary text uses `muted`; `ink-light` and `ink-faint` are for brush strokes, hairlines and distant birds, never for text.
- `mist-far` → `mist` → `mist-near` → `mist-deep` paint the landscape layers from far to near. Nearer is darker. They are backgrounds and shapes, not text colours.
- `ochre` is the one warm earth tone, only for the farthest peaks.
- `sun` with `sun-glow` is the single round sun: one per screen, soft edged, never a button or icon colour.
- `seal` / `accent` (朱砂 cinnabar) is the only saturated colour. It is reserved for seal stamps, the one active state (current tab, selected date) and genuine emphasis on one word. `seal-foreground` is the paper-white character inside a seal.
- `danger` is a darker cinnabar for real errors only.
- `border` is a 14% ink hairline: vertical rules beside poems, row dividers in lists, the frame of an input.

At any one time the screen is about 85% paper and mist, 14% ink, 1% red.

## Typography

- Brush face: `font-brush` (Ma Shan Zheng, `@fontsource/ma-shan-zheng`). For the title, section headings and large numerals only: 2–4 characters, set big (120–180px for the hero title, 40–56px for section heads, 56–72px numerals). Usually vertical (`writing-mode: vertical-rl`). Never for sentences, labels, buttons or anything below 32px.
- Serif face: `font-serif` (Noto Serif SC, `@fontsource/noto-serif-sc`, weights 400 and 600). Everything readable: vertical poem columns (18–22px, letter-spacing `tracking-vertical`), body text (16–17px on desktop, 15px on phone, `leading-prose`), nav, buttons, list items and prices.
- Sans face: `font-sans` only for tiny utility text (form hints, legal lines) at 12–13px.
- Classical lines and quotes go vertically in one to three columns, read right to left, each column framed by a `border` hairline on its left.
- Latin and numerals ride inside the serif. Use full-width Chinese punctuation (，。、「」) in Chinese copy.

## Spacing & layout

- The page breathes: section padding 120–160px on desktop, at least 40% of the first screen left as empty paper or soft mist.
- Hero: the upper half is paper with the sun (left or right third), sparse birds and a corner of bamboo; the lower 45–55% is the misty landscape, layered peaks with mist bands between them. The brush title stands near the centre-left, vertical; the poem columns sit just to its right; a short intro and the actions sit in the open right third.
- One or two long, very thin diagonal hairlines (`border`, 1px) may cross behind the title, like a scroll's ruling. They never box anything.
- Content below the hero stays on paper. Sections are separated by space and introduced by a brush heading with a small seal; lists use hairline dividers, not cards.
- Alignment is asymmetric. Prefer a narrow text column (max 28–32em for prose) beside a large empty field over a centred, symmetric grid.
- Phone: the hero becomes one tall column, sun and title in the upper paper, landscape at the bottom; the title stays vertical at about 96px, the poem drops to one column beside it, actions follow below the landscape.

## Components

- **Seal (印章):** a small square or upright rectangle in `seal`, `radius-seal`, with 2–4 characters in `seal-foreground` set in the serif at 11–14px (vertical for 2-character seals). Slightly rotated (−3° to 3°) is fine. At most two seals per screen: one by the title, one optional maker's mark.
- **Brush title:** `font-brush`, vertical, in `ink`, with a seal next to the second character.
- **Poem columns:** serif, vertical, 18–22px, `tracking-vertical`, hairline on the left of each column.
- **Primary button:** solid `primary` ink rectangle, `primary-foreground` serif text 15px with letter-spacing 0.2em, square corners, 44–48px tall, no shadow. Hover deepens nothing; it gains a thin `seal` underline 4px below.
- **Quiet action:** serif text in `ink` with a 1px `ink` underline offset 6px, followed by a short brush-like arrow (──→).
- **Nav:** one row of serif text 13–14px in `muted`, letter-spacing 0.2em, separated by a middle dot; the current item in `ink` with a tiny `seal` dot under it.
- **List / menu row:** serif name 18px, one line of `muted` description, value right-aligned with tabular figures, `border` hairline between rows.
- **Numerals:** Chinese numerals (一、二、三) in the brush face as section or step markers.
- **Pictures:** cranes, bamboo, reeds, lotus, birds and figures must be real ink-wash paintings (via `vetd_assets` or `generate_image`, saved into `assets/`, paper or transparent background). Mist, peaks, the sun and the river may be drawn with layered shapes and soft gradients. Never use flat vector clip art or emoji for the painted subjects.
- **Focus:** `shadow-focus`, a 1px cinnabar ring outside a paper gap.

## Motion

Slow and atmospheric. Mist layers may drift horizontally by 20–40px over 20s or more. Content fades in like ink soaking into paper: opacity plus a 2–4px blur clearing over `duration-ink` with `ease-ink`; mist and landscape over `duration-mist`. No bounces, no springs, no scale pops. Under `prefers-reduced-motion`, nothing moves and content appears at once.

## Don't

- No rounded cards, no drop shadows, no glassmorphism. Paper is flat; depth is mist.
- No saturated colour other than the cinnabar seal; no blue, green or gold accents, no colourful gradients. The sun is the only soft warm gradient.
- No more than two seals per screen, and no red for decoration, icons or large fills.
- No brush face for body text, buttons or labels, and no brush text under 32px.
- No horizontal title where a vertical one fits; no centred symmetric three-card feature rows.
- No crowded screens: never fill the paper edge to edge with content.
- No flat vector or cartoon cranes, bamboo or mountains; painted subjects are real ink pictures.
- No stock watermarks or copied poster artwork; compose new scenes in the style.
