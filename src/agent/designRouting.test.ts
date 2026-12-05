import { describe, expect, it } from 'vitest';
import { designWorkflowRouting } from './designRouting';

describe('designWorkflowRouting', () => {
  it('returns undefined when design tools are inactive (disabled or remote session)', () => {
    expect(designWorkflowRouting(new Set(['read', 'edit', 'ask_user']))).toBeUndefined();
  });

  it('routes routine page edits to vetta-ui-craft and offers canvas-vs-code choice for major redesigns', () => {
    const text = designWorkflowRouting(new Set(['vetd_create', 'read', 'edit', 'ask_user']))!;
    expect(text).toContain('vetta-ui-craft');
    expect(text).toContain('vetta-ui-design');
    expect(text).toContain('ask_user');
    expect(text).toMatch(/minor|routine/i);
    expect(text).toMatch(/major.*redesign|new.*screen/i);
    expect(text).toContain('.vetd');
    expect(text).not.toContain('Do not ask');
  });

  it('omits ask_user guidance when ask_user tool is not enabled', () => {
    const text = designWorkflowRouting(new Set(['vetd_create', 'read']))!;
    expect(text).toContain('vetta-ui-craft');
    expect(text).not.toContain('ask_user');
  });
});
