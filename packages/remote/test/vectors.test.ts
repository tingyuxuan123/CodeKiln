import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { generatedVectors } from '../vectors/generate';

it('publishes shared JSON fixtures', () => {
  const vectors = JSON.parse(
    readFileSync(new URL('../vectors/protocol-v1.json', import.meta.url), 'utf8')
  );
  expect(vectors).toEqual(generatedVectors);
});
