import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

/**
 * Light and dark themes (UFN-12). Light by default; "system" follows the device setting;
 * the choice is stored per user on this device and applied before first paint by /theme-boot.js.
 */
export type ThemePreference = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

const KEY = 'erm.theme';
const userKey = (userId: string) => `erm.theme.${userId}`;

const read = (k: string): ThemePreference | null => {
  try {
    const v = localStorage.getItem(k);
    return v === 'light' || v === 'dark' || v === 'system' ? v : null;
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
};

const systemDark = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
export const resolveTheme = (pref: ThemePreference, dark = systemDark()): Theme => (pref === 'system' ? (dark ? 'dark' : 'light') : pref);

interface ThemeCtx {
  preference: ThemePreference;
  theme: Theme;
  setPreference(p: ThemePreference): void;
  /** Called once the user is known, to restore that user's own choice on a shared device. */
  bindUser(userId: string | null): void;
}

const Ctx = createContext<ThemeCtx | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPref] = useState<ThemePreference>(() => read(KEY) ?? 'system');
  const [user, setUser] = useState<string | null>(null);
  const [dark, setDark] = useState(systemDark);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const on = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  const theme = resolveTheme(preference, dark);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const setPreference = useCallback(
    (p: ThemePreference) => {
      setPref(p);
      write(KEY, p);
      if (user) write(userKey(user), p);
    },
    [user],
  );

  const bindUser = useCallback((id: string | null) => {
    setUser(id);
    if (!id) return;
    const saved = read(userKey(id));
    if (saved) {
      setPref(saved);
      write(KEY, saved);
    }
  }, []);

  return <Ctx.Provider value={{ preference, theme, setPreference, bindUser }}>{children}</Ctx.Provider>;
}

export function useTheme() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useTheme outside ThemeProvider');
  return c;
}
