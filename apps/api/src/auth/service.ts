import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DEMO_USER_EMAIL } from "../db/demoUser";
import { hashPassword, verifyPassword } from "./password";
import type { AuthStore } from "./store";

/** Who a request acts for. Taken from the session cookie, never from the body or the model. */
export interface User {
  id: string;
  email: string;
  /** The shared demo account (DEMO_USER=on). */
  demo?: boolean;
  /** A temporary account: "Continue as guest", with no email or password. */
  guest?: boolean;
}

/** Marks a guest's row in `users`. Nobody can sign up with an address here. */
export const GUEST_EMAIL_DOMAIN = "@guest.hariat.local";
/** How long a guest and everything they saved lasts. The purge job deletes them. */
export const GUEST_MS = 24 * 60 * 60_000;
const isGuest = (email: string) => email.endsWith(GUEST_EMAIL_DOMAIN);

export interface SignedIn {
  user: User;
  /** The cookie's value. Only its hash is stored. */
  token: string;
}

export interface Auth {
  /**
   * Undefined when the email already has an account. With a guest's token, that guest
   * becomes the account and keeps what they saved.
   */
  signUp(email: string, password: string, token?: string): Promise<SignedIn | undefined>;
  /** A new temporary account, for this browser only. */
  guest(): Promise<SignedIn>;
  /** Undefined for a wrong password or an unknown email: the caller can't tell which. */
  signIn(email: string, password: string): Promise<SignedIn | undefined>;
  /** Ends the sign-in. A guest is deleted: nothing else could reach their data. */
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

  async function open(user: User, lastsMs = sessionMs): Promise<SignedIn> {
    const token = randomBytes(32).toString("base64url");
    await store.createSession(user.id, hashToken(token), new Date(now().getTime() + lastsMs));
    return { user, token };
  }

  async function userOf(token: string): Promise<User | undefined> {
    const user = TOKEN.test(token) ? await store.findSession(hashToken(token), now()) : undefined;
    return user && isGuest(user.email) ? { ...user, guest: true } : user;
  }

  return {
    async signUp(email, password, token) {
      if (email === DEMO_USER_EMAIL || isGuest(email)) return undefined;
      const before = token ? await userOf(token) : undefined;
      if (token && before?.guest) {
        const hash = await hashPassword(password);
        if (!(await store.claimGuest(before.id, email, hash))) return undefined;
        await store.deleteSession(hashToken(token));
        return open({ id: before.id, email });
      }
      const id = await store.createUser(email, await hashPassword(password));
      return id === undefined ? undefined : open({ id, email });
    },

    async guest() {
      const email = `${randomUUID()}${GUEST_EMAIL_DOMAIN}`;
      // Like the demo account's: no password matches this hash.
      const id = await store.createUser(email, "!");
      if (id === undefined) throw new Error("guest not created");
      return open({ id, email, guest: true }, Math.min(sessionMs, GUEST_MS));
    },

    async signIn(email, password) {
      const user = await store.findUser(email);
      decoy ??= hashPassword(randomBytes(16).toString("hex"));
      const ok = await verifyPassword(password, user?.passwordHash ?? (await decoy));
      return user && ok ? open({ id: user.id, email }) : undefined;
    },

    async signOut(token) {
      const user = await userOf(token);
      if (user?.guest) await store.deleteUser(user.id);
      else await store.deleteSession(hashToken(token));
    },

    userOf,

    async deleteAccount(userId, password) {
      const hash = await store.passwordHash(userId);
      if (!hash || !(await verifyPassword(password, hash))) return false;
      await store.deleteUser(userId);
      return true;
    },
  };
}
