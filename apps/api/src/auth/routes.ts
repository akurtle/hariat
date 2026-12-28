import {
  AUTH_LIMITS,
  DeleteAccountRequest,
  SignInRequest,
  SignUpRequest,
  type AccountResponse,
} from "@hariat/shared";
import express, { type Request, type RequestHandler, type Response, type Router } from "express";
import type { z } from "zod";
import type { Auth, User } from "./service";

const COOKIE = "hariat_session";

/** The session cookie's value, if the request has one. */
export function sessionToken(req: Request): string | undefined {
  for (const part of (req.get("Cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=", 2);
    if (name === COOKIE) return value;
  }
  return undefined;
}

export interface AuthRoutesOptions {
  /** Absent when there's no database: the routes answer 503. */
  auth?: Auth;
  /** Who the request acts for (the signed-in user, or the demo one). */
  userOf: (req: Request) => Promise<User | undefined>;
  /** Caps password guesses and new accounts per client. */
  passwordLimiter: RequestHandler;
  /** Caps the cheap calls (who am I, sign out). */
  readLimiter: RequestHandler;
  cookie: { secure: boolean; maxAgeMs: number };
}

export function authRoutes(opts: AuthRoutesOptions): Router {
  const { userOf, passwordLimiter, readLimiter, cookie } = opts;
  const router = express.Router();
  const parseBody = express.json({ limit: AUTH_LIMITS.bodyMaxBytes });
  // Lax: not sent with another site's writes. The origin check backs it up (http/security.ts).
  const attributes = {
    httpOnly: true,
    sameSite: "lax",
    path: "/api",
    secure: cookie.secure,
  } as const;

  const setCookie = (res: Response, token: string) =>
    res.cookie(COOKIE, token, { ...attributes, maxAge: cookie.maxAgeMs });
  const account = (user: User | undefined): AccountResponse => ({
    user: user
      ? { email: user.email, demo: user.demo === true, ...(user.guest && { guest: true }) }
      : null,
  });

  /** Runs a handler with the auth service; the database being down is a readable 503. */
  const withAuth =
    (run: (auth: Auth, req: Request, res: Response) => Promise<void>): RequestHandler =>
    async (req, res) => {
      try {
        if (!opts.auth) throw new Error("not configured");
        await run(opts.auth, req, res);
      } catch (err) {
        console.warn(`accounts failed (${(err as Error).name})`);
        res.status(503).json({ error: "Accounts aren't available right now. Try again soon." });
      }
    };
  /** The parsed body, or undefined after a 400 with the first problem. */
  function body<T>(schema: z.ZodType<T>, req: Request, res: Response): T | undefined {
    const input = schema.safeParse(req.body);
    if (input.success) return input.data;
    const own = input.error.issues.find((i) => /^(Use|Enter) /.test(i.message));
    res.status(400).json({ error: own?.message ?? "Enter an email address and a password." });
    return undefined;
  }

  router.get(
    "/me",
    readLimiter,
    withAuth(async (_auth, req, res) => {
      res.json(account(await userOf(req)));
    }),
  );

  router.post(
    "/signup",
    passwordLimiter,
    parseBody,
    withAuth(async (auth, req, res) => {
      const input = body(SignUpRequest, req, res);
      if (!input) return;
      const done = await auth.signUp(input.email, input.password, sessionToken(req));
      if (!done) {
        res.status(409).json({ error: "That email already has an account. Sign in instead." });
        return;
      }
      setCookie(res, done.token).status(201).json(account(done.user));
    }),
  );

  router.post(
    "/guest",
    passwordLimiter,
    withAuth(async (auth, req, res) => {
      // Already someone (a page left open, or the demo account): carry on as them.
      const user = await userOf(req);
      if (user) {
        res.json(account(user));
        return;
      }
      const done = await auth.guest();
      // No max age: closing the browser ends it.
      res.cookie(COOKIE, done.token, attributes).status(201).json(account(done.user));
    }),
  );

  router.post(
    "/signin",
    passwordLimiter,
    parseBody,
    withAuth(async (auth, req, res) => {
      const input = body(SignInRequest, req, res);
      if (!input) return;
      const done = await auth.signIn(input.email, input.password);
      if (!done) {
        res.status(401).json({ error: "That email and password don't match an account." });
        return;
      }
      // A new token each time; the one this browser had stops working.
      const old = sessionToken(req);
      if (old) await auth.signOut(old);
      setCookie(res, done.token).json(account(done.user));
    }),
  );

  router.post(
    "/signout",
    readLimiter,
    withAuth(async (auth, req, res) => {
      const token = sessionToken(req);
      if (token) await auth.signOut(token);
      res.clearCookie(COOKIE, attributes).status(204).end();
    }),
  );

  router.delete(
    "/account",
    passwordLimiter,
    parseBody,
    withAuth(async (auth, req, res) => {
      const user = await userOf(req);
      if (!user || user.demo) {
        res.status(401).json({ error: "Sign in first." });
        return;
      }
      const input = DeleteAccountRequest.safeParse(req.body);
      if (!input.success || !(await auth.deleteAccount(user.id, input.data.password))) {
        res.status(403).json({ error: "That password isn't right. Nothing was deleted." });
        return;
      }
      res.clearCookie(COOKIE, attributes).status(204).end();
    }),
  );

  return router;
}
