import { createHash } from 'node:crypto';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseObjectRef } from '@shared/contextEngine/refs';
import { DREAM_TOC_CHAR_BUDGET } from '@shared/memory/dreamPolicy';
import { decodeWikiPage } from '@shared/memory/frontmatter';
import { assertNoSecrets } from '@shared/memory/secretScan';
import { MemoryError } from '@shared/memory/types';
import { validWikiSlug } from '@shared/memory/wikiHash';
import { scopeDirectory } from '../memory/paths';
import type { MemoryService } from '../memory/store';
import { formalManifestDir, loadRunManifest, saveRunManifest, updateDreamState } from './reconcile';
import { dreamStateDir } from './workspace';

export interface PublishTarget {
  userData: string;
  projectKey: string;
  runId: string;
  runDir: string;
}

export interface PublishWikiInput {
  consumed: string[];
  manifest_revision: number;
  summary: string;
}

export interface PublishWikiDeps {
  memory: MemoryService;
  resolveSource: (ref: string) => Promise<unknown>;
  onPublished?: (projectKey: string, version: number) => void;
}

export type PublishWikiResult = {
  state: 'published' | 'already_committed';
  version: number;
  content_version: string;
};

interface CandidatePage {
  slug: string;
  raw: string;
  title: string;
  summary: string;
  listed: boolean;
  sources: string[];
}

class NoteConflictError extends Error {
  constructor(readonly mismatches: Array<{ id: string; raw?: string }>) {
    super('notes_changed');
  }
}

const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function readCandidatePages(runDir: string, projectKey: string): Promise<CandidatePage[]> {
  const candidateDir = path.join(runDir, 'candidate');
  let names: string[];
  try {
    names = await readdir(candidateDir);
  } catch (error) {
    if (isNotFound(error)) {
      throw new MemoryError('InvalidFile', 'Run candidate directory does not exist');
    }
    throw error;
  }

  const pages: CandidatePage[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.md')) continue;
    const slug = name.slice(0, -3);
    if (!validWikiSlug(slug)) {
      throw new MemoryError('InvalidArguments', `Invalid wiki page slug "${slug}"`);
    }
    const raw = await readFile(path.join(candidateDir, name), 'utf8');
    // Scan raw bytes before decoding so no header/body shape hides a secret.
    assertNoSecrets(raw);
    const { header } = decodeWikiPage(raw);
    if (header.title.trim().length === 0 || [...header.title].length > 80) {
      throw new MemoryError('InvalidArguments', `Page ${slug}: title must be 1-80 characters`);
    }
    if ([...header.summary].length > 80) {
      throw new MemoryError('InvalidArguments', `Page ${slug}: summary must be <= 80 characters`);
    }
    for (const source of header.sources) {
      const parsed = parseObjectRef(source);
      const qualified =
        (parsed.kind === 'memory' &&
          (parsed.projectKey === undefined || parsed.projectKey === projectKey)) ||
        (parsed.kind === 'wiki' &&
          (parsed.projectKey === undefined || parsed.projectKey === projectKey)) ||
        (parsed.kind === 'message' && Boolean(parsed.sessionId)) ||
        ((parsed.kind === 'delivery' || parsed.kind === 'event') &&
          (parsed.projectKey === undefined || parsed.projectKey === projectKey));
      if (!qualified) {
        throw new MemoryError(
          'InvalidArguments',
          `Page ${slug}: source "${source}" must be a fully qualified reference in the source project`
        );
      }
    }
    pages.push({
      slug,
      raw,
      title: header.title,
      summary: header.summary,
      listed: header.listed,
      sources: header.sources,
    });
  }
  return pages;
}

function referencedNoteIds(pages: readonly CandidatePage[], projectKey: string): string[] {
  const ids = new Set<string>();
  for (const page of pages) {
    for (const source of page.sources) {
      const parsed = parseObjectRef(source);
      if (
        parsed.kind === 'memory' &&
        parsed.projectKey === projectKey &&
        parsed.id.startsWith('n')
      ) {
        ids.add(parsed.id);
      }
    }
  }
  return [...ids];
}

async function readLiveNote(
  userData: string,
  projectKey: string,
  id: string
): Promise<{ raw: string; hash: string } | undefined> {
  const notePath = path.join(scopeDirectory(userData, 'project', projectKey), 'notes', `${id}.md`);
  try {
    const raw = await readFile(notePath, 'utf8');
    return { raw, hash: sha256(raw) };
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

function tocLineLength(title: string, ref: string, summary: string): number {
  return [...`- [${title}](${ref}) — ${summary}`].length + 1;
}

export async function publishWikiForRun(
  deps: PublishWikiDeps,
  target: PublishTarget,
  args: PublishWikiInput
): Promise<PublishWikiResult> {
  // Step 1: idempotency check BEFORE argument validation.
  const already = await deps.memory.wikiRunCommitted('project', target.projectKey, target.runId);
  if (already) {
    return {
      state: 'already_committed',
      version: already.version,
      content_version: already.content_version,
    };
  }

  // Step 2: offline validation.
  assertNoSecrets(args.summary);
  const formalDir = formalManifestDir(target.userData, target.projectKey, target.runId);
  const manifest = await loadRunManifest(formalDir);
  if (args.manifest_revision !== manifest.revision) {
    throw new MemoryError(
      'InvalidArguments',
      `manifest_revision ${args.manifest_revision} is stale; current revision is ${manifest.revision}`
    );
  }

  const pages = await readCandidatePages(target.runDir, target.projectKey);

  // Verify frozen note copies still match manifest unless the live note also drifted
  // (which belongs to the conflict refresh path below).
  const notesInputDir = path.join(target.runDir, 'inputs', 'notes');
  const trackedEntries = { ...manifest.deps, ...manifest.consume };
  for (const [id, expectedHash] of Object.entries(trackedEntries)) {
    let frozenOk = false;
    try {
      const frozenBytes = await readFile(path.join(notesInputDir, `${id}.md`));
      frozenOk = sha256(frozenBytes) === expectedHash;
    } catch {
      frozenOk = false;
    }
    if (frozenOk) continue;
    const live = await readLiveNote(target.userData, target.projectKey, id);
    if (live?.hash === expectedHash) {
      throw new MemoryError(
        'InvalidFile',
        `Frozen input inputs/notes/${id}.md is missing or corrupted; nothing was published`
      );
    }
  }

  // Verify every declared source resolves inside the source project.
  for (const page of pages) {
    for (const source of page.sources) {
      const resolved = await deps.resolveSource(source);
      if (!resolved) {
        throw new MemoryError(
          'UnknownRef',
          `Page ${page.slug}: source "${source}" does not resolve in the source project`
        );
      }
    }
  }

  // Shared 4000-character TOC budget across global + candidate listed pages.
  let tocChars = 0;
  const globalWiki = await deps.memory.readWikiVersion('global');
  if (globalWiki) {
    for (const page of globalWiki.pages) {
      if (page.header.listed) {
        tocChars += tocLineLength(page.header.title, page.ref, page.header.summary);
      }
    }
  }
  for (const page of pages) {
    if (page.listed) {
      const ref = `project:${target.projectKey}:wiki/${page.slug}`;
      tocChars += tocLineLength(page.title, ref, page.summary);
    }
  }
  if (tocChars > DREAM_TOC_CHAR_BUDGET) {
    throw new MemoryError(
      'InvalidArguments',
      `Listed wiki table of contents is ${tocChars} characters, exceeding the ${DREAM_TOC_CHAR_BUDGET}-character budget shared with global`
    );
  }

  // Only notes actually consumed or cited by candidate pages can trigger a conflict.
  const depIds = new Set([...args.consumed, ...referencedNoteIds(pages, target.projectKey)]);
  const baseWiki = manifest.base
    ? await deps.memory.readWikiVersion('project', target.projectKey, manifest.base)
    : undefined;
  const cumulativeConsumed: Record<string, string> = { ...(baseWiki?.consumed ?? {}) };
  const pageMap: Record<string, string> = {};
  for (const page of pages) pageMap[page.slug] = page.raw;

  try {
    const outcome = await deps.memory.publishWikiDream(
      {
        scope: 'project',
        projectKey: target.projectKey,
        base: manifest.base,
        origin: 'dream',
        runId: target.runId,
        summary: args.summary,
        manifestRevision: manifest.revision,
        pages: pageMap,
        consumed: cumulativeConsumed,
        ...(manifest.head ? { reviewedHead: manifest.head } : {}),
      },
      async () => {
        const mismatches: Array<{ id: string; raw?: string }> = [];
        for (const id of depIds) {
          const expectedHash = trackedEntries[id];
          if (expectedHash === undefined) continue;
          const live = await readLiveNote(target.userData, target.projectKey, id);
          if (!live || live.hash !== expectedHash) {
            mismatches.push({ id, ...(live ? { raw: live.raw } : {}) });
            continue;
          }
          if (args.consumed.includes(id)) {
            cumulativeConsumed[id] = live.hash;
          }
        }
        if (mismatches.length > 0) {
          throw new NoteConflictError(mismatches);
        }
        // Also record hashes for any newly consumed note not previously tracked in manifest.
        for (const id of args.consumed) {
          if (cumulativeConsumed[id]) continue;
          const live = await readLiveNote(target.userData, target.projectKey, id);
          if (!live) {
            mismatches.push({ id });
          } else {
            cumulativeConsumed[id] = live.hash;
          }
        }
        if (mismatches.length > 0) {
          throw new NoteConflictError(mismatches);
        }
      }
    );

    if (outcome.state === 'published') {
      const stateDir = dreamStateDir(target.userData, target.projectKey);
      await updateDreamState(stateDir, (state) => {
        if (state.last_run_id === target.runId) {
          state.last_result = { kind: 'published', version: outcome.version };
        }
      }).catch(() => {});
      deps.onPublished?.(target.projectKey, outcome.version);
    }

    return outcome;
  } catch (error) {
    if (error instanceof NoteConflictError) {
      // Refresh inputs -> authoritative manifest -> scratch replica.
      for (const item of error.mismatches) {
        const noteFile = path.join(notesInputDir, `${item.id}.md`);
        if (item.raw !== undefined) {
          await writeFile(noteFile, item.raw, 'utf8');
        } else {
          await rm(noteFile, { force: true });
        }
      }
      const nextManifest = {
        ...manifest,
        consume: { ...manifest.consume },
        deps: { ...manifest.deps },
        revision: manifest.revision + 1,
      };
      for (const item of error.mismatches) {
        if (item.raw !== undefined) {
          const hash = sha256(item.raw);
          if (item.id in nextManifest.consume) nextManifest.consume[item.id] = hash;
          else nextManifest.deps[item.id] = hash;
        } else {
          delete nextManifest.consume[item.id];
          delete nextManifest.deps[item.id];
        }
      }
      await saveRunManifest(formalDir, nextManifest);
      await saveRunManifest(target.runDir, nextManifest).catch(() => {});
      throw new MemoryError(
        'Conflict',
        JSON.stringify({
          conflict: 'notes_changed',
          message: `notes changed since this run opened; nothing was published. inputs/notes/ and the manifest were refreshed — re-review and republish with manifest_revision ${nextManifest.revision}`,
          notes: error.mismatches.map((item) => item.id),
          manifest_revision: nextManifest.revision,
        })
      );
    }
    throw error;
  }
}
