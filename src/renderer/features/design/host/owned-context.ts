import { assertDesignArchivePath } from '@shared/design/archive';
import type { DesignRootInfo, DesignRootRef } from '@shared/types/design';
import { createContext } from 'react';
import type { PluginContext } from './types';

interface OwnerPin {
  root: DesignRootInfo;
  validate(): Promise<void>;
}
const owners = new WeakMap<PluginContext, OwnerPin>();

/** Authority comes from a resolved owner and its live guard, never from the absolute path. */
export function bindDesignContextOwner(ctx: PluginContext, pin: OwnerPin): void {
  owners.set(ctx, pin);
}

export async function ownedDesignContextPath(
  ctx: PluginContext,
  path: string
): Promise<{ root: DesignRootRef; rel: string } | null> {
  const pin = owners.get(ctx);
  if (!pin) return null;
  await pin.validate();
  const base = pin.root.path.replace(/\/$/, '');
  if (path === base) return { root: pin.root.ref, rel: '' };
  if (!path.startsWith(`${base}/`)) throw new Error('Design is outside its pinned owner root');
  const rel = path.slice(base.length + 1);
  assertDesignArchivePath(rel);
  return { root: pin.root.ref, rel };
}

/** Explicit project scope for sessionless canvases; never infer an owner from the active chat. */
export const DesignProjectOwner = createContext<string | null>(null);

/** A file-picker result may only write to its original canvas's live root. */
export async function writeOwnedDesignAsset(
  target: ({ sessionId: string } | { projectId: string }) & { cwd: string; designDir: string },
  asset: string,
  content: string,
  isCurrent: () => boolean
): Promise<boolean | 'conflict'> {
  if (!isCurrent()) return false;
  if (!/\.vetd$/i.test(target.designDir) || !asset.startsWith('assets/')) {
    throw new Error('Frame image must go under the design assets directory');
  }
  const rel = `${target.designDir}/${asset}`;
  assertDesignArchivePath(rel);
  const root: DesignRootRef =
    'sessionId' in target
      ? { kind: 'session', sessionId: target.sessionId }
      : { kind: 'project', projectId: target.projectId };
  const design = window.electronAPI.design;
  const stillOwned = async () => {
    const resolved = await design.resolveRoot(root);
    if (!resolved.ok) throw new Error(resolved.error);
    return (
      isCurrent() &&
      resolved.root.path === target.cwd &&
      (root.kind === 'session'
        ? resolved.root.ref.kind === 'session' && resolved.root.ref.sessionId === root.sessionId
        : resolved.root.ref.kind === 'project' && resolved.root.ref.projectId === root.projectId)
    );
  };
  if (!(await stillOwned())) return false;
  const info = await design.fs({ op: 'stat', root, rel });
  if (!info.ok) throw new Error(info.error);
  if (!('stat' in info)) throw new Error('Missing design asset stat');
  if (!isCurrent()) return false;
  if (info.stat) {
    if (Math.ceil(info.stat.size / 3) * 4 !== content.length) return 'conflict';
    const file = await design.fs({ op: 'readBinaryFile', root, rel });
    if (!file.ok) throw new Error(file.error);
    if (!('data' in file)) throw new Error('Missing design asset bytes');
    if (!(await stillOwned())) return false;
    return file.data === content ? true : 'conflict';
  }
  if (!(await stillOwned())) return false;
  const written = await design.fs({
    op: 'writeFile',
    root,
    rel,
    content,
    encoding: 'base64',
    createOnly: true,
  });
  if (!written.ok) throw new Error(written.error);
  return true;
}
