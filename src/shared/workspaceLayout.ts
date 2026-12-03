export type WorkspaceLayout = 'classic' | 'panes';

export function parseWorkspaceLayout(value: unknown): WorkspaceLayout | null {
  return value === 'classic' || value === 'panes' ? value : null;
}
