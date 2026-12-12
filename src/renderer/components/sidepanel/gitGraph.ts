import type { GitLogRow } from '@shared/types/gitTools';

/** Each open lane points at the next ancestor. Collapse duplicates at a merge base. */
export function gitGraph(commits: Pick<GitLogRow, 'hash' | 'parents'>[], filtered = false) {
  const visible = filtered ? new Set(commits.map((row) => row.hash)) : null;
  let lanes: string[] = [];
  return commits.map(({ hash, parents: all }) => {
    const parents = visible ? all.filter((id) => visible.has(id)) : all;
    const incoming = lanes.includes(hash);
    if (!incoming) lanes.push(hash);
    const lane = lanes.indexOf(hash);
    const next = lanes.filter((id) => id !== hash);
    next.splice(lane, 0, ...parents.filter((id) => !next.includes(id)));
    const positions = new Map(next.map((id, i) => [id, i]));
    const pass = lanes.flatMap((id, i) => (id === hash ? [] : [[i, positions.get(id) ?? i]]));
    const out = parents.map((id) => positions.get(id) ?? lane);
    const width = Math.max(lanes.length, next.length);
    lanes = next;
    return { incoming, lane, pass, out, width };
  });
}
