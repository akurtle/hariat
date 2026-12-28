import type { AccountResponse, SignInRequest, SignUpRequest } from "@hariat/shared";
import { config } from "@/config/env";
import { requestJson } from "@/lib/http";

const opts = { timeoutMs: config.confirmTimeoutMs, service: "accounts" };

export const getAccount = () =>
  requestJson<AccountResponse>("GET", "/api/auth/me", undefined, opts);
export const signUp = (body: SignUpRequest) =>
  requestJson<AccountResponse>("POST", "/api/auth/signup", body, opts);
export const signIn = (body: SignInRequest) =>
  requestJson<AccountResponse>("POST", "/api/auth/signin", body, opts);
export const continueAsGuest = () =>
  requestJson<AccountResponse>("POST", "/api/auth/guest", undefined, opts);
export const signOut = () => requestJson<void>("POST", "/api/auth/signout", undefined, opts);
export const deleteAccount = (password: string) =>
  requestJson<void>("DELETE", "/api/auth/account", { password }, opts);
