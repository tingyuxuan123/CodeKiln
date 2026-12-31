import { expect, it, vi } from 'vitest';
import { createFontLister } from './fonts';

it('returns cached family names only; rejects private names, paths and CSS fragments', async () => {
  const scan = vi.fn(async () =>
    JSON.stringify({
      SPFontsDataType: [
        {
          path: '/Library/a.ttc',
          typefaces: [
            { family: 'Inter' },
            { family: 'Inter' },
            { family: '苹方' },
            { family: '.Hidden' },
            { family: '../secret' },
            { family: 'Bad;url(x)' },
            { family: 1 },
          ],
        },
      ],
    })
  );
  const list = createFontLister('darwin', scan);
  expect((await list()).sort()).toEqual(['Inter', '苹方']);
  await list();
  expect(scan).toHaveBeenCalledOnce();
});

it('reads Windows and Linux families and degrades on unavailable or corrupt scans', async () => {
  expect(await createFontLister('linux', async () => ' Noto Sans\nNoto Sans\n/unsafe\n')()).toEqual(
    ['Noto Sans']
  );
  expect(
    await createFontLister(
      'win32',
      async () => '    Segoe UI (TrueType)    REG_SZ    segoeui.ttf\r\n'
    )()
  ).toEqual(['Segoe UI']);
  expect(await createFontLister('darwin', async () => '{')()).toEqual([]);
  expect(
    await createFontLister('linux', async () => {
      throw new Error('ENOENT');
    })()
  ).toEqual([]);
});
