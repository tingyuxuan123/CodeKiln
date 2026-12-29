import { parseContextOccupancy } from '@shared/types/agent';
import { expect, it } from 'vitest';
import { latestPinnedTodos, latestUnfinishedTodos } from '../../renderer/lib/pinnedTodos';
import { summarizeContextOccupancy, withAutonomousOccupancy } from '../contextOccupancy';
import { projectMessage } from '../projection';

it('working_state_update drives both pinned and unfinished todos, untrusted fields never leave the worker', () => {
  const todos = [{ content: 'test', status: 'pending' }];
  const msg = projectMessage({
    role: 'toolResult',
    toolName: 'working_state_update',
    toolCallId: 'w',
    content: [],
    details: { todos, rawRequest: 'secret' },
  })!;
  const prev = projectMessage({
    role: 'toolResult',
    toolName: 'todo',
    content: [],
    details: { todos: [{ content: 'old', status: 'pending' }] },
  })!;
  expect(latestPinnedTodos([prev, msg])).toEqual({ id: 'w', todos });
  expect(latestUnfinishedTodos([prev, msg])).toEqual({ id: 'w', todos });
  expect(JSON.stringify(msg)).not.toContain('secret');
});

it('occupation projection carries only the validated report, active ranges and working state', () => {
  const base = summarizeContextOccupancy({
    systemText: '',
    instructionText: '',
    skillTexts: [],
    toolDefinitionTexts: [],
    conversationTokens: 1,
    compactionTokens: 0,
    compactedMessageCount: 0,
    reminderText: '',
    currentModelFamily: 'm',
  });
  const autonomous = {
    blocks: [
      {
        id: 'b00001',
        topic: 'ok',
        summary: 'verified',
        start_ref: 'm00001',
        end_ref: 'm00002',
        supersedes: [],
      },
    ],
    working: { goal: 'goal', revision: 1, notes: '', todos: [] },
    zone: 'normal',
    capacity: 20000,
    calibrated: true,
    restricted: false,
    remaining: 8400,
  };
  const fallback = withAutonomousOccupancy(base, () => {
    throw new Error('disk failure: secret path');
  });
  expect(fallback).toEqual({ ...base, autonomousUnavailable: true });
  expect(parseContextOccupancy(fallback)).not.toBeNull();
  expect(parseContextOccupancy({ ...fallback, autonomousUnavailable: 'reason' })).toBeNull();
  expect(parseContextOccupancy({ ...base, autonomous })?.autonomous).toEqual(autonomous);
  const scoped = {
    ...autonomous,
    deliveryTodoIds: ['qa'],
    working: {
      ...autonomous.working,
      todos: [{ id: 'qa', status: 'open', before_delivery: true, body: 'verify' }],
    },
  };
  expect(parseContextOccupancy({ ...base, autonomous: scoped })?.autonomous).toEqual(scoped);
  for (const ids of [['qa', 'qa'], [123], {}, ['other']]) {
    expect(
      parseContextOccupancy({ ...base, autonomous: { ...scoped, deliveryTodoIds: ids } })
    ).toBeNull();
  }
  for (const bad of [
    { ...autonomous, rawRequest: 'secret' },
    { ...autonomous, blocks: [{ ...autonomous.blocks[0], provider: 'oops' }] },
    { ...autonomous, working: null },
    { ...autonomous, zone: 'bogus' },
  ])
    expect(parseContextOccupancy({ ...base, autonomous: bad })).toBeNull();
});
