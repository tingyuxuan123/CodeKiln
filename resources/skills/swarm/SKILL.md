---
name: swarm
description: "Run this task with a Swarm: split independent work across parallel workers in isolated working copies, coordinate on the board, verify, land, and wrap up."
disable-model-invocation: true
metadata:
  codekiln-swarm: "0"
---

<!-- Adapted from Open-Vetta (Apache-2.0) for CodeKiln Swarm -->

# Do this task with a Swarm

The user invoked `/skill:swarm` to ask you to coordinate this task as a Swarm. You are the coordinator (queen): you decide who to spawn, how many, which CodeKiln agent types/models to assign, and how to split the work.

## 1. Check whether a Swarm is worth it

Each worker opens its own model session. Handle the task directly yourself (and briefly say why) when:
- It is a single small change, question, or lookup you can finish in a few steps.
- Every step depends strictly on the previous one, leaving no real parallelism.
- All parts edit the same few lines, so landing would immediately conflict.

Otherwise spawn workers via `swarm_spawn`.

## 2. Split the work cleanly

- Cut along non-overlapping boundaries (modules, files, research areas, or change + independent verification).
- Prefer a few substantial slices over many tiny ones. Start with work that can run in parallel now; add more workers later if needed.
- Choose `kind` for each worker:
  - `general` when the worker writes files (gets an isolated working copy in `copy` mode, or explicit `paths` in `shared` mode).
  - `readonly` when the worker only reads and reports.
  - `verifier` when the worker tests or reviews another worker's isolated copy before landing.
- Optionally pass `agent_type` (e.g. `worker`, `scout`, `reviewer`, `tester`, or a custom CodeKiln agent type) and `model` when specialization helps.
- Choose each worker's `model` from the names listed by `swarm_spawn` to match task complexity, and consider a different model for independent verification.
- Keep `workspace` at default `copy` for code changes. Use `shared` only when every file belongs exclusively to one worker and half-finished files will not break anyone else; declare non-empty `paths` for every `general` worker.
- Give each worker a short, unique lowercase name (e.g. `api`, `ui`, `tests`).

## 3. Plan goal and tasks

The user tracks the Swarm by its goal and task cells:
- Pass a concise one-line `goal` and initial `tasks` list (in the user's language) on the first `swarm_spawn`.
- Update tasks with `swarm_tasks` once you accept a worker's result (mark `done`, add, reassign, or `cancelled` as the plan evolves).

## 4. Write self-contained briefs

Workers do not see your conversation history. Every brief must include:
- The overall goal and how this slice fits in.
- Exact scope: what to own and what not to touch.
- Key facts, paths, decisions, and constraints from the user.
- Clear acceptance criteria and what to report back.

## 5. Coordinate, verify, land, and end

- While any worker is live, your own session is strictly read-only — read files, inspect progress, answer worker questions promptly via `board_post`, and let workers do the edits.
- For non-trivial changes, give a `verifier` the finished worker's name and copy path. Ask for a `board_post` to `["coordinator"]` with `intent: "inform"`, evidence in `text`, and `verdict: {worker: "api", result: "passed"}` (or `"failed"` / `"inconclusive"`). An @mention alone is not a verdict. Recheck after changes; never report an outdated verdict as passed.
- Land finished workers one by one via `swarm_land`. A conflict stays in the copy and wakes the affected worker. Wait for its resolution before retrying. For a whole-file conflict, use `accept_coordinator` only for the exact reported paths you explicitly intend to keep from the workspace. This preserves other worker changes; do not discard an entire copy to resolve one file.
- Remove idle workers you no longer need with `swarm_remove` (explicitly `land` or `discard` any unlanded changes).
- Finish with `swarm_end` and a concise summary for the user: what was done, what was verified, and any open items.
