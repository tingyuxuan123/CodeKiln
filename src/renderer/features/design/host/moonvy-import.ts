import type { MoonvyConversion } from '@shared/types/design';
import { fitViewport } from '../vetta/src/canvas/use-viewport';
import { designPackageJson } from '../vetta/src/vetd/design-package';
import { emptyManifest, type VetdFrameEntry } from '../vetta/src/vetd/manifest-types';
import { sanitizeDesignName } from '../vetta/src/vetd/scaffold';
import { createGalleryRoot } from './projects';

/** Create a fresh project only after conversion succeeds. Publish the manifest last. */
export async function saveMoonvyDesign(data: MoonvyConversion) {
  const name = sanitizeDesignName(data.name).replace(/^\.+|\.+$/g, '') || 'Moonvy';
  const { path: cwd, ref: root } = await createGalleryRoot(name);
  const dir = `designs/${name}.vetd`;
  const write = async (file: string, content: string, encoding: 'utf8' | 'base64' = 'utf8') => {
    const result = await window.electronAPI.design.fs({
      op: 'writeFile',
      root,
      rel: `${dir}/${file}`,
      content,
      encoding,
      createOnly: true,
    });
    if (!result.ok) throw new Error(result.error);
  };
  const left = Math.min(...data.frames.map((f) => f.x));
  const top = Math.min(...data.frames.map((f) => f.y));
  const frames: VetdFrameEntry[] = [];
  await write('package.json', designPackageJson('moonvy-design'));
  await write(
    'theme.css',
    '/* Moonvy: colors and typography are local to each layer. */\n@theme { --color-surface: #fff; }\n'
  );
  for (const asset of data.assets) await write(`assets/${asset.name}`, asset.data, 'base64');
  for (const { title, width, height, x, y, source } of data.frames) {
    const id = `board-${String(frames.length + 1).padStart(2, '0')}`;
    const file = `frames/${id}.tsx`;
    const meta = { title, width, height, radius: 0 };
    const frame = { id, file, meta, ...meta, x: x - left, y: y - top };
    // List-only layouts can have no positions. Avoid hiding one import behind another.
    while (frames.some((f) => f.x === frame.x && f.y === frame.y))
      frame.x = Math.max(...frames.map((f) => f.x + f.width)) + 80;
    frames.push(frame);
    await write(file, source);
  }
  // The gallery has no dock to measure yet. Fit the first artboard in a conservative
  // dock-sized area, not the entire folder (which could make every label illegible).
  const manifest = { ...emptyManifest(), frames, statusBar: 'none' };
  manifest.canvas =
    fitViewport(
      frames[0],
      {
        width: Math.min(760, Math.round(window.innerWidth * 0.55)),
        height: Math.min(780, window.innerHeight - 90),
      },
      80
    ) ?? manifest.canvas;
  await write('design.json', `${JSON.stringify(manifest, null, '\t')}\n`);
  return { cwd, vetdPath: `${cwd}/${dir}` };
}
