import { useState, type FormEvent } from "react";
import { useAuthState } from "../useAuth";
import { SignInForm } from "./SignInForm";

/** The account: sign in, or sign out and delete it. */
export function AccountView({ onDone }: { onDone: () => void }) {
  const auth = useAuthState();
  const { user } = auth;
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setDeleting(false);
      setPassword("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="account">
      {user?.demo && (
        <p className="notice">
          You're using the shared demo account: anyone using this server sees the same trips and
          preferences. Sign in to have your own.
        </p>
      )}
      {user?.guest && (
        <>
          <p className="notice">
            You're a guest. Your trips and preferences are deleted within about a day. Create an
            account to keep them; signing in to one you already have leaves them behind.
          </p>
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={() => void run(auth.signOut)}
          >
            Leave and delete everything
          </button>
        </>
      )}
      {!user || user.demo || user.guest ? (
        <SignInForm title="Sign in" onDone={onDone} />
      ) : (
        <>
          <h2 className="sign-in__title">Your account</h2>
          <p className="account__email">{user.email}</p>
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={() => void run(auth.signOut)}
          >
            Sign out
          </button>
          {deleting ? (
            <form
              className="sign-in"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                void run(() => auth.deleteAccount(password));
              }}
            >
              <p className="account__warning">
                This deletes your account, every saved trip and your preferences. It can't be
                undone.
              </p>
              <label className="sign-in__label" htmlFor="account-delete-password">
                Your password
              </label>
              <input
                id="account-delete-password"
                className="sign-in__input"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <div className="sign-in__actions">
                <button type="submit" className="text-button account__delete" disabled={busy}>
                  {busy ? "Deleting…" : "Delete my account"}
                </button>
                <button type="button" className="text-button" onClick={() => setDeleting(false)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              className="text-button account__delete"
              onClick={() => setDeleting(true)}
            >
              Delete account
            </button>
          )}
        </>
      )}
      {error && (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
