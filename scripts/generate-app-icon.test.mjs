import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  fitMark,
  generateIcons,
  loadSharp,
  MARK_FG,
  MARK_SOURCE,
  PLATE_BG,
  PLATE_INSET,
  parseArtwork,
} from './generate-app-icon.mjs';

/** #RRGGBB → [r, g, b] */
const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const INK = rgb(PLATE_BG);
const MARK = rgb(MARK_FG);

function* icnsFrames(icns) {
  assert.equal(icns.toString('ascii', 0, 4), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  let offset = 8;
  while (offset < icns.length) {
    const type = icns.toString('ascii', offset, offset + 4);
    const length = icns.readUInt32BE(offset + 4);
    assert.ok(length > 8 && offset + length <= icns.length, type);
    yield { type, payload: icns.subarray(offset + 8, offset + length) };
    offset += length;
  }
  assert.equal(offset, icns.length);
}

// Independently decode four Apple ICNS PackBits planes, including repeated runs.
function rgbaFromArgb(payload, size) {
  assert.equal(payload.toString('ascii', 0, 4), 'ARGB');
  const rgba = Buffer.alloc(size * size * 4);
  let input = 4;
  for (const channel of [3, 0, 1, 2]) {
    let pixel = 0;
    while (pixel < size * size) {
      assert.ok(input < payload.length, 'short ARGB packet');
      const header = payload[input++];
      const repeated = header >= 128;
      const count = repeated ? header - 125 : header + 1;
      assert.ok(pixel + count <= size * size, 'packet overruns its ARGB plane');
      assert.ok(input + (repeated ? 1 : count) <= payload.length, 'short ARGB payload');
      for (let n = 0; n < count; n++) {
        rgba[pixel++ * 4 + channel] = payload[input + (repeated ? 0 : n)];
      }
      input += repeated ? 1 : count;
    }
  }
  assert.equal(input, payload.length);
  return rgba;
}

// 墨迹包围盒 x y w h：C 加右侧那颗点的外接矩形。点的直径等于环厚 110，
// 所以它比 C 的外轮廓向右多探出 56，盒子宽度由点决定。
const BOX = { x: 212, y: 212, w: 656, h: 600 };

test('the artwork source is vector, two-tone, and declares its own ink box', async () => {
  const svg = await readFile(MARK_SOURCE, 'utf8');
  const { body, accent, box } = parseArtwork(svg);
  assert.deepEqual(box, BOX);
  // 主体是一条 C（外弧 + 内弧 + 两端直切口），强调是那颗点。
  assert.equal(body.length, 1);
  assert.equal(body[0].match(/[Aa]/g)?.length, 2);
  assert.match(accent, /^M756 512 a56 56 0 1 0 112 0 a56 56 0 1 0 -112 0 Z$/);
});

test('artwork parsing refuses damage instead of guessing', () => {
  assert.throws(() => parseArtwork('<svg viewBox="0 0 1024 1024"></svg>'), /path/);
  assert.throws(
    () => parseArtwork('<svg viewBox="0 0 1024 1024"><path d="M0 0h1v1Z"/></svg>'),
    /data-box/
  );
  // 有盒没有强调块 → 拒绝：突出那一块是标识的一部分，不能悄悄丢掉。
  assert.throws(
    () =>
      parseArtwork('<svg viewBox="0 0 1024 1024"><path data-box="0 0 10 10" d="M0 0h1v1Z"/></svg>'),
    /data-accent/
  );
  assert.throws(
    () =>
      parseArtwork(
        '<svg viewBox="0 0 1024 1024"><path data-box="900 96 576 832" d="M0 0h1v1Z"/><path data-accent d="M0 0h1v1Z"/></svg>'
      ),
    /inside/
  );
  assert.throws(
    () =>
      parseArtwork(
        '<svg viewBox="0 0 1024 1024"><path data-box="0 0 0 10" d="M0 0h1v1Z"/><path data-accent d="M0 0h1v1Z"/></svg>'
      ),
    /data-box/
  );
});

test('monochrome layers fit the ink box, never the square canvas', () => {
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  // 高比宽大 → 按高度贴合，左右留白由 dx 吸收。
  const tall = fitMark({ x: 0, y: 0, w: 576, h: 832 }, 16);
  assert.ok(near(tall.scale * 832, 16));
  assert.ok(near(tall.dy, 0));
  assert.ok(tall.dx > 0);
  // 宽比高大（当前的 C）→ 按宽度贴合，上下留白由 dy 吸收。
  const wide = fitMark(BOX, 16);
  assert.ok(near(wide.scale * BOX.w, 16));
  assert.ok(wide.scale * BOX.h < 16);
  assert.ok(wide.dy > 0);
  assert.ok(near(wide.dx, 0));
});

test('generates the CodeKiln artwork for desktop, phone, Android and monochrome system icons', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'codekiln-icons-'));
  try {
    const sharp = loadSharp();
    const files = await generateIcons(root);
    assert.equal(files.length, 27);
    const { box } = parseArtwork(await readFile(MARK_SOURCE, 'utf8'));
    const pixelsOf = async (file) =>
      sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // 应用内标识保留透明方的圆角；标是矢量平涂，必有像素正好等于标记色。
    const mark = await pixelsOf(path.join(root, 'build/brand-mark.png'));
    assert.ok(mark.data[3] < 16, 'in-app mark keeps transparent plate corners');
    assert.ok(
      mark.data.some(
        (value, i) =>
          i % 4 === 3 &&
          value === 255 &&
          mark.data[i - 3] === MARK[0] &&
          mark.data[i - 2] === MARK[1]
      ),
      'in-app mark is flat vector fill, not a resampled raster'
    );
    assert.equal(
      mark.data.some((value, i) => i % 4 === 0 && value > 200 && mark.data[i + 2] < 120),
      false,
      'the previous flame artwork is gone'
    );
    for (const file of files) assert.ok((await stat(path.join(root, file))).size > 0, file);
    for (const file of files.filter((file) => file.endsWith('.png'))) {
      const image = sharp(path.join(root, file));
      const { width, height } = await image.metadata();
      const size = file.includes('codekiln_launcher')
        ? 432
        : file.includes('codekiln_notification') || file.includes('codekiln_running_small')
          ? 96
          : file.includes('codekiln_mark') || file.endsWith('/brand-mark.png')
            ? 128
            : file.includes('apple-touch')
              ? 180
              : file.includes('192')
                ? 192
                : file.includes('512')
                  ? 512
                  : file.includes('trayTemplate@2x')
                    ? 44
                    : file.includes('trayTemplate')
                      ? 22
                      : file.includes('icon-win')
                        ? 256
                        : file.includes('/icons/')
                          ? Number(path.basename(file).split('x')[0])
                          : 1024;
      assert.equal(width, size, file);
      assert.equal(height, size, file);
      const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      if (
        file.includes('trayTemplate') ||
        /codekiln_(notification|launcher_monochrome)/.test(file)
      ) {
        assert.ok(data.some((value, i) => i % 4 === 3 && value > 0));
        for (let i = 0; i < data.length; i += 4) {
          assert.equal(data[i] + data[i + 1] + data[i + 2], 0, file);
        }
        if (file.includes('trayTemplate')) {
          // 菜单栏图标要和系统图标一样留出上下留白；顶满 22pt 画布会比邻居大一圈。
          const inkRows = [];
          for (let y = 0; y < info.height; y++) {
            for (let x = 0; x < info.width; x++) {
              if (data[(y * info.width + x) * 4 + 3] > 8) {
                inkRows.push(y);
                break;
              }
            }
          }
          // 宽比高大，所以贴合后墨迹高按包围盒比例缩，而不是顶满字形框。
          const content = Math.round((info.width * 16) / 22);
          const inkTall = Math.round(content * Math.min(1, box.h / box.w));
          const inset =
            Math.floor((info.width - content) / 2) + Math.round((content - inkTall) / 2);
          assert.ok(Math.abs(inkRows[0] - inset) <= 1, `${file}: top inset ${inkRows[0]}`);
          assert.ok(Math.abs(inkRows.length - inkTall) <= 1, `${file}: ink ${inkRows.length}`);
        }
      } else if (file.startsWith('build/')) {
        assert.ok(data[3] < 16, file);
        assert.ok(
          data.some((value, i) => i % 4 === 3 && value > 0),
          file
        );
        assert.ok(
          data.some(
            (value, i) => i % 4 === 0 && value > 200 && data[i + 3] > 250 && data[i + 2] > 200
          ),
          `${file}: snow mark present`
        );
      } else if (file.endsWith('/logo-192.png')) {
        assert.equal(data[3], 0, file);
        assert.ok(
          data.some((value, i) => i % 4 === 3 && value > 0),
          file
        );
      } else if (file.startsWith('packages/phone/')) {
        for (let i = 3; i < data.length; i += 4) assert.equal(data[i], 255, file);
      }
      if (file.includes('codekiln_launcher_monochrome')) {
        // 单色图层由系统着色，剪影必须留在自适应图标可见区域内。
        for (let y = 0; y < info.height; y++) {
          for (let x = 0; x < info.width; x++) {
            if (data[(y * info.width + x) * 4 + 3] < 16) continue;
            assert.ok(
              Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) <= (size * 36) / 108,
              file
            );
          }
        }
      }
      if (file.includes('codekiln_launcher_foreground')) {
        // 前景只有标记：必须在 66/108 安全区内，且四角保持透明——
        // 塞整块板当前景会把标记压到 31% 边长，还会在遮罩边缘留一圈白。
        assert.ok(data[3] < 16, `${file}: transparent corner`);
        let ink = 0;
        for (let y = 0; y < info.height; y++) {
          for (let x = 0; x < info.width; x++) {
            if (Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) > (size * 33) / 108) continue;
            assert.ok(
              data[(y * info.width + x) * 4 + 3] < 16 || data[(y * info.width + x) * 4] > 200,
              `${file}: only the snow mark inside the safe zone`
            );
            if (data[(y * info.width + x) * 4 + 3] > 200) ink++;
          }
        }
        assert.ok(ink > size, `${file}: mark present inside the safe zone`);
      }
    }
    const ico = await readFile(path.join(root, 'build/icon.ico'));
    assert.equal(ico.readUInt16LE(2), 1);
    assert.equal(ico.readUInt16LE(4), 6);
    for (let i = 0; i < 6; i++) {
      const entry = 6 + i * 16;
      const size = ico[entry] || 256;
      const offset = ico.readUInt32LE(entry + 12);
      assert.equal(size, [256, 128, 64, 48, 32, 16][i]);
      if (size === 256) {
        assert.equal((await sharp(ico.subarray(offset)).metadata()).width, 256);
      } else {
        assert.equal(ico.readUInt32LE(offset), 40);
        assert.equal(ico.readUInt32LE(offset + 20), size * size * 4);
        const mask = ico.subarray(
          offset + 40 + size * size * 4,
          offset + ico.readUInt32LE(entry + 8)
        );
        assert.equal(
          mask.some((value) => value !== 0),
          size > 32
        );
      }
    }
    const frames = [...icnsFrames(await readFile(path.join(root, 'build/icon.icns')))];
    assert.deepEqual(
      frames.map(({ type }) => type),
      ['ic04', 'ic05', 'ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']
    );
    for (const [i, size] of [16, 32, 128, 256, 512, 1024, 32, 64, 256, 512].entries()) {
      const { type, payload } = frames[i];
      const actual =
        i < 2 ? rgbaFromArgb(payload, size) : await sharp(payload).ensureAlpha().raw().toBuffer();
      const reference = size === 1024 ? 'icon.png' : `icons/${size}x${size}.png`;
      const expected = await sharp(path.join(root, 'build', reference))
        .ensureAlpha()
        .raw()
        .toBuffer();
      assert.ok(actual.equals(expected), `${type}: frame matches the ${size}px CodeKiln artwork`);
    }
    // 矢量源必须直接出矢量壳，不能再把 PNG 塞进 base64 冒充 SVG。
    for (const name of ['icon.svg', 'codekiln-mark.svg', 'trayTemplate.svg']) {
      const svg = await readFile(path.join(root, 'build', name), 'utf8');
      assert.ok(svg.includes('<path'), name);
      assert.ok(!svg.includes('base64'), name);
    }
    const plateSvg = await readFile(path.join(root, 'build/icon.svg'), 'utf8');
    assert.ok(plateSvg.includes(PLATE_BG), 'plate keeps the brand navy');
    assert.ok(plateSvg.includes(MARK_FG), 'mark keeps the snow colour');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('macOS decodes the CodeKiln plate and mark at native 1x and Retina icon sizes', {
  skip: process.platform !== 'darwin',
}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'codekiln-icon-native-'));
  try {
    await generateIcons(root);
    const iconset = path.join(root, 'decoded.iconset');
    await promisify(execFile)('/usr/bin/iconutil', [
      '-c',
      'iconset',
      '-o',
      iconset,
      path.join(root, 'build/icon.icns'),
    ]);
    const sharp = loadSharp();
    for (const [name, size] of [
      ['icon_16x16.png', 16],
      ['icon_32x32.png', 32],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
    ]) {
      const { data, info } = await sharp(path.join(iconset, name))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      assert.equal(info.width, size, name);
      assert.equal(info.height, size, name);
      assert.ok(data[3] < 32, `${name}: rounded plate keeps a transparent corner`);
      let snow = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200 && data[i + 3] > 230) snow++;
      }
      assert.ok(snow > (size * size) / 20, `${name}: native pixels contain the light C mark`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('desktop and installer icons keep the plate outline while UI and tray marks stay transparent', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'codekiln-icon-plate-'));
  try {
    const sharp = loadSharp();
    await generateIcons(root);
    const assertPlate = async (png, label) => {
      const { data, info } = await sharp(png)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const pixel = (x, y) => {
        const offset = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * 4;
        return [...data.subarray(offset, offset + 4)];
      };
      assert.ok(pixel(0, 0)[3] < 16, `${label}: transparent corner outside the rounded plate`);
      for (const [x, y] of [
        [0.5, 0.05],
        [0.5, 0.95],
        [0.05, 0.5],
        [0.95, 0.5],
      ]) {
        const [r, g, b, alpha] = pixel(x, y);
        assert.equal(alpha, 255, `${label}: opaque plate edge at ${x},${y}`);
        assert.deepEqual([r, g, b], INK, `${label}: plate edge is the brand navy`);
      }
      if (info.width >= 64) {
        // 标记是平涂：必定存在像素正好等于标记色，而不是位图缩放出来的中间色。
        const exact = data.filter(
          (value, i) =>
            i % 4 === 3 && value === 255 && data[i - 3] === MARK[0] && data[i - 2] === MARK[1]
        ).length;
        assert.ok(exact > info.width, `${label}: flat snow mark present`);
      } else {
        // 16/32px 帧的笔画只有一两个像素宽，全是抗锯齿，只能验“有亮墨”。
        assert.ok(
          data.some((value, i) => i % 4 === 0 && value > 150 && data[i + 3] > 200),
          `${label}: mark visible at ${info.width}px`
        );
      }
    };
    for (const name of ['icon.png', 'icon-win.png', 'icon.svg', 'icons/128x128.png']) {
      await assertPlate(await readFile(path.join(root, 'build', name)), name);
    }
    const ico = await readFile(path.join(root, 'build/icon.ico'));
    const icoOffset = ico.readUInt32LE(18);
    await assertPlate(ico.subarray(icoOffset), 'ICO 256px');
    const icns = await readFile(path.join(root, 'build/icon.icns'));
    for (const { type, payload } of icnsFrames(icns)) {
      if (type !== 'ic04' && type !== 'ic05') await assertPlate(payload, type);
    }
    for (const file of ['build/brand-mark.png', 'build/trayTemplate.png']) {
      const { data, info } = await sharp(path.join(root, file))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      // 圆角方板与单色剪影都自带透明四角；不能有白色或方板底色漏出来。
      for (const corner of [0, (info.width - 1) * 4]) {
        assert.ok(data[corner + 3] < 16, `${file}: transparent corner`);
      }
    }
    // 标记在板上占多少：inset 变了图标看起来会偏小或顶满，这里钉住观感。
    const { data, info } = await sharp(path.join(root, 'build/icon.png'))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const ink = data.filter(
      (value, i) => i % 4 === 3 && value > 250 && data[i - 3] === MARK[0]
    ).length;
    const ratio = ink / (info.width * info.height);
    assert.ok(
      ratio > 0.09 && ratio < 0.19,
      `mark coverage ${ratio.toFixed(3)} at inset ${PLATE_INSET}`
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
