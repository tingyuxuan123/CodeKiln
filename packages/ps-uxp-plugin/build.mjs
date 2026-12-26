import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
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
const outRoot = path.join(pkgRoot, 'dist');
const distDir = path.join(outRoot, 'unpacked');
const ccxPath = path.join(outRoot, 'codekiln-ps-vetta.ccx');
const winZipPath = path.join(outRoot, 'codekiln-ps-vetta-windows-installer.zip');
const installerDir = path.join(pkgRoot, 'installer');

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
  for (const [name, size] of [
    ['icon-24.png', 24],
    ['icon-24@1x.png', 24],
    ['icon-24@2x.png', 48],
    ['icon-48.png', 48],
    ['icon-48@1x.png', 48],
    ['icon-48@2x.png', 96],
  ]) {
    await sharp(svgBuf).resize(size, size).png().toFile(path.join(iconsDir, name));
  }
}

function collectFiles(root, prefix = '') {
  const files = {};
  for (const name of readdirSync(root)) {
    const full = path.join(root, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    const stats = statSync(full);
    if (stats.isDirectory()) {
      Object.assign(files, collectFiles(full, rel));
    } else {
      files[rel] = new Uint8Array(readFileSync(full));
    }
  }
  return files;
}

function collectInstallerFiles(root, prefix) {
  const files = {};
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  for (const name of readdirSync(root)) {
    const full = path.join(root, name);
    const rel = `${prefix}/${name}`;
    const raw = readFileSync(full, 'utf8')
      .replace(/^\uFEFF/, '')
      .replace(/\r?\n/g, '\r\n');
    const body = Buffer.from(raw, 'utf8');
    // Windows PowerShell 5.1 requires UTF-8 BOM to parse Chinese strings cleanly.
    files[rel] = name.endsWith('.ps1')
      ? new Uint8Array(Buffer.concat([bom, body]))
      : new Uint8Array(body);
  }
  return files;
}

async function run() {
  rmSync(outRoot, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  await build({
    configFile: false,
    root: pkgRoot,
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: false,
      lib: {
        entry: path.join(pkgRoot, 'src/main.ts'),
        formats: ['cjs'],
        fileName: () => 'main.js',
      },
      rollupOptions: {
        external: ['photoshop', 'uxp'],
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  for (const file of ['manifest.json', 'index.html', 'styles.css']) {
    copyFileSync(path.join(pkgRoot, 'public', file), path.join(distDir, file));
  }
  await generateIcons();

  const manifest = JSON.parse(readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  if (manifest.manifestVersion !== 5 || manifest.version !== pkg.version) {
    throw new Error('Invalid UXP manifest version');
  }
  // Third-party packaged UXP plugins must declare `host` as an object, not an array (PS 2026 rejects arrays).
  if (!manifest.host || Array.isArray(manifest.host) || manifest.host.app !== 'PS') {
    throw new Error('UXP 3P plugin manifest.host must be an object targeting PS');
  }
  for (const required of [
    'manifest.json',
    'index.html',
    'styles.css',
    'main.js',
    'icons/icon-24.png',
    'icons/icon-48.png',
  ]) {
    const s = statSync(path.join(distDir, required));
    if (!s.isFile() || !s.size) throw new Error(`Missing UXP asset: ${required}`);
  }

  // Package Adobe Creative Cloud .ccx installer archive (ZIP of dist/unpacked/)
  const unpackedFiles = collectFiles(distDir);
  const ccxBytes = zipSync(unpackedFiles, { level: 6 });
  writeFileSync(ccxPath, ccxBytes);

  // Package Windows one-click installer bundle (一键安装.bat + install.ps1 + .ccx + unpacked plugin)
  const bundleFiles = {
    'codekiln-ps-vetta/codekiln-ps-vetta.ccx': ccxBytes,
    ...collectInstallerFiles(installerDir, 'codekiln-ps-vetta'),
    ...collectFiles(distDir, 'codekiln-ps-vetta/plugin'),
  };
  writeFileSync(winZipPath, zipSync(bundleFiles, { level: 6 }));

  console.log(`[ps-uxp-plugin] Built unpacked UXP plugin at ${distDir}`);
  console.log(`[ps-uxp-plugin] Built installable CCX package at ${ccxPath}`);
  console.log(`[ps-uxp-plugin] Built Windows one-click installer at ${winZipPath}`);
}

await run();
