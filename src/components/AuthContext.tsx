import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { changeMemberPassword, createAgtSession, createLocalSession, deleteLocalSession, getLocalSession } from '../lib/memberApi';
import type { SessionUser } from '../lib/api';

/**
 * The member session: an HttpOnly cookie the server sets at sign-in, never
 * visible to JavaScript (FE-3). It is independent of the Admin session at
 * /admin: signing in or out of one never affects the other.
 */
interface AuthContextValue {
  user: SessionUser | null;
  loading: boolean;
  /** Signs in with a local account; `rememberMe` asks for a remembered session (spec MEM-11). */
  signIn(username: string, password: string, rememberMe?: boolean): Promise<void>;
  /** Signs in with an AGT account through AGT IAM. */
  signInWithAgt(travellerName: string, password: string, rememberMe?: boolean): Promise<void>;
  /** Signs out; with `allDevices`, on every device (#79). */
  signOut(options?: { allDevices?: boolean }): Promise<void>;
  /** A local member changes their own password; the renewed session replaces this one (spec MEM-6). */
  changePassword(input: { currentPassword: string; password: string; passwordConfirmation?: string }): Promise<void>;
  refresh(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setUser(await getLocalSession());
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signIn = useCallback(async (username: string, password: string, rememberMe = false) => {
    setUser(await createLocalSession(username, password, rememberMe));
  }, []);

  const signInWithAgt = useCallback(async (travellerName: string, password: string, rememberMe = false) => {
    setUser(await createAgtSession(travellerName, password, rememberMe));
  }, []);

  const signOut = useCallback(async (options: { allDevices?: boolean } = {}) => {
    if (options.allDevices) {
      // The other devices are signed out only once the server says so: a failure keeps this one signed in and says why.
      await deleteLocalSession(true);
      setUser(null);
      return;
    }
    try {
      await deleteLocalSession();
    } finally {
      setUser(null);
    }
  }, []);

  const changePassword = useCallback(async (input: { currentPassword: string; password: string; passwordConfirmation?: string }) => {
    setUser(await changeMemberPassword(input));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, signIn, signInWithAgt, signOut, changePassword, refresh }),
    [changePassword, loading, refresh, signIn, signInWithAgt, signOut, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
