import { TRAVEL_MODE_LABELS, type TripProposal } from "@hariat/shared";
import { useState } from "react";
import { SignInForm } from "@/features/auth/components/SignInForm";
import { useAuthState } from "@/features/auth/useAuth";
import { stopColor, pinLetter } from "@/features/places/pins";
import { chosenOf, clampChoice, proposalOptions } from "@/features/routes/options";
import { RouteChoices } from "@/features/routes/RouteChoices";
import { EtaRange } from "@/features/eta/EtaRange";
import { clockTime, formatDistance, formatDuration } from "@/lib/format";
import { changeLines } from "../change";
import type { ProposalState } from "../useChat";
import { CheckList, OPENING_LABEL, SolutionDetails } from "./SolutionDetails";

interface Props {
  proposal: TripProposal;
  state: ProposalState;
  /** The route chosen: 0 is the recommended one, then the alternatives. */
  selectedRoute: number;
  onSelectRoute: (index: number) => void;
  onConfirm: () => void;
  onReject: () => void;
  /** Opens the Trips tab, where saved trips can be started. */
  onOpenTrips: () => void;
}

/**
 * A proposed trip, waiting for the user. Every number is from a tool (route from
 * Google Routes, stop times from a fixed estimate table), never from the model.
 * Nothing is saved until Confirm.
 */
export function ProposalCard(props: Props) {
  const { proposal, state, onConfirm, onReject, onOpenTrips } = props;
  // Only saving needs an account, so a guest is asked when they press Confirm, not before.
  const guest = useAuthState().user === null;
  const [askSignIn, setAskSignIn] = useState(false);
  const options = proposalOptions(proposal);
  const selected = clampChoice(props.selectedRoute, options.length);
  // The numbers, checks and timeline of the route chosen: each route has its own.
  const { route, avoidChecks, solution, eta } = chosenOf(proposal, selected);
  const { stops, change } = proposal;
  const travelSeconds = route.durationSeconds;
  const totalSeconds = travelSeconds + proposal.dwellMinutes * 60;
  const traffic =
    proposal.mode !== "drive"
      ? null
      : route.trafficAware
        ? "includes current traffic"
        : "no live traffic";

  return (
    <section className="proposal" aria-label={`Proposed trip: ${proposal.title}`}>
      <header className="proposal__header">
        <h2 className="proposal__title">{proposal.title}</h2>
        <span className="proposal__mode">{TRAVEL_MODE_LABELS[proposal.mode]}</span>
      </header>

      {change && (
        <ul className="proposal__change" aria-label="What changes">
          {changeLines(change).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}

      <ol className="proposal__stops">
        {stops.map((s, i) => (
          <li key={`${i}:${s.ref}`} className="proposal__stop">
            <span className="result__badge" style={{ background: stopColor(i) }}>
              {pinLetter(i)}
            </span>
            <span className="result__text">
              <span className="result__name">{s.name}</span>
              {s.address && <span className="result__address">{s.address}</span>}
              {i > 0 && route.legs[i - 1] && (
                <span className="proposal__leg">
                  {formatDuration(route.legs[i - 1]!.durationSeconds)} ·{" "}
                  {formatDistance(route.legs[i - 1]!.distanceMeters)} from {pinLetter(i - 1)}
                  {s.dwellMinutes != null && ` · about ${s.dwellMinutes} min here (estimate)`}
                </span>
              )}
              {solution?.timeline[i] && i > 0 && <TimelineLine entry={solution.timeline[i]!} />}
            </span>
          </li>
        ))}
      </ol>

      <p className="proposal__totals">
        <strong>{formatDuration(totalSeconds)}</strong> total · {formatDuration(travelSeconds)}{" "}
        travelling
        {proposal.dwellMinutes > 0 && `, about ${proposal.dwellMinutes} min at stops`} ·{" "}
        {formatDistance(route.distanceMeters)}
        {traffic && ` · ${traffic}`}
      </p>
      <EtaRange eta={eta} legEnds={stops.slice(1).map((s) => s.name)} />
      {solution ? (
        <SolutionDetails solution={solution} extraChecks={avoidChecks} />
      ) : (
        avoidChecks.length > 0 && (
          <div className="solution">
            <CheckList checks={avoidChecks} />
          </div>
        )
      )}
      <RouteChoices
        options={options}
        selected={selected}
        onSelect={props.onSelectRoute}
        // The solver's reasons (stops and order) go with the route's own (roads).
        extraWhy={solution?.reasons ?? []}
        disabled={proposal.status !== "pending" || state.busy}
      />
      {route.warnings.map((w) => (
        <p key={w} className="notice">
          {w}
        </p>
      ))}

      {proposal.status === "pending" && guest && askSignIn && (
        <SignInForm title="Sign in to save this trip" onDone={onConfirm} />
      )}
      {proposal.status === "pending" ? (
        <div className="proposal__actions">
          <button
            type="button"
            className="primary-button"
            disabled={state.busy}
            onClick={guest ? () => setAskSignIn(true) : onConfirm}
          >
            {state.busy ? "Saving…" : change ? "Confirm the change" : "Confirm and save"}
          </button>
          <button type="button" className="text-button" disabled={state.busy} onClick={onReject}>
            Reject
          </button>
        </div>
      ) : (
        <p className={`proposal__status proposal__status--${proposal.status}`}>
          {proposal.status === "confirmed" ? (
            <>
              {change ? "Your trip is updated." : "Saved to your trips."}{" "}
              <button type="button" className="link-button" onClick={onOpenTrips}>
                {change ? "Back to the trip" : "Open in Trips to start it"}
              </button>
            </>
          ) : proposal.status === "rejected" ? (
            "Rejected. Tell me what to change."
          ) : (
            "This plan expired or was replaced."
          )}
        </p>
      )}
      {state.error && <p className="notice notice--error">{state.error}</p>}
    </section>
  );
}

/** Arrival time at a stop, any wait for it to open, and its opening status. */
function TimelineLine({
  entry,
}: {
  entry: NonNullable<TripProposal["solution"]>["timeline"][number];
}) {
  const status = entry.opening && OPENING_LABEL[entry.opening];
  const warn = entry.opening === "closed" || entry.opening === "closes_during_visit";
  return (
    <span className={`proposal__time${warn ? " proposal__time--warn" : ""}`}>
      Arrive {clockTime(entry.arriveAt)}
      {entry.waitMinutes > 0 && ` · wait ${entry.waitMinutes} min for it to open`}
      {status && ` · ${status}`}
    </span>
  );
}
