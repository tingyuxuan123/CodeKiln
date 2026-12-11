import { designMdWithFrontmatter } from '../design-systems/apply';
import type { DesignResource, DesignSystem } from '../design-systems/types';
import { buildResourceIndex, DESIGN_RESOURCES_DIR, RESOURCE_INDEX_FILE } from '../gallery/start-from-system';

type Write = (rel: string, body: string, encoding: 'utf8' | 'base64') => Promise<void>;

/** Return model context only after the mandatory files and the inventory actually reach disk. */
export async function prepareStyleReference(
  system: DesignSystem,
  writeFile: Write,
  isCurrent: () => boolean,
  cachedWebp?: string
): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(system.id)) throw new Error('Invalid design style id');
  if (!system.designMd.trim() || !system.themeCss.includes('@theme'))
    throw new Error('Incomplete design style');
  const dir = `${DESIGN_RESOURCES_DIR}/${system.id}`;
  const ensureCurrent = () => {
    if (!isCurrent()) throw new Error('Design draft changed');
  };
  const written: DesignResource[] = [];
  const write = async (resource: DesignResource, data: string, required: boolean) => {
    ensureCurrent();
    try {
      await writeFile(`${dir}/${resource.path}`, data, resource.encoding === 'text' ? 'utf8' : 'base64');
      written.push(resource);
    } catch (error) {
      if (required) throw error;
    }
    ensureCurrent();
  };
  const spec = designMdWithFrontmatter(system);
  await write({ path: 'DESIGN.md', role: 'spec', encoding: 'text', content: spec, bytes: spec.length }, spec, true);
  const theme = system.themeCss;
  await write({ path: 'theme.css', role: 'theme', encoding: 'text', content: theme, bytes: theme.length }, theme, true);
  const demo = system.resources.find((resource) => resource.role === 'demo' && resource.encoding === 'text');
  if (demo?.encoding === 'text') await write({ ...demo, path: 'demo.html' }, demo.content, false);
  // The picker may have fetched a cover already. Don't wait on the network in the send path.
  if (cachedWebp) {
    const cover = system.resources.find((resource) => resource.role === 'cover' && resource.encoding === 'binary');
    if (cover?.encoding === 'binary') await write({ ...cover, path: 'cover.webp' }, cachedWebp, false);
  }
  await writeFile(`${dir}/${RESOURCE_INDEX_FILE}`, buildResourceIndex(system.name, written), 'utf8');
  ensureCurrent();
  return `Use the style reference pack I selected at \`${dir}/${RESOURCE_INDEX_FILE}\` for this new design. Read it and the listed style spec, theme, and visual references before building. Follow the style without copying the demo markup or changing existing designs.`;
}
