import { expect, it } from 'vitest';
import { gitGraph } from './gitGraph';

it('does not create unlimited ghost lanes for parents hidden by history filters', () => {
  const filtered = Array.from({ length: 200 }, (_, i) => ({
    hash: `hit${i}`,
    parents: [`hidden${i}`],
  }));
  expect(Math.max(...gitGraph(filtered, true).map((r) => r.width))).toBe(1);
});

it('splits a merge into two lanes and rejoins without duplicating the parent', () => {
  const rows = gitGraph([
    { hash: 'merge', parents: ['b', 'c'] },
    { hash: 'c', parents: ['a'] },
    { hash: 'b', parents: ['a'] },
    { hash: 'a', parents: [] },
  ]);
  expect(rows.map((row) => row.lane)).toEqual([0, 1, 0, 0]);
  expect(rows[0].out).toEqual([0, 1]);
  expect(rows[2].pass).toEqual([[1, 0]]);
  expect(rows[3].out).toEqual([]);
});
it('starts unrelated roots without a false connecting line', () => {
  expect(
    gitGraph([
      { hash: 'x', parents: [] },
      { hash: 'y', parents: [] },
    ]).map((row) => row.incoming)
  ).toEqual([false, false]);
});
