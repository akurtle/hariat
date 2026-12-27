import type {
  LatLng,
  PlanRequest,
  PlanResponse,
  PreferenceKey,
  PreferenceSetting,
  TripProposal,
} from "@hariat/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { locationPermission, type LocationPermission } from "@/features/location/geolocate";
import type { MapRoute } from "@/features/map/routeLine";
import { placesToPins, type Pin } from "@/features/places/pins";
import { savePreference } from "@/features/preferences/api";
import { clampChoice, mapRoutesOf, proposalOptions } from "@/features/routes/options";
import { isAbort } from "@/lib/http";
import { confirmProposal, rejectProposal, sendPlan, type PlanProgress } from "./api";
import { progressOf, type Progress } from "./progress";
import type { Turn } from "./types";

/** Where a proposal stands in the browser, including the request in flight. */
export interface ProposalState {
  busy: boolean;
  error: string | null;
  tripId: string | null;
}

/** Where an offer to save a preference stands. */
export interface OfferState {
  busy: boolean;
  error: string | null;
  outcome: "saved" | "dismissed" | null;
}

export interface ChatState {
  turns: Turn[];
  input: string;
  pending: boolean;
  /** While pending: what the planner is doing now, and how many calls it has finished. */
  progress: Progress | null;
  /** Asking the browser for the location because the planner needs a starting point. */
  locating: boolean;
  /**
   * The browser's location permission, checked when the planner asks where from.
   * Decides what the answer offers: nothing to do (granted, shared already), a
   * "Use my location" button (prompt, unknown), or just typing a start (denied).
   */
  locationAccess: LocationPermission | null;
  /** The answer whose places are on the map. */
  activeId: string | null;
  selectedKey: string | null;
  /** Pins for the active answer: the proposed stops, or the options to choose from. */
  pins: Pin[];
  /** The active proposal's routes, for the map: the chosen one bold. */
  routes: MapRoute[];
  proposalState: (id: string) => ProposalState;
  /** The proposal on the map, while it waits for Confirm or Reject. */
  waiting: TripProposal | null;
  /** The route chosen for a proposal: 0 is the recommended one. */
  routeChoice: (proposalId: string) => number;
  /** Chooses a route for a proposal, and puts that answer on the map. */
  chooseRoute: (proposalId: string, index: number) => void;
  /** Chooses a route of the proposal on the map (one tapped there). */
  chooseMapRoute: (index: number) => void;
  setInput: (value: string) => void;
  /** Resolves with the answer; null if there was none (an error, or cancelled). */
  send: (text: string) => Promise<PlanResponse | null>;
  /** Asks for the location (the browser's prompt, if needed) and carries on from it. */
  shareLocation: () => Promise<PlanResponse | null>;
  select: (turnId: string, pinKey: string) => void;
  /** Both resolve with whether it worked. */
  confirm: (proposal: TripProposal) => Promise<boolean>;
  reject: (proposal: TripProposal) => Promise<boolean>;
  offerState: (turnId: string, key: PreferenceKey) => OfferState;
  /** Saves a preference the planner offered, exactly as the Preferences tab does. */
  savePreference: (turnId: string, setting: PreferenceSetting) => Promise<void>;
  dismissPreference: (turnId: string, key: PreferenceKey) => void;
  clear: () => void;
}

const IDLE: ProposalState = { busy: false, error: null, tripId: null };
const OFFERED: OfferState = { busy: false, error: null, outcome: null };
const offerId = (turnId: string, key: PreferenceKey) => `${turnId}:${key}`;

/** Sent with the location when the traveller shares it to answer "where from?". */
const START_HERE = "Start from my location.";

function pinsFor(response: PlanResponse): Pin[] {
  if (response.proposal) return placesToPins(response.proposal.stops);
  if (response.clarification) return placesToPins(response.clarification.options);
  return [];
}

/**
 * The trip-planner conversation. The server keeps the session (place registry,
 * proposals); the browser keeps the thread and the session id.
 */
export function useChat(
  getCenter: () => LatLng | undefined,
  /** The device position, only if the user has shared it. */
  getHere: () => LatLng | null,
  /** Asks the browser for the position (its permission prompt, the first time). */
  locate: () => Promise<LatLng | null>,
  /** The trip under way that this conversation changes, if it's about one. */
  changing: PlanRequest["change"] | null = null,
  /** That trip has a new revision. */
  onTripChanged: () => void = () => {},
): ChatState {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [events, setEvents] = useState<PlanProgress[]>([]);
  /** Cancels the turn in flight (New trip, or leaving the page): the server stops it too. */
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);
  const [locating, setLocating] = useState(false);
  const [locationAccess, setLocationAccess] = useState<LocationPermission | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [proposals, setProposals] = useState<Record<string, ProposalState>>({});
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [offers, setOffers] = useState<Record<string, OfferState>>({});
  const sessionId = useRef<string | undefined>(undefined);
  /** One Idempotency-Key per proposal and route chosen, reused when a confirm is retried. */
  const confirmKeys = useRef(new Map<string, string>());
  const nextId = useRef(0);
  const newId = () => String(++nextId.current);

  const active = useMemo(() => {
    const turn = turns.find((t) => t.id === activeId);
    return turn?.role === "assistant" ? turn.response : null;
  }, [turns, activeId]);
  const pins = useMemo(() => (active ? pinsFor(active) : []), [active]);
  const activeProposal = active?.proposal;
  const options = useMemo(
    () => (activeProposal ? proposalOptions(activeProposal) : []),
    [activeProposal],
  );
  const routeChoice = (id: string) => choices[id] ?? 0;
  const activeChoice = activeProposal
    ? clampChoice(choices[activeProposal.id] ?? 0, options.length)
    : 0;
  const routes = useMemo(() => mapRoutesOf(options, activeChoice), [options, activeChoice]);

  const chooseRoute = (proposalId: string, index: number) => {
    const turn = turns.find(
      (t) => t.role === "assistant" && t.response.proposal?.id === proposalId,
    );
    if (turn) setActiveId(turn.id);
    setChoices((c) => ({ ...c, [proposalId]: index }));
  };

  /**
   * Sends a message. `here` is passed in when the location was just found, because
   * getHere only sees it after the next render.
   */
  async function post(text: string, here: LatLng | null): Promise<PlanResponse | null> {
    setTurns((t) => [...t, { id: newId(), role: "user", text }]);
    setInput("");
    setPending(true);
    setEvents([]);
    const controller = new AbortController();
    inFlight.current = controller;
    let response: PlanResponse;
    try {
      response = await sendPlan(
        {
          message: text,
          sessionId: sessionId.current,
          center: getCenter(),
          here: here ?? undefined,
          // So "by 5 pm" means 5 pm here, and times come back on this clock.
          utcOffsetMinutes: -new Date().getTimezoneOffset(),
          ...(changing && { change: changing }),
        },
        (event) => setEvents((all) => [...all, event]),
        controller.signal,
      );
      sessionId.current = response.sessionId;
      const id = newId();
      setTurns((t) => [...t, { id, role: "assistant", response }]);
      setActiveId(id);
      setSelectedKey(null);
    } catch (err) {
      if (isAbort(err)) return null; // cancelled on purpose: the thread was cleared
      setTurns((t) => [...t, { id: newId(), role: "error", text: (err as Error).message }]);
      setInput(text); // keep what they typed so they can retry
      return null;
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setPending(false);
        setEvents([]);
      }
    }
    if (!response.askLocation) return response;
    // The planner needs a starting point. Use the location without asking only if the
    // traveller already allowed it; otherwise wait for them to press "Use my location"
    // (the browser prompts then), and if they blocked it, don't ask at all.
    const access = await locationPermission();
    setLocationAccess(access);
    return access === "granted" ? ((await shareLocation()) ?? response) : response;
  }

  const send = (text: string) => post(text, getHere());

  async function shareLocation(): Promise<PlanResponse | null> {
    setLocating(true);
    const here = await locate();
    setLocating(false);
    if (here) {
      setLocationAccess("granted");
      return post(START_HERE, here);
    }
    // Refused at the prompt, or not found: useLocation shows why. Check again, so a
    // refusal hides the button and they're told to type a start.
    setLocationAccess(await locationPermission());
    return null;
  }

  /** Replaces a proposal everywhere it appears in the thread (its status changed). */
  function updateProposal(next: TripProposal, choice = 0) {
    setTurns((all) =>
      all.map((t) => {
        const current = t.role === "assistant" ? t.response.proposal : undefined;
        if (t.role !== "assistant" || current?.id !== next.id) return t;
        // A replayed confirm comes back without the route line (the server
        // doesn't store it): keep the chosen one already on the map.
        const path = current && proposalOptions(current)[choice]?.route.path;
        const proposal =
          next.route.path.length === 0 && path ? { ...next, route: { ...next.route, path } } : next;
        return { ...t, response: { ...t.response, proposal } };
      }),
    );
  }

  async function resolve(proposal: TripProposal, action: "confirm" | "reject") {
    const session = sessionId.current;
    if (!session) return false;
    if (action === "confirm" && proposal.change && proposal.change.next !== changing?.next) {
      // The plan starts before the stop just reached: it would send them back to it.
      const error =
        "You've reached a stop since this was planned. Ask again and I'll plan from where you are.";
      setProposals((p) => ({ ...p, [proposal.id]: { ...IDLE, error } }));
      return false;
    }
    setProposals((p) => ({ ...p, [proposal.id]: { ...IDLE, busy: true } }));
    try {
      if (action === "confirm") {
        const choice = clampChoice(choices[proposal.id] ?? 0, proposalOptions(proposal).length);
        // A retry reuses the key; a different route is a different request, with its own.
        const keyFor = `${proposal.id}:${choice}`;
        let key = confirmKeys.current.get(keyFor);
        if (!key) {
          key = crypto.randomUUID();
          confirmKeys.current.set(keyFor, key);
        }
        const res = await confirmProposal(
          proposal.id,
          { sessionId: session, ...(choice > 0 && { route: choice }) },
          key,
        );
        updateProposal(res.proposal, choice);
        if (res.proposal.change) onTripChanged();
        // The saved proposal has just the route chosen.
        setChoices((c) => ({ ...c, [proposal.id]: 0 }));
        setProposals((p) => ({ ...p, [proposal.id]: { ...IDLE, tripId: res.tripId } }));
      } else {
        updateProposal(await rejectProposal(proposal.id, { sessionId: session }));
        setProposals((p) => ({ ...p, [proposal.id]: IDLE }));
      }
      return true;
    } catch (err) {
      setProposals((p) => ({ ...p, [proposal.id]: { ...IDLE, error: (err as Error).message } }));
      return false;
    }
  }

  const setOffer = (turnId: string, key: PreferenceKey, state: Partial<OfferState>) =>
    setOffers((o) => ({ ...o, [offerId(turnId, key)]: { ...OFFERED, ...state } }));

  async function saveOffered(turnId: string, setting: PreferenceSetting) {
    setOffer(turnId, setting.key, { busy: true });
    try {
      await savePreference(setting);
      setOffer(turnId, setting.key, { outcome: "saved" });
    } catch (err) {
      setOffer(turnId, setting.key, { error: (err as Error).message });
    }
  }

  const select = useCallback((turnId: string, pinKey: string) => {
    setActiveId(turnId);
    setSelectedKey(pinKey);
  }, []);

  const clear = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
    setPending(false);
    setEvents([]);
    sessionId.current = undefined; // a new conversation starts a new server session
    confirmKeys.current.clear();
    setTurns([]);
    setActiveId(null);
    setSelectedKey(null);
    setProposals({});
    setChoices({});
    setOffers({});
  }, []);

  return {
    turns,
    input,
    pending,
    progress: pending ? progressOf(events) : null,
    locating,
    locationAccess,
    activeId,
    selectedKey,
    pins,
    routes,
    proposalState: (id) => proposals[id] ?? IDLE,
    waiting: activeProposal?.status === "pending" ? activeProposal : null,
    routeChoice,
    chooseRoute,
    chooseMapRoute: (index) => {
      if (activeProposal) chooseRoute(activeProposal.id, index);
    },
    setInput,
    send,
    shareLocation,
    select,
    confirm: (p) => resolve(p, "confirm"),
    reject: (p) => resolve(p, "reject"),
    offerState: (turnId, key) => offers[offerId(turnId, key)] ?? OFFERED,
    savePreference: saveOffered,
    dismissPreference: (turnId, key) => setOffer(turnId, key, { outcome: "dismissed" }),
    clear,
  };
}
