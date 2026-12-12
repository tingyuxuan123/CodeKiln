import { designMdWithFrontmatter } from '../design-systems/apply';
import { projectKey } from '../design-systems/local-catalog';
import type { DesignResource, DesignSystem } from '../design-systems/types';
import { buildResourceIndex, DESIGN_RESOURCES_DIR, RESOURCE_INDEX_FILE } from '../gallery/start-from-system';

type Write = (rel: string, body: string, encoding: 'utf8' | 'base64') => Promise<void>;

/** Return model context only after the mandatory files and the inventory actually reach disk. */
export async function prepareStyleReference(
  system: DesignSystem,
  writeFile: Write,
  isCurrent: () => boolean,
  cachedWebp?: string,
  destination?: { cwd: string; read(rel: string): Promise<string | null> }
): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(system.id)) throw new Error('Invalid design style id');
  if (!system.designMd.trim() || !system.themeCss.includes('@theme'))
    throw new Error('Incomplete design style');
  const dir = `${DESIGN_RESOURCES_DIR}/${system.id}`;
  const ensureCurrent = () => {
    if (!isCurrent()) throw new Error('Design draft changed');
  };
  const spec = system.local?.designMdRaw ?? designMdWithFrontmatter(system);
  const theme = system.themeCss;
  const demo = system.resources.find((resource) => resource.role === 'demo' && resource.encoding === 'text');
  const prompt = `Use the style reference pack I selected at \`${dir}/${RESOURCE_INDEX_FILE}\` for this new design. Read it and the listed style spec, theme, and visual references before building. Follow the style without copying the demo markup or changing existing designs.`;
  // Check both required files before the first write, including incomplete packs left by a failed send.
  const existing = new Map<string, string>();
  if (destination) {
    ensureCurrent();
    const paths = ['DESIGN.md', 'theme.css', RESOURCE_INDEX_FILE];
    if (demo) paths.push('demo.html');
    await Promise.all(paths.map(async (path) => {
      const text = await destination.read(`${dir}/${path}`);
      if (text !== null) existing.set(path, text);
    }));
    ensureCurrent();
    const original = system.local?.projectPath && projectKey(system.local.projectPath) === projectKey(destination.cwd);
    for (const [file, content] of [['DESIGN.md', spec], ['theme.css', theme]]) {
      if ((original || existing.has(file) || existing.has(RESOURCE_INDEX_FILE)) && existing.get(file) !== content)
        throw new Error(`Style reference changed or conflicts with ${dir}/${file}`);
    }
    if (existing.has(RESOURCE_INDEX_FILE)) return prompt;
  }
  const written: DesignResource[] = [];
  const write = async (resource: DesignResource, data: string, required: boolean) => {
    ensureCurrent();
    try {
      if (existing.has(resource.path)) {
        if (existing.get(resource.path) !== data) return;
      } else {
        await writeFile(`${dir}/${resource.path}`, data, resource.encoding === 'text' ? 'utf8' : 'base64');
      }
      written.push(resource);
    } catch (error) {
      if (required) throw error;
    }
    ensureCurrent();
  };
  await write({ path: 'DESIGN.md', role: 'spec', encoding: 'text', content: spec, bytes: spec.length }, spec, true);
  await write({ path: 'theme.css', role: 'theme', encoding: 'text', content: theme, bytes: theme.length }, theme, true);
  if (demo?.encoding === 'text') await write({ ...demo, path: 'demo.html' }, demo.content, false);
  // The picker may have fetched a cover already. Don't wait on the network in the send path.
  if (cachedWebp) {
    const cover = system.resources.find((resource) => resource.role === 'cover' && resource.encoding === 'binary');
    if (cover?.encoding === 'binary') await write({ ...cover, path: 'cover.webp' }, cachedWebp, false);
  }
  await writeFile(`${dir}/${RESOURCE_INDEX_FILE}`, buildResourceIndex(system.name, written), 'utf8');
  ensureCurrent();
  return prompt;
}
