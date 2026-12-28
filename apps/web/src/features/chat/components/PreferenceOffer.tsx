import { preferenceLabel, type PreferenceSetting } from "@hariat/shared";
import { useState } from "react";
import { SignInForm } from "@/features/auth/components/SignInForm";
import { useAuthState } from "@/features/auth/useAuth";
import type { OfferState } from "../useChat";

interface Props {
  setting: PreferenceSetting;
  state: OfferState;
  onSave: () => void;
  onDismiss: () => void;
}

/** A rule the traveller stated for every trip, offered as a saved preference. */
export function PreferenceOffer({ setting, state, onSave, onDismiss }: Props) {
  const guest = useAuthState().user === null;
  const [askSignIn, setAskSignIn] = useState(false);
  const label = preferenceLabel(setting);

  if (state.outcome === "dismissed") return null;
  if (state.outcome === "saved") {
    return (
      <p className="pref-offer__saved" role="status">
        Saved: {label}. Change it any time in Preferences.
      </p>
    );
  }
  return (
    <section className="pref-offer" aria-label={`Save “${label}”?`}>
      <p className="pref-offer__text">
        Use <strong>{label}</strong> for all your trips?
      </p>
      {guest && askSignIn && <SignInForm title="Sign in to save this preference" onDone={onSave} />}
      <div className="pref-offer__actions">
        {!(guest && askSignIn) && (
          <button
            type="button"
            className="chip"
            disabled={state.busy}
            onClick={guest ? () => setAskSignIn(true) : onSave}
          >
            {state.busy ? "Saving…" : "Save preference"}
          </button>
        )}
        <button type="button" className="text-button" disabled={state.busy} onClick={onDismiss}>
          Not now
        </button>
      </div>
      {state.error && <p className="notice notice--error">{state.error}</p>}
    </section>
  );
}
