import { createHash, randomBytes } from "node:crypto";
import { DEMO_USER_EMAIL } from "../db/demoUser";
import { hashPassword, verifyPassword } from "./password";
import type { AuthStore } from "./store";

/** Who a request acts for. Taken from the session cookie, never from the body or the model. */
export interface User {
  id: string;
  email: string;
  /** The shared demo account (DEMO_USER=on). */
  demo?: boolean;
}

export interface SignedIn {
  user: User;
  /** The cookie's value. Only its hash is stored. */
  token: string;
}

export interface Auth {
  /** Undefined when the email already has an account. */
  signUp(email: string, password: string): Promise<SignedIn | undefined>;
  /** Undefined for a wrong password or an unknown email: the caller can't tell which. */
  signIn(email: string, password: string): Promise<SignedIn | undefined>;
  signOut(token: string): Promise<void>;
  /** The user a cookie belongs to, or undefined if it's unknown or expired. */
  userOf(token: string): Promise<User | undefined>;
  /** Deletes the account and everything it owns. False for a wrong password. */
  deleteAccount(userId: string, password: string): Promise<boolean>;
}

export interface AuthOptions {
  /** How long a sign-in lasts. */
  sessionMs: number;
  now?: () => Date;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function createAuth(
  store: AuthStore,
  { sessionMs, now = () => new Date() }: AuthOptions,
): Auth {
  // Checked when the email is unknown, so that answer takes as long as a wrong password.
  let decoy: Promise<string> | undefined;

  async function open(user: User): Promise<SignedIn> {
    const token = randomBytes(32).toString("base64url");
    await store.createSession(user.id, hashToken(token), new Date(now().getTime() + sessionMs));
    return { user, token };
  }

  return {
    async signUp(email, password) {
      if (email === DEMO_USER_EMAIL) return undefined;
      const id = await store.createUser(email, await hashPassword(password));
      return id === undefined ? undefined : open({ id, email });
    },

    async signIn(email, password) {
      const user = await store.findUser(email);
      decoy ??= hashPassword(randomBytes(16).toString("hex"));
      const ok = await verifyPassword(password, user?.passwordHash ?? (await decoy));
      return user && ok ? open({ id: user.id, email }) : undefined;
    },

    signOut: (token) => store.deleteSession(hashToken(token)),

    async userOf(token) {
      return TOKEN.test(token) ? store.findSession(hashToken(token), now()) : undefined;
    },

    async deleteAccount(userId, password) {
      const hash = await store.passwordHash(userId);
      if (!hash || !(await verifyPassword(password, hash))) return false;
      await store.deleteUser(userId);
      return true;
    },
  };
}
