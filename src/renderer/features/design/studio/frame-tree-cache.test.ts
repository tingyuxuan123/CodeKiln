import { expect, it, vi } from 'vitest';
import { findDesignMatches } from './document-tools';
import { filterFrameTree, frameTreeCache } from './frame-tree-cache';

const source = `export default () => <main>
  <section data-layer-name="Card"><h1 data-layer-name="Title">查询结果</h1><span>Other</span></section>
  <svg viewBox="0 0 24 24"><path d="M0 0" /></svg>
</main>`;

it('lazily shares reads within a session, but never accepts late results after a new revision', async () => {
  let deliver!: (text: string) => void;
  const owner = {
    readFrameSource: vi
      .fn(async () => source)
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            deliver = resolve;
          })
      ),
  };
  const first = frameTreeCache(owner, 1);
  expect(owner.readFrameSource).not.toHaveBeenCalled();
  const old = first.read('home');
  expect(frameTreeCache(owner, 1).read('home')).toBe(old);
  expect(owner.readFrameSource).toHaveBeenCalledTimes(1);
  const next = frameTreeCache(owner, 2);
  const current = await next.read('home');
  deliver('export default () => <p>stale</p>');
  expect(await old).toBeNull();
  expect(await next.read('home')).toBe(current);
  expect(owner.readFrameSource).toHaveBeenCalledTimes(2);
  expect(await frameTreeCache({ readFrameSource: async () => source }, 2).read('home')).not.toBe(
    current
  );
});

it('retains matching ancestry and exact source locations, not SVG internals, while simplifying anonymous shells', async () => {
  const cache = frameTreeCache({ readFrameSource: async () => source }, 0);
  const frame = await cache.read('home');
  const all = filterFrameTree(frame!.rows, '', false);
  expect(all.map((row) => row.tag)).toEqual(['main', 'section', 'h1', 'span', 'svg']);
  expect(filterFrameTree(frame!.rows, '', true).map((row) => row.tag)).toEqual([
    'section',
    'h1',
    'span',
    'svg',
  ]);
  const match = filterFrameTree(frame!.rows, ' 查询 ', true);
  expect(match.map((row) => [row.name, row.depth])).toEqual([
    ['Card', 0],
    ['Title', 1],
  ]);
  expect(match.at(-1)?.target).toBe(`frames/home.tsx:2:${source.split('\n')[1].indexOf('<h1')}`);
  expect(filterFrameTree(frame!.rows, 'caRD', false).map((row) => row.tag)).toEqual([
    'main',
    'section',
  ]);
});

it('indexes explicit layer names even with accessible names and never fabricates a layer for an empty absolute board', async () => {
  const owner = {
    readFrameSource: async (id: string) =>
      id === 'empty'
        ? 'export default () => <div style={{position:"relative",width:"100%",height:"100%",overflow:"hidden"}} />'
        : 'export default () => <section><img data-layer-name="Logo" alt="Product" /></section>',
  };
  const cache = frameTreeCache(owner, 1);
  expect((await cache.read('empty'))?.rows).toEqual([]);
  const frames = [{ id: 'home', title: 'Home' }];
  for (const text of ['Logo', 'Product'])
    expect(
      (
        await findDesignMatches(
          frames,
          owner.readFrameSource,
          text,
          new AbortController().signal,
          cache
        )
      ).map((hit) => hit.label)
    ).toEqual([text]);
});

it('uses the same label index as Cmd+F, skips invalid frames, retries failed reads and never includes code', async () => {
  const owner = {
    readFrameSource: vi.fn(async (id: string) => {
      if (id === 'broken') throw new Error('missing');
      return id === 'home'
        ? source
        : 'export default () => <div style={{color:"query"}}><p>查询</p>{list.map(x=><b>{x}</b>)}</div>';
    }),
  };
  const cache = frameTreeCache(owner, 2);
  const frames = ['broken', 'home', 'other'].map((id) => ({ id, title: id }));
  const signal = new AbortController().signal;
  const hits = await findDesignMatches(frames, owner.readFrameSource, '查询', signal, cache);
  expect(hits.map((hit) => hit.frameId)).toEqual(['home', 'other']);
  expect(hits[0].source).toBe(
    (await cache.read('home'))!.rows.find((row) => row.tag === 'h1')!.target
  );
  expect(await findDesignMatches(frames, owner.readFrameSource, 'query', signal, cache)).toEqual(
    []
  );
  expect(owner.readFrameSource.mock.calls.map(([id]) => id)).toEqual([
    'broken',
    'home',
    'other',
    'broken',
  ]);
});
