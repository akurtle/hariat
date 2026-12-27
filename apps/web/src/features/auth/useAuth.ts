import type { Account } from "@hariat/shared";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { onUnauthorized } from "@/lib/http";
import * as api from "./api";

export interface AuthState {
  /** Null for a guest; undefined until the API has said. */
  user: Account | null | undefined;
  /** Each rejects with a readable HttpError. */
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
}

/**
 * Who is signed in. `onSwitch` runs when what's on screen no longer belongs to the person
 * using the app: they signed out, or someone else signed in. A guest who signs in keeps it.
 */
export function useAuth(onSwitch: () => void): AuthState {
  const [user, setUser] = useState<Account | null | undefined>(undefined);
  /** The last account seen, kept when a sign-in expires. */
  const last = useRef<string | null>(null);

  const arrived = useCallback(
    (next: Account | null) => {
      if (next && last.current !== null && last.current !== next.email) onSwitch();
      if (next) last.current = next.email;
      setUser(next);
    },
    [onSwitch],
  );
  /** Signed out for good. The API may still know them as the demo account. */
  const left = useCallback(async () => {
    onSwitch();
    last.current = null;
    setUser(null);
    await api.getAccount().then(
      (r) => arrived(r.user),
      () => undefined,
    );
  }, [arrived, onSwitch]);

  useEffect(() => {
    let stale = false;
    api.getAccount().then(
      (r) => !stale && arrived(r.user),
      // Without accounts the app still plans: treat them as a guest.
      () => !stale && setUser(null),
    );
    return () => {
      stale = true;
    };
  }, [arrived]);

  // The sign-in ended (expired, or signed out elsewhere): any request can find out.
  useEffect(() => onUnauthorized(() => setUser(null)), []);

  return useMemo(
    () => ({
      user,
      signIn: async (email, password) => arrived((await api.signIn({ email, password })).user),
      signUp: async (email, password) => arrived((await api.signUp({ email, password })).user),
      signOut: async () => {
        await api.signOut();
        await left();
      },
      deleteAccount: async (password) => {
        await api.deleteAccount(password);
        await left();
      },
    }),
    [user, arrived, left],
  );
}

export const AuthContext = createContext<AuthState | null>(null);

export function useAuthState(): AuthState {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error("AuthContext is missing");
  return auth;
}
