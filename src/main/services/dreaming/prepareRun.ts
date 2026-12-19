import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseObjectRef } from '@shared/contextEngine/refs';
import type { RunManifest } from '@shared/memory/dreamPolicy';
import type { ResidentWiki, ReviewedHead, StoredEntry } from '@shared/memory/types';
import { gitDiffBytes, gitLsTreeBytes, isCommitObject } from './gitInspect';
import { formalManifestDir, saveRunManifest } from './reconcile';
import { dreamRunDir, ensureDreamingWorkspace } from './workspace';

export interface NoteSelection {
  consume: Record<string, string>;
  deps: Record<string, string>;
  byId: Map<string, StoredEntry>;
}

/**
 * Partition project notes into:
 * - `consume`: active notes not yet digested at their current content hash
 * - `deps`: already-digested notes referenced in the base wiki pages' `sources`
 */
export function selectDreamNotes(
  notes: readonly StoredEntry[],
  projectKey: string,
  baseWiki?: ResidentWiki
): NoteSelection {
  const consumed = baseWiki?.consumed ?? {};
  const byId = new Map<string, StoredEntry>();
  const consume: Record<string, string> = {};
  for (const stored of notes) {
    byId.set(stored.entry.id, stored);
    if (stored.entry.status === 'active' && consumed[stored.entry.id] !== stored.content_hash) {
      consume[stored.entry.id] = stored.content_hash;
    }
  }
  const deps: Record<string, string> = {};
  if (baseWiki) {
    for (const page of baseWiki.pages) {
      for (const source of page.header.sources) {
        let parsed: ReturnType<typeof parseObjectRef>;
        try {
          parsed = parseObjectRef(source);
        } catch {
          continue;
        }
        if (
          parsed.kind !== 'memory' ||
          parsed.projectKey !== projectKey ||
          !parsed.id.startsWith('n')
        )
          continue;
        if (parsed.id in consume) continue;
        const stored = byId.get(parsed.id);
        if (stored) {
          deps[parsed.id] = stored.content_hash;
        }
      }
    }
  }
  return { consume, deps, byId };
}

export interface PrepareRunInput {
  userData: string;
  projectKey: string;
  projectRoot: string;
  runId: string;
  notes: readonly StoredEntry[];
  baseWiki?: ResidentWiki;
  head?: ReviewedHead;
}

export interface PreparedDreamRun {
  runId: string;
  runDir: string;
  manifest: RunManifest;
  hasSourceDiff: boolean;
  hasSourceTree: boolean;
}

export async function prepareDreamRun(input: PrepareRunInput): Promise<PreparedDreamRun> {
  await ensureDreamingWorkspace(input.userData);
  const runDir = dreamRunDir(input.userData, input.projectKey, input.runId);
  const notesDir = path.join(runDir, 'inputs', 'notes');
  const basePagesDir = path.join(runDir, 'inputs', 'base_pages');
  const candidateDir = path.join(runDir, 'candidate');

  await mkdir(notesDir, { recursive: true, mode: 0o700 });
  await mkdir(basePagesDir, { recursive: true, mode: 0o700 });
  await mkdir(candidateDir, { recursive: true, mode: 0o700 });

  const selection = selectDreamNotes(input.notes, input.projectKey, input.baseWiki);
  for (const id of new Set([...Object.keys(selection.consume), ...Object.keys(selection.deps)])) {
    const stored = selection.byId.get(id);
    if (!stored) continue;
    await writeFile(path.join(notesDir, `${id}.md`), stored.raw, 'utf8');
  }

  if (input.baseWiki) {
    for (const page of input.baseWiki.pages) {
      await writeFile(path.join(basePagesDir, `${page.slug}.md`), page.raw, 'utf8');
      await writeFile(path.join(candidateDir, `${page.slug}.md`), page.raw, 'utf8');
    }
  }

  let hasSourceDiff = false;
  let hasSourceTree = false;
  if (input.head) {
    const prevHead = input.baseWiki?.meta.reviewed_head;
    if (prevHead && (await isCommitObject(input.projectRoot, prevHead.oid))) {
      const diff = await gitDiffBytes(input.projectRoot, prevHead.oid, input.head.oid);
      await writeFile(path.join(runDir, 'inputs', 'source.diff'), diff);
      hasSourceDiff = true;
    } else {
      const tree = await gitLsTreeBytes(input.projectRoot, input.head.oid);
      await writeFile(path.join(runDir, 'inputs', 'source.tree'), tree);
      hasSourceTree = true;
    }
  }

  const manifest: RunManifest = {
    run_id: input.runId,
    revision: 0,
    consume: selection.consume,
    deps: selection.deps,
    ...(input.baseWiki ? { base: input.baseWiki.meta.version } : {}),
    ...(input.head ? { head: input.head } : {}),
  };

  // Authoritative manifest lives under the project's dream state dir; runDir gets a replica.
  await saveRunManifest(formalManifestDir(input.userData, input.projectKey, input.runId), manifest);
  await saveRunManifest(runDir, manifest);

  return { runId: input.runId, runDir, manifest, hasSourceDiff, hasSourceTree };
}
