import { expect, it, vi } from 'vitest';
import { designMdWithFrontmatter } from '../src/design-systems/apply';
import { parseLocalDesignSystem } from '../src/design-systems/local-catalog';
import type { DesignSystem } from '../src/design-systems/types';
import { prepareStyleReference } from '../src/new-session/style-reference';

const system: DesignSystem = {
  id: 'calendar', name: 'Calendar', category: 'consumer-app', vibe: 'light', blurb: 'Clear days',
  designMd: 'Use a strong day heading', themeCss: '@theme { --color-page: white; }',
  resources: [{ path: 'examples/page.html', encoding: 'text', content: '<main>Example</main>', bytes: 20, role: 'demo' }],
};

it('writes the indexed reference and real demo, without creating a design', async () => {
  const files = new Map<string, string>();
  const writeFile = async (path: string, body: string) => { files.set(path, body); };
  const prompt = await prepareStyleReference(system, writeFile, () => true);
  expect([...files.keys()]).toEqual(['DESIGN.md', 'theme.css', 'demo.html', 'INDEX.md'].map((file) => `design-resources/calendar/${file}`));
  expect(files.get('design-resources/calendar/DESIGN.md')).toContain(system.designMd);
  expect(files.get('design-resources/calendar/theme.css')).toBe(system.themeCss);
  expect(files.get('design-resources/calendar/INDEX.md')).toContain('demo.html');
  expect(prompt).toContain('design-resources/calendar/INDEX.md');
});

it('requires current spec, theme and index writes, but can omit a failing optional preview', async () => {
  const files = new Map<string, string>();
  const writeFile = vi.fn(async (path: string, body: string) => {
    if (path.endsWith('demo.html')) throw new Error('preview unavailable');
    files.set(path, body);
  });
  await prepareStyleReference(system, writeFile, () => true);
  expect(files.get('design-resources/calendar/INDEX.md')).not.toContain('demo.html');
  for (const required of ['DESIGN.md', 'theme.css', 'INDEX.md']) {
    await expect(prepareStyleReference(system, async (path) => {
      if (path.endsWith(required)) throw new Error('cannot write');
    }, () => true)).rejects.toThrow('cannot write');
  }
});

it('stops preparation when the draft is no longer current', async () => {
  let current = true;
  const writeFile = vi.fn(async () => { current = false; });
  await expect(prepareStyleReference(system, writeFile, () => current)).rejects.toThrow();
  expect(writeFile).toHaveBeenCalledTimes(1);
});

const rawSpec = '---\r\nsystem: calendar\r\nauthor: Studio\r\ncategory: dev\r\ntagline-zh: 日历\r\n---\r\n\r\n# Calendar\r\n';
const local = parseLocalDesignSystem({ id: 'calendar', projectPath: '/a', designMdRaw: rawSpec, themeCss: system.themeCss })!.system;
const prefix = 'design-resources/calendar/';
const existing = new Map([['DESIGN.md', rawSpec], ['theme.css', local.themeCss], ['INDEX.md', 'My own index']]);
const read = async (rel: string) => existing.get(rel.slice(prefix.length)) ?? null;

it('applying a local pack retains metadata and never invents an upstream or a license', () => {
  expect(designMdWithFrontmatter(local)).toContain('author: Studio');
  const plain = parseLocalDesignSystem({ id: 'plain', designMdRaw: '# Mine', themeCss: system.themeCss })!.system;
  const applied = designMdWithFrontmatter(plain);
  expect(applied).toContain('system: plain');
  expect(applied).not.toMatch(/source:|license:/);
});

it('creates only a missing inventory for a valid project-local pack', async () => {
  const files = new Map<string, string>();
  await prepareStyleReference(local, async (rel, body) => { files.set(rel, body); }, () => true, undefined,
    { cwd: '/a', read: async (rel) => rel.endsWith('INDEX.md') ? null : read(rel) });
  expect([...files.keys()]).toEqual([`${prefix}INDEX.md`]);
  expect(files.get(`${prefix}INDEX.md`)).toContain('theme.css');
});

it('references an existing local pack without overwriting the spec, theme or inventory', async () => {
  const write = vi.fn();
  const prompt = await prepareStyleReference(local, write, () => true, undefined, { cwd: '/a', read });
  expect(prompt).toContain(`${prefix}INDEX.md`);
  expect(write).not.toHaveBeenCalled();
});

it('preserves original metadata on copy, including unknown keys, line endings and no default upstream', async () => {
  const files = new Map<string, string>();
  await prepareStyleReference(local, async (rel, body) => { files.set(rel, body); }, () => true, undefined,
    { cwd: '/b', read: async () => null });
  expect(files.get(`${prefix}DESIGN.md`)).toBe(rawSpec);
  expect(files.get(`${prefix}INDEX.md`)).toContain('theme.css');
});

it('does not recreate a vanished original or partially replace a conflicting target', async () => {
  for (const target of [
    { cwd: '/a', read: async () => null },
    { cwd: '/b', read: async (rel: string) => rel.endsWith('theme.css') ? '@theme { --test: foreign; }' : null },
  ]) {
    const write = vi.fn();
    await expect(prepareStyleReference(local, write, () => true, undefined, target)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  }
});
