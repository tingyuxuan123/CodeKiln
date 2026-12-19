import type { BlockRef, MessageRef } from './refs';
export interface RangeMessage {
  ref: MessageRef;
  role: string;
  realUser?: boolean;
  group?: string;
  callIds?: string[];
  resultId?: string;
  taskIds?: string[];
}

export interface ActiveRange {
  id: BlockRef;
  start_ref: MessageRef;
  end_ref: MessageRef;
}

export interface RangeSnapshot {
  messages: RangeMessage[];
  blocks: ActiveRange[];
  currentGroup?: string;
}

export interface RangeSpec {
  start_ref: string;
  end_ref: string;
  topic: string;
  state: string[];
  decisions?: string[];
  constraints?: string[];
  refs?: string[];
}
export type ToolPairIndex = Map<string, { callPos: number | null; resultPos: number | null }>;
type BlockSpan = { id: BlockRef; sr: MessageRef; er: MessageRef; s: number; e: number };
type Completion = { index: number; crosses: boolean; start: number; end: number };
type Groups = Map<string, number[]>;
type Strings = readonly string[];
const isUser = (m: RangeMessage | null | undefined) => m?.realUser ?? m?.role === 'user';
const blockUnknown = (b: ActiveRange, side: 'start' | 'end', ref: string) =>
  `UnknownRef: active summary ${String(b.id)} references unknown ${side} message ref \`${String(ref)}\``;
const blockReversed = (b: ActiveRange) =>
  `InvalidRange: active summary ${String(b.id)} has a reversed range \`${b.start_ref}\`..\`${b.end_ref}\``;
const rangeLabel = (r: unknown) => {
  if (!r || typeof r !== 'object') return null;
  const { start_ref: start, end_ref: end } = r as Partial<RangeSpec>;
  return typeof start === 'string' && typeof end === 'string' ? `${start}..${end}` : null;
};
function prepareSnapshot(snapshot: RangeSnapshot, diags: string[]) {
  const raw: unknown = snapshot?.messages;
  const messages: readonly RangeMessage[] = Array.isArray(raw) ? raw : [];
  if (!Array.isArray(raw)) diags.push('InvalidSnapshot: messages must be an array');
  const refs = new Map<string, number>();
  messages.forEach((m, i) => {
    const ref = m?.ref;
    if (!ref) diags.push(`InvalidSnapshot: message at index ${i} is missing a string ref`);
    else if (refs.has(ref)) diags.push(`ValidationFailed: duplicate message ref \`${ref}\``);
    else refs.set(ref, i);
  });
  const blocks: BlockSpan[] = [];
  if (!Array.isArray(snapshot?.blocks)) diags.push('InvalidSnapshot: blocks must be an array');
  else {
    for (const b of snapshot.blocks) {
      if (!b || typeof b !== 'object') {
        diags.push('InvalidSnapshot: active summary block must be an object');
        continue;
      }
      const s = refs.get(b.start_ref),
        e = refs.get(b.end_ref);
      if (s === undefined) diags.push(blockUnknown(b, 'start', b.start_ref));
      if (e === undefined) diags.push(blockUnknown(b, 'end', b.end_ref));
      if (s === undefined || e === undefined) continue;
      if (s > e) diags.push(blockReversed(b));
      else blocks.push({ id: b.id, sr: b.start_ref, er: b.end_ref, s, e });
    }
  }
  const groups: Groups = new Map();
  messages.forEach((m, i) => {
    const g = m?.group;
    if (g) groups.set(g, [...(groups.get(g) ?? []), i]);
  });
  return { messages, refs, blocks, groups };
}
function buildPairs(messages: readonly RangeMessage[], diags: string[]): ToolPairIndex {
  const index: ToolPairIndex = new Map();
  messages.forEach((m, position) => {
    const add = (id: string, key: 'callPos' | 'resultPos', label: string) => {
      const entry = index.get(id) ?? { callPos: null, resultPos: null };
      if (entry[key] !== null) diags.push(`duplicate ${label} for tool call id \`${id}\``);
      else entry[key] = position;
      index.set(id, entry);
    };
    for (const id of m?.callIds ?? []) add(id, 'callPos', 'tool use');
    if (m?.resultId) add(m.resultId, 'resultPos', 'tool result');
  });
  return index;
}
export function buildToolPairIndex(messages: readonly RangeMessage[]): ToolPairIndex {
  const diags: string[] = [];
  const index = buildPairs(messages, diags);
  if (diags.length) throw new Error(diags[0]);
  return index;
}
function widen(pairs: ToolPairIndex, start: number, end: number) {
  let from = start,
    to = end;
  for (;;) {
    const pf = from,
      pt = to;
    for (const { callPos, resultPos } of pairs.values()) {
      if (callPos === null || resultPos === null) continue;
      if ((callPos >= from && callPos <= to) !== (resultPos >= from && resultPos <= to)) {
        from = Math.min(from, callPos, resultPos);
        to = Math.max(to, callPos, resultPos);
      }
    }
    if (from === pf && to === pt) return { start: from, end: to };
  }
}
function fixpoint(p: ToolPairIndex, b: readonly BlockSpan[], g: Groups, s: number, e: number) {
  let start = s,
    end = e;
  for (;;) {
    const ps = start,
      pe = end;
    const w = widen(p, start, end);
    start = w.start;
    end = w.end;
    for (const positions of g.values()) {
      const inside = positions.filter((p) => p >= start && p <= end).length;
      if (inside > 0 && inside < positions.length) {
        start = Math.min(start, positions[0]);
        end = Math.max(end, positions[positions.length - 1]);
      }
    }
    for (const span of b) {
      const inside = Math.max(0, Math.min(end, span.e) - Math.max(start, span.s) + 1);
      if (inside > 0 && inside < span.e - span.s + 1) {
        start = Math.min(start, span.s);
        end = Math.max(end, span.e);
      }
    }
    if (start === ps && end === pe) return { start, end };
  }
}
export function completeRangeFixpoint(s: RangeSnapshot, p: ToolPairIndex, a: number, b: number) {
  const { messages, blocks, groups } = prepareSnapshot(s, []);
  if (!messages.length) return { start: a, end: b };
  const start = Math.max(0, Math.min(messages.length - 1, a));
  const end = Math.max(0, Math.min(messages.length - 1, b));
  if (start > end) return { start, end };
  return fixpoint(p, blocks, groups, start, end);
}
export function renderCompressionSummary(spec: RangeSpec, archived: Strings, tasks: Strings) {
  const sections: [string, unknown][] = [
    ['Current State', spec.state],
    ['Key Decisions', spec.decisions],
    ['Active Constraints', spec.constraints],
    ['Anchors', spec.refs],
  ];
  const lines = sections.flatMap(([title, raw]) => {
    const items = Array.isArray(raw)
      ? raw
          .filter((i): i is string => typeof i === 'string' && !!i.trim())
          .map((i) => `- ${i.trimEnd()}`)
      : [];
    return [`### ${title}`, ...(items.length ? items : ['- (none)'])];
  });
  lines.push(`Archived user messages: ${archived.length ? archived.join(', ') : '(none)'}`);
  lines.push(`Delegated tasks in range: ${tasks.length ? tasks.join(', ') : '(none)'}`);
  return lines.join('\n');
}
export function validateAndPlanRanges(snap: RangeSnapshot, ranges: readonly RangeSpec[]) {
  const batchErrors: string[] = [];
  const prepared = prepareSnapshot(snap, batchErrors);
  const pairs = buildPairs(prepared.messages, batchErrors);
  if (!Array.isArray(ranges)) {
    return { errors: [...batchErrors, 'InvalidArguments: ranges must be an array'], plans: [] };
  }
  if (!ranges.length) {
    return { errors: [...batchErrors, 'InvalidArguments: ranges must not be empty'], plans: [] };
  }
  const latestUser = prepared.messages.findLastIndex((m) => isUser(m));
  const group = snap?.currentGroup ?? '';
  const groupStart = prepared.messages.findIndex((m) => !!group && m?.group === group);
  const gs = groupStart < 0 ? null : groupStart;
  const ref = gs === null ? null : prepared.messages[gs].ref;
  const unpairedProblems = (from: number, to: number) => {
    const problems: string[] = [];
    for (const [id, pair] of pairs) {
      if (pair.resultPos === null) {
        const position = pair.callPos!;
        if (position >= from && position <= to) {
          problems.push(`range contains unpaired tool call \`${id}\``);
        }
      } else if (pair.callPos === null) {
        const position = pair.resultPos;
        if (position >= from && position <= to) {
          problems.push(`range contains orphan tool result \`${id}\``);
        }
      }
    }
    return problems;
  };
  const validateRange = (spec: RangeSpec) => {
    const { messages, refs, blocks, groups } = prepared;
    const problems: string[] = [];
    const completionProblems: number[] = [];
    const fail = (message: string, completion = false) => {
      if (completion) completionProblems.push(problems.length);
      problems.push(message);
    };
    const unresolved = { problems, start: null, end: null, completion: null, validated: null };
    const raw: unknown = spec;
    if (!raw || typeof raw !== 'object') {
      fail('InvalidArguments: range must be an object');
      return unresolved;
    }
    if (typeof spec.topic !== 'string' || !spec.topic.trim())
      fail('InvalidArguments: topic must not be empty');
    const state = spec.state;
    const hasText = Array.isArray(state) && state.some((i) => typeof i === 'string' && !!i.trim());
    if (!hasText) fail('InvalidArguments: state requires at least one nonempty item');
    if (Array.isArray(state) && state.some((i) => typeof i !== 'string')) {
      fail('InvalidArguments: state must be an array of strings');
    }
    for (const field of ['decisions', 'constraints', 'refs'] as const) {
      const value = spec[field];
      if (value === undefined || value === null) continue;
      if (!Array.isArray(value) || !value.every((i) => typeof i === 'string')) {
        fail(`InvalidArguments: ${field} must be an array of strings`);
      }
    }
    const startRefOk = typeof spec.start_ref === 'string';
    const endRefOk = typeof spec.end_ref === 'string';
    if (!startRefOk) fail('InvalidArguments: start_ref must be a string');
    if (!endRefOk) fail('InvalidArguments: end_ref must be a string');
    const start = startRefOk ? refs.get(spec.start_ref) : undefined;
    const end = endRefOk ? refs.get(spec.end_ref) : undefined;
    if (startRefOk && start === undefined) {
      fail(`unknown start message ref \`${spec.start_ref}\``);
    }
    if (endRefOk && end === undefined) fail(`unknown end message ref \`${spec.end_ref}\``);
    if (start === undefined || end === undefined) return unresolved;
    if (start > end) {
      fail('reversed message range');
      return unresolved;
    }
    const groupMsg = `range end ${messages[end].ref} reaches the current response group; it must end before ${ref}`;
    if (gs !== null && end >= gs) fail(groupMsg);
    if (latestUser >= start && latestUser <= end)
      fail('the latest real user message cannot be compressed');
    for (const problem of unpairedProblems(start, end)) fail(problem);
    const w = widen(pairs, start, end);
    if (w.start !== start || w.end !== end) fail('range splits a tool pair', true);
    for (const positions of groups.values()) {
      const inside = positions.filter((p) => p >= start && p <= end).length;
      if (inside > 0 && inside < positions.length) fail('range splits a response group', true);
    }
    const supersedes: BlockRef[] = [];
    for (const b of blocks) {
      if (b.s > end || b.e < start) continue;
      if (start <= b.s && b.e <= end) supersedes.push(b.id);
      else
        fail(
          `active summary ${b.id} (${b.sr}..${b.er}) is only partially covered; cover it completely or exclude it completely`,
          true
        );
    }
    let completion: Completion | null = null;
    if (completionProblems.length) {
      const done = fixpoint(pairs, blocks, groups, start, end);
      const crosses =
        (gs !== null && done.end >= gs) ||
        (latestUser >= 0 && latestUser >= done.start && latestUser <= done.end) ||
        unpairedProblems(done.start, done.end).length > 0;
      completion = { index: completionProblems[0], crosses, start: done.start, end: done.end };
    }
    const covered = messages.slice(start, end + 1);
    const archived = covered.filter((m) => isUser(m)).map((m) => m.ref);
    const taskIds = covered.flatMap((m) => m?.taskIds ?? []).map((t) => t.trim());
    const tasks = [...new Set(taskIds.filter((t) => t.length > 0))];
    const validated = problems.length ? null : { start, end, supersedes, archived, tasks };
    return { problems, start, end, completion, validated };
  };
  const checks = ranges.map((range) => validateRange(range));
  const overlaps = checks.map((a, i) =>
    checks.flatMap((b, j) =>
      i === j || a.start === null || a.end === null || b.start === null || b.end === null
        ? []
        : a.start <= b.end && b.start <= a.end
          ? [j]
          : []
    )
  );
  checks.forEach((check, index) => {
    const c = check.completion;
    if (c) {
      const partners = c.crosses
        ? []
        : checks.flatMap((o, i) =>
            i === index || o.start === null || o.end === null || o.start > c.end || o.end < c.start
              ? []
              : [i]
          );
      const suggested = `; suggested start_ref=${prepared.messages[c.start].ref} end_ref=${prepared.messages[c.end].ref}`;
      const overlapText = ` (the suggestion overlaps ${partners.map((p) => `ranges[${p}]`).join(', ')}; merge the ranges or shrink them)`;
      const overlap = partners.length ? overlapText : '';
      const fallback =
        '; completing outward would cross the compression boundary; narrow the range so it does not intersect the tool pair, response group or active summary';
      check.problems[c.index] += c.crosses ? fallback : suggested + overlap;
    }
    for (const partner of overlaps[index]) {
      const message = `overlapping ranges[${partner}] — overlapping ranges never commit; merge the ranges or shrink them`;
      check.problems.push(message);
    }
  });
  const errors = [
    ...batchErrors,
    ...checks.flatMap((check, index) => {
      const label = rangeLabel(ranges[index]);
      const prefix = label === null ? `ranges[${index}]` : `ranges[${index}] (${label})`;
      return check.problems.map((problem) => `${prefix}: ${problem}`);
    }),
  ];
  if (errors.length) return { errors, plans: [] };
  const plans = checks.map((check, index) => {
    const v = check.validated!;
    return {
      spec: ranges[index],
      start: v.start,
      end: v.end,
      supersedes: v.supersedes,
      summary: renderCompressionSummary(ranges[index], v.archived, v.tasks),
    };
  });
  return { errors, plans };
}
