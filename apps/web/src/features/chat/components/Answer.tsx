import type { PlanResponse, PlanStep, PreferenceSetting, TripProposal } from "@hariat/shared";
import type { LocationPermission } from "@/features/location/geolocate";
import { Citations } from "@/features/notes/components/Citations";
import { placesToPins } from "@/features/places/pins";
import { modelName, sourceLabel } from "../sourceLabel";
import type { OfferState, ProposalState } from "../useChat";
import { PlanSummary } from "./PlanSummary";
import { PreferenceOffer } from "./PreferenceOffer";
import { PreferenceUses } from "./PreferenceUses";
import { ProposalCard } from "./ProposalCard";
import { ResultList } from "./ResultList";

interface Props {
  response: PlanResponse;
  /** Whether this answer's places are the ones on the map. */
  isActive: boolean;
  selectedKey: string | null;
  onSelect: (pinKey: string) => void;
  /** Answers a clarification with the chosen place. */
  onChoose: (text: string) => void;
  /** The browser is being asked for the location (after askLocation). */
  locating: boolean;
  /** The browser's location permission, once checked (null while checking). */
  locationAccess: LocationPermission | null;
  onShareLocation: () => void;
  proposalState: (id: string) => ProposalState;
  /** The route chosen for a proposal, and choosing another. */
  routeChoice: (proposalId: string) => number;
  onChooseRoute: (proposalId: string, index: number) => void;
  onConfirm: (p: TripProposal) => void;
  onReject: (p: TripProposal) => void;
  /** Where the offer to save this preference stands. */
  offerState: (setting: PreferenceSetting) => OfferState;
  onSavePreference: (setting: PreferenceSetting) => void;
  onDismissPreference: (setting: PreferenceSetting) => void;
  /** Opens the Directions form filled in with these searches. */
  onPrefill: (queries: string[]) => void;
  onOpenTrips: () => void;
}

/** The planner's reply: a question with options, a proposed trip, or a fallback. */
export function Answer(props: Props) {
  const { response, isActive, selectedKey, onSelect, onChoose, proposalState } = props;
  const { clarification, proposal, prefill, plan, infeasible } = response;
  const optionPins = placesToPins(clarification?.options ?? []);

  return (
    <div className={`answer${isActive ? "" : " answer--past"}`}>
      <p className="answer__reply">{response.reply}</p>
      {response.citations && <Citations notes={response.citations} />}

      {plan && <PlanSummary plan={plan} collapsed={!!proposal} />}
      {response.preferences && <PreferenceUses uses={response.preferences} />}

      {response.askLocation && isActive && (
        <ShareLocation
          access={props.locationAccess}
          locating={props.locating}
          onShare={props.onShareLocation}
        />
      )}

      {clarification && clarification.options.length > 0 && (
        <ResultList
          pins={optionPins}
          selectedKey={isActive ? selectedKey : null}
          onSelect={(key) => {
            onSelect(key);
            const option = clarification.options[optionPins.findIndex((p) => p.key === key)];
            if (option) {
              onChoose(`${option.name}${option.address ? `, ${option.address}` : ""}`);
            }
          }}
        />
      )}

      {infeasible && (
        <section className="infeasible" aria-label="Can't fit everything">
          <ul className="infeasible__reasons">
            {infeasible.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          {infeasible.options.length > 0 && (
            <div className="infeasible__options">
              {infeasible.options.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  className="chip"
                  disabled={!isActive}
                  onClick={() => onChoose(o.message)}
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {proposal && (
        <ProposalCard
          proposal={proposal}
          state={proposalState(proposal.id)}
          selectedRoute={props.routeChoice(proposal.id)}
          onSelectRoute={(i) => props.onChooseRoute(proposal.id, i)}
          onConfirm={() => props.onConfirm(proposal)}
          onReject={() => props.onReject(proposal)}
          onOpenTrips={props.onOpenTrips}
        />
      )}

      {response.offeredPreferences?.map((p) => (
        <PreferenceOffer
          key={p.key}
          setting={p}
          state={props.offerState(p)}
          onSave={() => props.onSavePreference(p)}
          onDismiss={() => props.onDismissPreference(p)}
        />
      ))}

      {response.source === "fallback" && prefill && prefill.length > 0 && (
        <button type="button" className="chip" onClick={() => props.onPrefill(prefill)}>
          Open in Directions: {prefill.join(" → ")}
        </button>
      )}

      {response.steps.length > 0 && (
        <Steps steps={response.steps} model={modelName(response.plannedBy)} />
      )}

      <p className="source">
        <span className={`source__dot source__dot--${response.source === "ai" ? "ai" : "basic"}`} />
        {sourceLabel(response)}
      </p>
    </div>
  );
}

/**
 * Answers "where from?" with the device location. Allowed already: it's being found
 * (no prompt). Not decided: a button, and the browser asks only when it's pressed.
 * Blocked: no button, just how to carry on.
 */
function ShareLocation({
  access,
  locating,
  onShare,
}: {
  access: LocationPermission | null;
  locating: boolean;
  onShare: () => void;
}) {
  if (access === null) return null; // still checking; takes a moment at most
  if (access === "denied") {
    return (
      <p className="share-location__or">
        Location is blocked for this site. Type where you're starting from, or allow location in
        your browser settings.
      </p>
    );
  }
  return (
    <div className="share-location">
      {access === "granted" || locating ? (
        <span className="share-location__status" role="status">
          Finding your location…
        </span>
      ) : (
        <button type="button" className="primary-button" onClick={onShare}>
          Use my location
        </button>
      )}
      <span className="share-location__or">or type where you're starting from</span>
    </div>
  );
}

/** "How this was planned": each model call and tool call, with retries and failures. */
function Steps({ steps, model }: { steps: PlanStep[]; model: string }) {
  const tools = steps.filter((s) => s.kind === "tool");
  const failed = steps.filter((s) => !s.ok).length;
  return (
    <details className="steps">
      <summary>
        How this was planned: {tools.length} tool call{tools.length === 1 ? "" : "s"}
        {failed > 0 && `, ${failed} failed`}
      </summary>
      <ol className="steps__list">
        {steps.map((s, i) => (
          <li key={i} className={`steps__item${s.ok ? "" : " steps__item--failed"}`}>
            <span className="steps__name">{s.kind === "model" ? model : s.name}</span>
            <span className="steps__detail">
              {s.ok ? "" : "failed: "}
              {s.detail} · {s.latencyMs} ms
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}
