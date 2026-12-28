import type { LatLng } from "@hariat/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { config } from "@/config/env";
import {
  LocationError,
  locationErrorMessage,
  requestPosition,
  watchPosition,
  type LocationErrorKind,
} from "./geolocate";

export type LocationStatus = "idle" | "locating" | "located" | "error";

export interface LocationState {
  status: LocationStatus;
  /**
   * Held in memory only. Leaves the browser only when the user picks it as a route
   * stop, shares it with the planner, or runs a trip (to re-route from it).
   */
  position: LatLng | null;
  /** The browser's accuracy radius for `position` in metres, while watching; else null. */
  accuracyM: number | null;
  /** A message to show, if any (errors). */
  message: string | null;
  /** What's wrong, for as long as it is (the message clears itself). */
  problem: LocationErrorKind | null;
  /** Asks for the position; resolves with it, or null if it couldn't be found. */
  locate: () => Promise<LatLng | null>;
  /** Keeps the position updated (trip mode) until stopWatching is called. */
  watch: () => void;
  /** Starts watching afresh, after a problem. */
  rewatch: () => void;
  stopWatching: () => void;
  watching: boolean;
  dismiss: () => void;
}

export function useLocation(): LocationState {
  const [status, setStatus] = useState<LocationStatus>("idle");
  const [position, setPosition] = useState<LatLng | null>(null);
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<LocationErrorKind | null>(null);

  const locate = useCallback(() => {
    setStatus("locating");
    setMessage(null);
    return requestPosition(config.location)
      .then((p) => {
        setPosition(p);
        setAccuracyM(null);
        setProblem(null);
        setStatus("located");
        return p;
      })
      .catch((err: unknown) => {
        setStatus("error");
        setMessage(
          err instanceof LocationError ? err.message : locationErrorMessage("unavailable"),
        );
        return null;
      });
  }, []);

  const stopRef = useRef<(() => void) | null>(null);
  const [watching, setWatching] = useState(false);

  const stopWatching = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    setWatching(false);
  }, []);

  const watch = useCallback(() => {
    if (stopRef.current) return;
    setStatus("locating");
    setMessage(null);
    setProblem(null);
    setWatching(true);
    stopRef.current = watchPosition(
      (p, accuracy) => {
        setPosition(p);
        setAccuracyM(accuracy);
        setProblem(null);
        setStatus("located");
      },
      (err) => {
        setStatus("error");
        setMessage(err.message);
        setProblem(err.kind);
        // Denied or unsupported won't fix itself; a timeout may, so keep watching.
        if (err.kind === "denied" || err.kind === "unsupported") stopWatching();
      },
      { ...config.location, maxAgeMs: config.location.watchMaxAgeMs },
    );
  }, [stopWatching]);

  const rewatch = useCallback(() => {
    stopWatching();
    watch();
  }, [stopWatching, watch]);

  // Never leave a watch running after the app goes away.
  useEffect(() => () => stopRef.current?.(), []);

  const dismiss = useCallback(() => setMessage(null), []);

  // Messages clear themselves; searching by name keeps working regardless.
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), config.location.messageMs);
    return () => clearTimeout(t);
  }, [message]);

  return {
    status,
    position,
    accuracyM,
    message,
    problem,
    locate,
    watch,
    rewatch,
    stopWatching,
    watching,
    dismiss,
  };
}
