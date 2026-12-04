#!/usr/bin/env node
/** Authoritative CodeKiln artwork. Run from any directory: node scripts/generate-app-icon.mjs.
 * The logo is a single vector path in assets/branding/codekiln-mark.svg. Every raster is
 * rendered straight from that path by sharp's SVG rasterizer, so no shipped asset is an
 * upscaled bitmap and the monochrome layers are the same path re-tinted. Uses the existing
 * sharp installation (including pnpm's unhoisted store); installs nothing.
 * ICNS uses native ARGB and PNG chunks, so neither Pillow nor macOS iconutil is required.
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const SIZES = [16, 32, 48, 64, 128, 256, 512];
const ICO_SIZES = [256, 128, 64, 48, 32, 16];
// 菜单栏模板图标画布高度与剪影高度（pt）：22pt 画布、16pt 剪影。
const TRAY_CANVAS = 22;
const TRAY_GLYPH = 16;
const ANDROID_CANVAS = 432;
export const MARK_SOURCE = new URL('../assets/branding/codekiln-mark.svg', import.meta.url);
// 板与标记的两级色；不引第三色，浅色只出现在标记上。
export const PLATE_BG = '#101B29';
export const MARK_FG = '#F2F3F5';
// 唯一的强调色：C 的开口处那颗点。单色层不带它，直接压成黑。
export const MARK_ACCENT = '#3B82F6';
// 墨迹最长边占板边长的比例。按墨迹盒贴合（不是按素材画布），所以换成任何长宽比的
// 标记都不用重算；0.64 让 C 的高度约占板高 58%，与系统图标同一量级。
export const PLATE_INSET = 0.64;
const PLATE_RADIUS = 0.18;
// 手机安装图标必须不透明；用板自身的深蓝色填满圆角外的空隙。
const PHONE_BG = PLATE_BG;

export function loadSharp() {
  try {
    return require('sharp');
  } catch {
    const store = path.join(ROOT, 'node_modules/.pnpm');
    const candidates = readdirSync(store)
      .filter((name) => name.startsWith('sharp@'))
      .sort();
    for (const name of candidates) {
      try {
        return require(path.join(store, name, 'node_modules/sharp'));
      } catch {
        // Another version may have native bindings for this platform.
      }
    }
    throw new Error('No usable sharp installation found. Run in the existing pnpm workspace.');
  }
}

const num = (value) => Number(value.toFixed(3));

/** 读素材里的 path 与它自报的墨迹包围盒。坏素材直接报错，不猜。
 * data-accent 标记的那一块用强调色；其余用标记色。单色层忽略这个区分。
 */
export function parseArtwork(source) {
  const svg = String(source);
  const shapes = [...svg.matchAll(/<path\b[^>]*>/g)]
    .map((match) => {
      const tag = match[0];
      return {
        d: tag.match(/\sd="([^"]+)"/)?.[1],
        box: tag.match(/\sdata-box="([^"]+)"/)?.[1],
        accent: /\sdata-accent\b/.test(tag),
      };
    })
    .filter((shape) => shape.d);
  assert.ok(shapes.length > 0, 'CodeKiln artwork must contain a <path d="…">');
  const boxMatch = shapes.find((shape) => shape.box);
  assert.ok(boxMatch, 'CodeKiln artwork must declare data-box="x y w h"');
  const [x, y, w, h] = boxMatch.box.trim().split(/\s+/).map(Number);
  assert.ok(
    [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0,
    'CodeKiln artwork data-box must be four positive numbers'
  );
  const view = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  const side = view ? Number(view[1]) : 1024;
  assert.ok(
    x >= 0 && y >= 0 && x + w <= side && y + h <= side,
    `CodeKiln artwork data-box must stay inside the ${side} canvas`
  );
  const accent = shapes.find((shape) => shape.accent)?.d;
  assert.ok(accent, 'CodeKiln artwork must mark its accent shape with data-accent');
  return {
    body: shapes.filter((shape) => !shape.accent).map((shape) => shape.d),
    accent,
    box: { x, y, w, h },
  };
}

/** 墨迹等比放进 content 见方的框里，返回缩放与居中偏移。 */
export function fitMark(box, content) {
  const scale = Math.min(content / box.w, content / box.h);
  return {
    scale,
    dx: (content - box.w * scale) / 2,
    dy: (content - box.h * scale) / 2,
  };
}

/** 方板本身就是图标外形：圆角以外一律透明，不需要再叠遮罩。 */
function plateSvg(side, mark) {
  const content = side * PLATE_INSET;
  const { scale, dx, dy } = fitMark(mark.box, content);
  const offset = (side - content) / 2;
  const tx = offset + dx - mark.box.x * scale;
  const ty = offset + dy - mark.box.y * scale;
  const body = mark.body.map((d) => `<path d="${d}" fill="${MARK_FG}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}"><rect width="${side}" height="${side}" rx="${num(side * PLATE_RADIUS)}" fill="${PLATE_BG}"/><g transform="translate(${num(tx)} ${num(ty)}) scale(${num(scale)})">${body}<path d="${mark.accent}" fill="${MARK_ACCENT}"/></g></svg>\n`;
}

/** 单色层：菜单栏 / 通知栏 / Android monochrome 共用。
 * 按墨迹包围盒贴合，而不是按素材的方形画布——否则 22pt 里只剩一半大。
 */
function markSvg(mark, canvas, content, { color = '#000000' } = {}) {
  const { box } = mark;
  const { scale, dx, dy } = fitMark(box, content);
  const tx = (canvas - content) / 2 + dx - box.x * scale;
  const ty = (canvas - content) / 2 + dy - box.y * scale;
  // 单色层由系统着色：主体和强调块一起压成同一个黑。
  const body = [...mark.body, mark.accent].map((d) => `<path d="${d}" fill="${color}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas}" height="${canvas}" viewBox="0 0 ${canvas} ${canvas}"><g transform="translate(${num(tx)} ${num(ty)}) scale(${num(scale)})">${body}</g></svg>\n`;
}

/** Windows Shell layout: PNG at 256, 32-bit DIB + AND mask below 256.
 * Keep 16/32's empty AND masks / white transparent RGB from the proven old
 * generator. PNG-only small frames regress taskbar/Explorer rounded corners.
 */
function dibFrame(data, size) {
  const small = size <= 32;
  const xorSize = size * size * 4;
  const stride = Math.ceil(size / 32) * 4;
  const frame = Buffer.alloc(40 + xorSize + stride * size);
  frame.writeUInt32LE(40, 0);
  frame.writeInt32LE(size, 4);
  frame.writeInt32LE(size * 2, 8);
  frame.writeUInt16LE(1, 12);
  frame.writeUInt16LE(32, 14);
  frame.writeUInt32LE(xorSize, 20); // XOR only, not XOR + mask (Windows Shell).
  for (let y = 0; y < size; y++) {
    const row = size - y - 1;
    for (let x = 0; x < size; x++) {
      const source = (y * size + x) * 4;
      const target = 40 + (row * size + x) * 4;
      const alpha = data[source + 3] < 16 ? 0 : data[source + 3];
      const empty = small ? 255 : 0;
      frame[target] = alpha ? data[source + 2] : empty;
      frame[target + 1] = alpha ? data[source + 1] : empty;
      frame[target + 2] = alpha ? data[source] : empty;
      frame[target + 3] = alpha;
      if (!small && !alpha) frame[40 + xorSize + row * stride + (x >> 3)] |= 0x80 >> (x % 8);
    }
  }
  return frame;
}

async function ico(sharp, pngs) {
  const directory = Buffer.alloc(6 + ICO_SIZES.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(ICO_SIZES.length, 4);
  const frames = [];
  let offset = directory.length;
  for (const [i, size] of ICO_SIZES.entries()) {
    const frame =
      size === 256
        ? pngs.get(size)
        : dibFrame(await sharp(pngs.get(size)).ensureAlpha().raw().toBuffer(), size);
    const entry = 6 + i * 16;
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(frame.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    frames.push(frame);
    offset += frame.length;
  }
  return Buffer.concat([directory, ...frames]);
}

/** Desktop macOS reads ic04/ic05 as four PackBits planes in A,R,G,B order. */
async function icnsArgb(sharp, png) {
  const rgba = await sharp(png).ensureAlpha().raw().toBuffer();
  const pixels = rgba.length / 4;
  const chunks = [Buffer.from('ARGB')];
  // Literal packets are valid PackBits; these small frames don't need a second RLE encoder.
  for (const channel of [3, 0, 1, 2]) {
    for (let first = 0; first < pixels; first += 128) {
      const count = Math.min(128, pixels - first);
      const packet = Buffer.alloc(count + 1);
      packet[0] = count - 1;
      for (let i = 0; i < count; i++) packet[i + 1] = rgba[(first + i) * 4 + channel];
      chunks.push(packet);
    }
  }
  return Buffer.concat(chunks);
}

function icnsChunk(type, payload) {
  const header = Buffer.alloc(8);
  header.write(type, 0, 'ascii');
  header.writeUInt32BE(payload.length + header.length, 4);
  return Buffer.concat([header, payload]);
}

async function icns(sharp, pngs) {
  // Match iconutil: some native macOS readers misdecode PNG in icp4–icp6.
  // Separate Retina entries preserve the logical size even when pixel sizes coincide.
  const body = Buffer.concat([
    icnsChunk('ic04', await icnsArgb(sharp, pngs.get(16))),
    icnsChunk('ic05', await icnsArgb(sharp, pngs.get(32))),
    ...[
      ['ic07', 128],
      ['ic08', 256],
      ['ic09', 512],
      ['ic10', 1024],
      ['ic11', 32],
      ['ic12', 64],
      ['ic13', 256],
      ['ic14', 512],
    ].map(([type, size]) => icnsChunk(type, pngs.get(size))),
  ]);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 'ascii');
  header.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}

export async function generateIcons(root = ROOT) {
  const sharp = loadSharp();
  const mark = parseArtwork(await readFile(MARK_SOURCE, 'utf8'));
  const files = [];
  const pngSizes = new Map();
  const write = async (relative, data) => {
    const dest = path.join(root, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, data);
    files.push(relative);
  };
  // SVG 进 sharp 就是按目标尺寸重新栅格化；不从任何位图放大。
  const render = (svgText, size) =>
    sharp(Buffer.from(svgText)).resize(size, size, { fit: 'fill' }).png().toBuffer();

  const pngs = new Map();
  pngs.set(1024, await render(plateSvg(1024, mark), 1024));
  await write('build/icon.png', pngs.get(1024));
  pngSizes.set('build/icon.png', 1024);
  for (const size of SIZES) {
    const png = await render(plateSvg(size, mark), size);
    pngs.set(size, png);
    await write(`build/icons/${size}x${size}.png`, png);
    pngSizes.set(`build/icons/${size}x${size}.png`, size);
  }
  // 矢量壳直接出 SVG：不再把 PNG 塞进 base64。
  await write('build/icon.svg', plateSvg(1024, mark));
  await write('build/codekiln-mark.svg', plateSvg(1024, mark));
  await write('build/brand-mark.png', await render(plateSvg(128, mark), 128));
  pngSizes.set('build/brand-mark.png', 128);
  await write('build/icon-win.png', await render(plateSvg(256, mark), 256));
  pngSizes.set('build/icon-win.png', 256);

  const tray = markSvg(mark, TRAY_CANVAS, TRAY_GLYPH);
  await write('build/trayTemplate.svg', tray);
  // 托盘图标按整数像素摆放：先把剪影渲染成正好 glyph 见方，再补整数留白。
  // 直接给整块画布套 transform 会让上沿落在 5.9999，抗锯齿啃掉一整行。
  for (const size of [TRAY_CANVAS, TRAY_CANVAS * 2]) {
    const content = Math.round((size * TRAY_GLYPH) / TRAY_CANVAS);
    const pad = Math.floor((size - content) / 2);
    const glyph = await render(markSvg(mark, content, content), content);
    const padded = await sharp(glyph)
      .extend({
        top: pad,
        bottom: size - content - pad,
        left: pad,
        right: size - content - pad,
        background: '#00000000',
      })
      .png()
      .toBuffer();
    const name = size === TRAY_CANVAS ? 'build/trayTemplate.png' : 'build/trayTemplate@2x.png';
    await write(name, padded);
    pngSizes.set(name, size);
  }

  await write('build/icon.ico', await ico(sharp, pngs));
  await write('build/icon.icns', await icns(sharp, pngs));

  // In-app phone UI keeps transparency; installed PWA icons below stay opaque.
  await write('packages/phone/public/icons/logo-192.png', await render(plateSvg(192, mark), 192));
  pngSizes.set('packages/phone/public/icons/logo-192.png', 192);
  for (const [name, size] of [
    ['apple-touch-icon', 180],
    ['icon-192', 192],
    ['icon-512', 512],
    ['icon-maskable-512', 512],
  ]) {
    // PWA home-screen icons must be opaque. Extra inset protects maskable icons.
    // sharp 固定按 resize → extend 的顺序处理，两步必须分成两趟 buffer，
    // 否则 maskable 会先缩到 512 再各边补 102，出来是 716。
    const plate = await render(
      plateSvg(name.includes('maskable') ? 820 : size, mark),
      name.includes('maskable') ? 820 : size
    );
    let image = sharp(plate);
    if (name.includes('maskable')) {
      image = image.extend({
        top: 102,
        bottom: 102,
        left: 102,
        right: 102,
        background: PHONE_BG,
      });
    }
    const padded = await image.flatten({ background: PHONE_BG }).png().toBuffer();
    const png = await sharp(padded).resize(size, size).removeAlpha().png().toBuffer();
    await write(`packages/phone/public/icons/${name}.png`, png);
    pngSizes.set(`packages/phone/public/icons/${name}.png`, size);
  }

  // Adaptive launcher: 前景只放标记本身，底色用板色。把整块板塞进前景会让标记
  // 只剩 31% 边长，还会在启动器遮罩边缘留一圈白；板在这里是多余的。
  const drawable = 'android/app/src/main/res/drawable-nodpi';
  await write(`${drawable}/codekiln_mark.png`, await render(plateSvg(128, mark), 128));
  pngSizes.set(`${drawable}/codekiln_mark.png`, 128);
  await write(`${drawable}/codekiln_running_small.png`, await render(plateSvg(96, mark), 96));
  pngSizes.set(`${drawable}/codekiln_running_small.png`, 96);
  await write(`${drawable}/codekiln_notification.png`, await render(markSvg(mark, 96, 96), 96));
  pngSizes.set(`${drawable}/codekiln_notification.png`, 96);
  // 212/432 ≈ 53/108：落在自适应图标 66/108 安全区内，遮罩怎么裁都切不到标记。
  const adaptiveInk = 212;
  for (const [name, svgText] of [
    ['foreground', markSvg(mark, adaptiveInk, adaptiveInk, { color: MARK_FG })],
    ['monochrome', markSvg(mark, adaptiveInk, adaptiveInk)],
  ]) {
    const pad = (ANDROID_CANVAS - adaptiveInk) / 2;
    const inner = await render(svgText, adaptiveInk);
    const adaptive = await sharp(inner)
      .extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#00000000' })
      .png()
      .toBuffer();
    await write(`${drawable}/codekiln_launcher_${name}.png`, adaptive);
    pngSizes.set(`${drawable}/codekiln_launcher_${name}.png`, ANDROID_CANVAS);
  }

  // Read every generated PNG back through sharp, not just metadata/file existence.
  for (const file of files) {
    assert.ok((await stat(path.join(root, file))).size > 0, `${file} is empty`);
    if (!pngSizes.has(file)) continue;
    const { data, info } = await sharp(await readFile(path.join(root, file)))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.equal(info.width, pngSizes.get(file), file);
    assert.equal(info.height, pngSizes.get(file), file);
    if (file.includes('trayTemplate') || /codekiln_(notification|launcher_monochrome)/.test(file)) {
      assert.ok(
        data.some((value, i) => i % 4 === 3 && value > 0),
        file
      );
      for (let i = 0; i < data.length; i += 4)
        assert.equal(data[i] + data[i + 1] + data[i + 2], 0, file);
    }
  }
  return files;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await generateIcons();
  for (const file of files) console.log(`wrote ${file}`);
  console.log(
    `Verified ${files.length} CodeKiln assets from one vector path; ICNS generated with ARGB and PNG chunks (no iconutil needed).`
  );
}
