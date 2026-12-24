import { describe, expect, it } from 'vitest';
import { CONTEXT_ENGINE_PROMPT as prompt } from './prompt';

describe('permanent memory guidance', () => {
  it('distinguishes the snapshot from project knowledge that needs a lookup', () => {
    expect(prompt).toContain('<memory_snapshot>');
    expect(prompt).toMatch(/search_context[^\n]*scope: "memory"/);
    expect(prompt).toMatch(/read_context[^\n]*scope: "memory"[^\n]*kind: "object", ref/);
    expect(prompt).toMatch(/never override[^\n]*tool permissions/i);
  });

  it('conditions writes on tool availability and states the three distinct contracts', () => {
    expect(prompt).toContain('When memory_write is available');
    expect(prompt).not.toContain('project_id');
    expect(prompt).toMatch(/create[^\n]*omit id[^\n]*expected_hash/i);
    expect(prompt).toMatch(/user_rule[^\n]*body[^\n]*quote/);
    expect(prompt).toMatch(/note[^\n]*project[^\n]*working_state_update/);
    expect(prompt).toMatch(
      /user_rule[^\n]*quote_ref[^\n]*why_long_term[^\n]*audience[^\n]*sources/
    );
    expect(prompt).toMatch(/proposal[^\n]*audience[^\n]*backends[^\n]*evidence[^\n]*sources/);
    expect(prompt).toMatch(/Never store[^\n]*credentials/);
    expect(prompt).toMatch(/read_context[^\n]*snapshot_revision[^\n]*expected_hash/);
  });
});
