import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useAuthState } from "../useAuth";
import { AccountView } from "./AccountView";

/** The account button, and the account in a card below it. */
export function AccountMenu() {
  const { user } = useAuthState();
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Closing removes whatever had focus, so it goes back to the button.
  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close]);

  if (user === undefined) return null; // not known yet
  return (
    <div ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="top-bar__item"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {!user ? "Sign in" : user.demo ? "Demo account" : user.guest ? "Guest" : "Account"}
        <svg className="account-menu__chevron" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div id={id} className="account-menu" role="region" aria-label="Account">
          <AccountView onDone={close} />
        </div>
      )}
    </div>
  );
}
