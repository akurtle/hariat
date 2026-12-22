import type { LatLng } from "@hariat/shared";
import { useCallback, useEffect, useState } from "react";
import { config } from "@/config/env";
import { LocationError, locationErrorMessage, requestPosition } from "./geolocate";

export type LocationStatus = "idle" | "locating" | "located" | "error";

export interface LocationState {
  status: LocationStatus;
  /** Held in memory only. Leaves the browser only when the user picks it as a route stop. */
  position: LatLng | null;
  /** A message to show, if any (errors). */
  message: string | null;
  /** Asks for the position; resolves with it, or null if it couldn't be found. */
  locate: () => Promise<LatLng | null>;
  dismiss: () => void;
}

export function useLocation(): LocationState {
  const [status, setStatus] = useState<LocationStatus>("idle");
  const [position, setPosition] = useState<LatLng | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const locate = useCallback(() => {
    setStatus("locating");
    setMessage(null);
    return requestPosition(config.location)
      .then((p) => {
        setPosition(p);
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

  const dismiss = useCallback(() => setMessage(null), []);

  // Messages clear themselves; searching by name keeps working regardless.
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), config.location.messageMs);
    return () => clearTimeout(t);
  }, [message]);

  return { status, position, message, locate, dismiss };
}
