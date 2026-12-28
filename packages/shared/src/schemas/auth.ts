import { z } from "zod";

/** Sign-in with an email and a password (DECISIONS 16). */
export const AUTH_LIMITS = {
  bodyMaxBytes: 2048,
  emailMaxChars: 254,
  passwordMinChars: 10,
  passwordMaxChars: 200,
} as const;

const Email = z
  .string()
  .trim()
  .toLowerCase()
  .max(AUTH_LIMITS.emailMaxChars)
  .pipe(z.email("Enter an email address."));

export const SignUpRequest = z
  .object({
    email: Email,
    password: z
      .string()
      .min(
        AUTH_LIMITS.passwordMinChars,
        `Use a password of at least ${AUTH_LIMITS.passwordMinChars} characters.`,
      )
      .max(AUTH_LIMITS.passwordMaxChars),
  })
  .strict();
export type SignUpRequest = z.infer<typeof SignUpRequest>;

/** No length rule here: a wrong password is wrong, however short. */
export const SignInRequest = z
  .object({ email: Email, password: z.string().min(1).max(AUTH_LIMITS.passwordMaxChars) })
  .strict();
export type SignInRequest = z.infer<typeof SignInRequest>;

/** Deleting an account asks for the password again. */
export const DeleteAccountRequest = z
  .object({ password: z.string().min(1).max(AUTH_LIMITS.passwordMaxChars) })
  .strict();
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequest>;

export interface Account {
  email: string;
  /** The shared demo account (DEMO_USER=on): nobody signed in, everyone shares it. */
  demo: boolean;
  /** A temporary account with no email of its own ("Continue as guest"). */
  guest?: boolean;
}

export interface AccountResponse {
  /** Null when nobody is signed in, not even as a guest. */
  user: Account | null;
}
