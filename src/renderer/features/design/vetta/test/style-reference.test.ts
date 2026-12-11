import { expect, it, vi } from 'vitest';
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
