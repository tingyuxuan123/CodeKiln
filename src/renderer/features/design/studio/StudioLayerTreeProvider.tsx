import { createContext, type ReactNode, useContext, useMemo, useRef, useState } from 'react';
import type { DropPosition } from '../vetta/src/vetd/layer-structure';

export type InactiveLayerAction =
  | 'rename'
  | 'visibility'
  | 'lock'
  | { x: number; y: number }
  | { moveTo: string; where: DropPosition };
export type TreeHandoff = {
  frameId: string;
  revision: number;
  sourceVersion: string;
  target: string;
  action: InactiveLayerAction;
};

function useTreeState() {
  const [query, setQuery] = useState('');
  const [simple, setSimple] = useState(true);
  const [collapse, setCollapse] = useState(0);
  const [liveMatch, setLiveMatch] = useState<string | null>(null);
  const fit = useRef<(() => void) | undefined>(undefined);
  const request = useRef<TreeHandoff | null>(null);
  return useMemo(
    () => ({
      query,
      setQuery,
      simple,
      setSimple,
      collapse,
      setCollapse,
      fit,
      request,
      liveMatch,
      setLiveMatch,
    }),
    [query, simple, collapse, liveMatch]
  );
}

// The live list is a React portal. Share view settings, not another copy of editor state.
const Tree = createContext<ReturnType<typeof useTreeState> | null>(null);
export function StudioLayerTreeProvider({ children }: { children: ReactNode }) {
  return <Tree.Provider value={useTreeState()}>{children}</Tree.Provider>;
}

export const useStudioLayerTree = () => useContext(Tree);
export function useRailSettings() {
  const local = useTreeState();
  return useStudioLayerTree() ?? local;
}
