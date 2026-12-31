import { validateDesignAbsolutePath } from '@shared/design/paths';
import type { DesignRootInfo, DesignRootRef } from '@shared/types/design';

const prefix = (path: string) => (path.endsWith('/') ? path : `${path}/`);

/** Renderer-side early guard; Main still validates realpaths and write boundaries. */
export class DesignPaths {
  private roots = new Map<string, DesignRootInfo>();
  private editor?: { projectId: string; cwd: string };

  pinEditor(editor: { projectId: string; cwd: string }): () => void {
    this.editor = editor;
    return () => {
      if (this.editor === editor) this.editor = undefined;
    };
  }

  /** Gallery entries use Main's canonical path, which can differ from the local project alias. */
  projectAt(cwd: string): string | undefined {
    for (const { ref, path } of [...this.roots.values()].reverse()) {
      if (path === cwd && ref.kind === 'project') return ref.projectId;
    }
  }

  remember(info: DesignRootInfo): void {
    const path = validateDesignAbsolutePath(info.path);
    const key = JSON.stringify(info.ref);
    // Successive sessions may share a workspace path. An older
    // session may already have ended, even though the shared directory remains.
    this.roots.delete(key);
    this.roots.set(key, { ...info, path });
  }

  map(path: string): { root: DesignRootRef; rel: string } {
    const normalized = validateDesignAbsolutePath(path);
    const root = [...this.roots.values()]
      .reverse()
      .sort((a, b) => b.path.length - a.path.length)
      .find(
        (candidate) =>
          normalized === candidate.path || normalized.startsWith(prefix(candidate.path))
      );
    if (!root) throw new Error(`Design path is outside all authoritative roots: ${path}`);
    // Break same-directory ties only: background tools must still use their own nested roots.
    const ref =
      this.editor?.cwd === root.path
        ? { kind: 'project' as const, projectId: this.editor.projectId }
        : root.ref;
    if (this.roots.get(JSON.stringify(ref))?.path !== root.path)
      throw new Error('Design project moved');
    return {
      root: ref,
      rel: normalized === root.path ? '' : normalized.slice(prefix(root.path).length),
    };
  }
}

export const designPaths = new DesignPaths();

export async function resolveDesignRoot(ref: DesignRootRef): Promise<DesignRootInfo> {
  const result = await window.electronAPI.design.resolveRoot(ref);
  if (!result.ok) throw new Error(result.error);
  designPaths.remember(result.root);
  return result.root;
}
