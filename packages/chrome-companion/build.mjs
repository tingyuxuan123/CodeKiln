import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import sharp from 'sharp';
import { build } from 'vite';
import {
  fitMark,
  MARK_ACCENT,
  MARK_FG,
  MARK_SOURCE,
  PLATE_BG,
  PLATE_INSET,
  parseArtwork,
} from '../../scripts/generate-app-icon.mjs';

const pkgRoot = import.meta.dirname;
const repoRoot = path.resolve(pkgRoot, '../..');
const distDir = path.join(pkgRoot, 'dist');
const sharedAlias = {
  '@shared': path.join(repoRoot, 'src/shared'),
};

// Reuse the authoritative CodeKiln mark and plate geometry from scripts/generate-app-icon.mjs.
function buildBrandIconSvg() {
  const side = 1024;
  const mark = parseArtwork(readFileSync(MARK_SOURCE, 'utf8'));
  const content = side * PLATE_INSET;
  const { scale, dx, dy } = fitMark(mark.box, content);
  const offset = (side - content) / 2;
  const tx = offset + dx - mark.box.x * scale;
  const ty = offset + dy - mark.box.y * scale;
  const body = mark.body.map((d) => `<path d="${d}" fill="${MARK_FG}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}"><rect width="${side}" height="${side}" rx="${side * 0.18}" fill="${PLATE_BG}"/><g transform="translate(${tx} ${ty}) scale(${scale})">${body}<path d="${mark.accent}" fill="${MARK_ACCENT}"/></g></svg>`;
}

async function generateIcons() {
  const iconsDir = path.join(distDir, 'icons');
  mkdirSync(iconsDir, { recursive: true });
  const svgBuf = Buffer.from(buildBrandIconSvg());
  for (const size of [16, 32, 48, 128]) {
    await sharp(svgBuf)
      .resize(size, size)
      .png()
      .toFile(path.join(iconsDir, `icon-${size}.png`));
  }
}

async function run() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  // 1. Side Panel React UI
  await build({
    configFile: false,
    root: pkgRoot,
    base: './',
    plugins: [react(), tailwindcss()],
    resolve: { alias: sharedAlias },
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      rollupOptions: {
        input: {
          sidepanel: path.join(pkgRoot, 'sidepanel.html'),
        },
      },
    },
  });

  // 2. Background Service Worker (single ES module file)
  await build({
    configFile: false,
    root: pkgRoot,
    resolve: { alias: sharedAlias },
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: path.join(pkgRoot, 'src/background/index.ts'),
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Page Overlay Content Script (single IIFE file)
  await build({
    configFile: false,
    root: pkgRoot,
    resolve: { alias: sharedAlias },
    build: {
      outDir: path.join(distDir, 'content'),
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: path.join(pkgRoot, 'src/content/overlay.ts'),
        name: 'CodeKilnCompanionOverlay',
        formats: ['iife'],
        fileName: () => 'overlay.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  copyFileSync(path.join(pkgRoot, 'public/manifest.json'), path.join(distDir, 'manifest.json'));
  await generateIcons();
  const manifest = JSON.parse(readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  if (manifest.manifest_version !== 3 || manifest.version !== pkg.version)
    throw new Error('Invalid companion manifest version');
  for (const file of [
    manifest.background.service_worker,
    manifest.side_panel.default_path,
    'content/overlay.js',
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ]) {
    const stat = statSync(path.join(distDir, file));
    if (!stat.isFile() || !stat.size) throw new Error(`Missing companion asset: ${file}`);
  }
  console.log(`[chrome-companion] Built unpacked Chrome extension at ${distDir}`);
}

await run();
