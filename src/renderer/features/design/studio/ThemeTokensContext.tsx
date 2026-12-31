import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { readThemeTokens } from '../vetta/src/vetd/theme-tokens';

const empty = readThemeTokens('');
const Theme = createContext<{
  session: DesignSession;
  tokens: typeof empty;
  css: string;
  loaded: boolean;
  refresh(): void;
} | null>(null);

export const useThemeSnapshot = () => useContext(Theme);
export const useThemeTokens = () => useThemeSnapshot()?.tokens ?? empty;
export const useIsStudio = () => useThemeSnapshot() !== null;

export function ThemeTokensProvider({
  session,
  children,
}: {
  session: DesignSession;
  children: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<{ owner: DesignSession; css: string }>();
  const generation = useRef(0);
  const refresh = useCallback(() => {
    const token = ++generation.current;
    void session.readThemeCss().then((value) => {
      if (generation.current === token) setSnapshot({ owner: session, css: value });
    });
  }, [session]);
  const loaded = snapshot?.owner === session;
  const css = loaded ? snapshot.css : '';
  const theme = useMemo(
    () => ({ session, css, loaded, refresh, tokens: readThemeTokens(css) }),
    [css, session, loaded, refresh]
  );
  useEffect(() => {
    refresh();
    const sub = session.on((change) => {
      if (change === 'theme' || change === 'externalReload') refresh();
    });
    return () => {
      generation.current++;
      sub.dispose();
    };
  }, [refresh, session]);
  return <Theme.Provider value={theme}>{children}</Theme.Provider>;
}
