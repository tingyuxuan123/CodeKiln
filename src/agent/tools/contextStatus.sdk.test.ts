import { expect, it } from 'vitest';
import { sdk } from '../contextEngine/sessionFixture';

it('pi 同一轮第二次 context_status 能接续第一次交给模型的游标', async () => {
  const steps: Parameters<typeof sdk>[0] = [
    { name: 'context_status', args: { include: ['tasks'] } },
  ];
  const { session, requests, engine } = await sdk(steps);
  const todos = Array.from({ length: 60 }, (_, i) => ({
    id: `t${i}`,
    body: `todo ${i} ${'x'.repeat(165)}`,
    status: 'open' as const,
    before_delivery: true,
  }));
  engine.ledger.save({ revision: 1, goal: '', notes: '', todos });
  const refs: string[] = [];
  let pages = 0;
  session.subscribe((event) => {
    if (
      event.type !== 'message_end' ||
      event.message.role !== 'toolResult' ||
      event.message.isError
    )
      return;
    const block = event.message.content[0];
    if (block?.type !== 'text') return;
    const page = JSON.parse(block.text);
    for (const item of page.items) refs.push(item.value.ref);
    if (++pages < 5 && page.next_cursor) {
      steps.push({
        name: 'context_status',
        args: { include: ['tasks'], cursor: page.next_cursor },
      });
    }
  });
  await session.prompt('List all pending items');
  expect(pages).toBeGreaterThan(1);
  expect(refs).toEqual(todos.map(({ id }) => `todo/${id}`));
  expect(requests).toHaveLength(pages + 1);
  const second = requests[2].messages.find(
    (m) => m.role === 'toolResult' && m.toolCallId === 'call2'
  );
  expect(second).toMatchObject({ isError: false });
});
