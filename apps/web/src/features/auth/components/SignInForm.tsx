import { AUTH_LIMITS } from "@hariat/shared";
import { useId, useState, type FormEvent } from "react";
import { useAuthState } from "../useAuth";
import "../auth.css";

interface Props {
  /** What signing in is for: "Sign in to save this trip". */
  title: string;
  /** Runs once signed in. */
  onDone?: () => void;
}

/** Sign in, or create an account: the same two fields, one button apart. */
export function SignInForm({ title, onDone }: Props) {
  const auth = useAuthState();
  const id = useId();
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await (creating ? auth.signUp : auth.signIn)(email, password);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      return;
    }
    setBusy(false);
    setPassword("");
    onDone?.();
  }

  return (
    <form className="sign-in" onSubmit={(e) => void submit(e)} aria-label={title}>
      <h2 className="sign-in__title">{creating ? "Create an account" : title}</h2>
      <label className="sign-in__label" htmlFor={`${id}-email`}>
        Email
      </label>
      <input
        id={`${id}-email`}
        className="sign-in__input"
        type="email"
        autoComplete="email"
        required
        maxLength={AUTH_LIMITS.emailMaxChars}
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <label className="sign-in__label" htmlFor={`${id}-password`}>
        Password
      </label>
      <input
        id={`${id}-password`}
        className="sign-in__input"
        type="password"
        autoComplete={creating ? "new-password" : "current-password"}
        required
        minLength={creating ? AUTH_LIMITS.passwordMinChars : undefined}
        maxLength={AUTH_LIMITS.passwordMaxChars}
        aria-describedby={creating ? `${id}-hint` : undefined}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      {creating && (
        <p id={`${id}-hint`} className="sign-in__hint">
          At least {AUTH_LIMITS.passwordMinChars} characters. There's no password reset yet, so keep
          it somewhere safe.
        </p>
      )}
      {error && (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      )}
      <div className="sign-in__actions">
        <button type="submit" className="primary-button" disabled={busy}>
          {busy ? "One moment…" : creating ? "Create account" : "Sign in"}
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setCreating(!creating);
            setError(null);
          }}
        >
          {creating ? "I have an account" : "Create an account"}
        </button>
      </div>
    </form>
  );
}
