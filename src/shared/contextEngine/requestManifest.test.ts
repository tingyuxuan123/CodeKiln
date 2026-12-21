import { expect, it } from 'vitest';
import { evaluateBudget } from './budgetCalibration';
import { isRequestRecord } from './requestManifest';

const budget = evaluateBudget(
  { modelConfigIdentity: '', samples: [] },
  { contextWindow: 20000 },
  5000
);
const sent = {
  revision: 'e1',
  budget,
  restricted: false,
  partitions: [{ name: 'conversation', tokens: 5000 }],
  largest: [{ ref: 'm00001', tokens: 4600 }],
};
const data = { version: 1, lastSent: sent, nextPreview: sent };

it('only accepts internally consistent bounded aggregates without arbitrary payload fields', () => {
  expect(isRequestRecord(data)).toBe(true);
  for (const bad of [
    { ...sent, rawMessages: ['prompt'] },
    { ...sent, budget: { ...budget, calibrationNote: 'private prompt' } },
    { ...sent, largest: [{ ref: 'api-key', tokens: 12 }] },
    { ...sent, largest: Array(6).fill(sent.largest[0]) },
    { ...sent, partitions: [{ name: 'secret', tokens: 5000 }] },
    { ...sent, partitions: [] },
    { ...sent, budget: { ...budget, remaining: 12 } },
    { ...sent, actualInput: 5, cachedRead: 6 },
    { ...sent, cacheWrite: 1 },
    { ...sent, budget: { ...budget, occupancy: 56 } },
  ])
    expect(isRequestRecord({ ...data, lastSent: bad })).toBe(false);
  expect(isRequestRecord({ ...data, nextPreview: { ...sent, actualInput: 8 } })).toBe(false);
});
