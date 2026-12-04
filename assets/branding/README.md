# CodeKiln logo

`codekiln-mark.svg` is the only artwork source: a C and one dot, both vector, no
raster master and no hand-redrawn approximation downstream. Run
`node scripts/generate-app-icon.mjs` to regenerate every shipped asset; that script is
the only authoritative generator and renders each file straight from this path.

## Construction

A ring with a **96° opening facing right**, stroke thickness 110 on a 1024 grid
(outer radius 300, inner 190), and one 56-radius dot sitting in the middle of that
opening, exactly on the outer radius — its diameter (112) equals the ring thickness,
so the accent reads as a bead held in the mouth rather than a speck. The C is the
chamber; the dot is the only colour in the whole identity.

```
C   M712.74 734.94 A300 300 0 1 1 712.74 289.06
    L639.13 370.80 A190 190 0 1 0 639.13 653.20 Z
dot M756 512 a56 56 0 1 0 112 0 a56 56 0 1 0 -112 0 Z
```

Two attributes drive the generator:

- `data-box="212 212 656 600"` — the ink box of **everything including the dot**;
  the dot's outward bulge is what sets the box's width, so growing the dot widens it.
  Layers fit against this box, never against the square canvas; fitting the canvas
  makes the menu-bar glyph the wrong size. `parseArtwork` rejects artwork without a
  path, without a box, without an accent shape, or with a box outside the viewBox.
- `data-accent` — marks the one shape that takes the accent colour. The same shape
  is flattened to black in every monochrome layer.

## How the source becomes each asset

| Asset | Derivation |
|---|---|
| `build/icon.png`, `build/icons/{16..512}x*.png` | plate + mark, each size rasterized natively at that size |
| `build/icon.svg`, `build/codekiln-mark.svg` | the plate SVG itself — real vector, no embedded base64 bitmap |
| `build/icon.icns` | native ARGB at 16/32 pt, PNG at larger and Retina sizes; macOS can misdecode PNG in `icp4`–`icp6` even when the embedded PNGs are valid |
| `build/icon.ico` | PNG at 256 px and DIB + AND masks for smaller Windows Shell sizes |
| `build/brand-mark.png` | the same plate at 128px, transparent corners kept for the in-app header |
| `build/trayTemplate.png/.svg/@2x`, Android `codekiln_notification` | **all shapes flat black**, launchers and themes tint them |
| `packages/phone/public/icons/logo-192.png` | transparent plate, for the in-app phone UI |
| PWA `apple-touch-icon`, `icon-192`, `icon-512`, `icon-maskable-512` | plate flattened onto the plate's own navy `#101B29`; maskable is inset to 820/1024 so launcher masks never crop the mark |
| Android `codekiln_mark`, `codekiln_running_small` | plate at 128 / 96 |
| Android `codekiln_launcher_foreground` | the mark alone at 212/432, inside the 66/108 safe zone |
| Android `codekiln_launcher_monochrome` | the same mark flat black, same inset |

Menu-bar and notification glyphs are composed as an integer-pixel inset: the silhouette is
rasterized at exactly the glyph size and then padded by whole pixels. Scaling a
full-canvas transform instead lands the top edge on 5.9999 and anti-aliasing eats a row.

## Optical sizing

- Ink occupies **64%** of the plate's edge (`PLATE_INSET`), measured on the **longer**
  side of the ink box, so the C stands ~58% of the tile height — the same band as system
  icons. Because it fits the ink box rather than the canvas, a differently proportioned
  artwork does not need this number retuned.
- Plate corner radius is **18%** of the edge (`PLATE_RADIUS`), consistent across sizes.
- The mark holds down to **16px**; below that drop it and use the name in text.
- Clear space: at least 1/4 of the ink height on every side; the plate inset already
  provides it.

## Usage

- Plate `#101B29`, mark `#F2F3F5`, accent `#3B82F6`. Only these three; no gradients.
- The accent is one dot. Do not add a second colour, a second dot, or a glow.
- Never stretch, outline, rotate, mirror, or narrow the C's opening away from 96°.
- Monochrome layers carry no accent: the dot is drawn black like the C.

## Historical files

`collabra-logo*` and `xiaoman-*` are concepts from earlier names; `appicon/xiaoman-*` is
their size family. None of it ships. The plugin market identity (`collabra` market id,
`collabra.paper` plugin id) is a signed snapshot and keeps its name until that market is
re-signed.
