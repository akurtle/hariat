import type { LatLng } from "@hariat/shared";

export type LocationErrorKind = "denied" | "unavailable" | "timeout" | "unsupported";

export class LocationError extends Error {
  constructor(readonly kind: LocationErrorKind) {
    super(locationErrorMessage(kind));
    this.name = "LocationError";
  }
}

/** What to tell the person, and what they can do instead. */
export function locationErrorMessage(kind: LocationErrorKind): string {
  switch (kind) {
    case "denied":
      return "Location is off for this site. Search by name, or allow location in your browser settings.";
    case "unavailable":
      return "Couldn’t find your location. Search by name instead.";
    case "timeout":
      return "Finding your location took too long. Try again, or search by name.";
    case "unsupported":
      return "This browser can’t share your location here. Search by name instead.";
  }
}

/** GeolocationPositionError codes: 1 denied, 2 unavailable, 3 timeout. */
export function kindFromCode(code: number): LocationErrorKind {
  if (code === 1) return "denied";
  if (code === 3) return "timeout";
  return "unavailable";
}

/**
 * What the browser will do if asked for the position: answer straight away
 * (granted), show its prompt (prompt), or refuse (denied). "unknown" when the
 * browser can't say (no Permissions API, e.g. older Safari): treat it like prompt.
 * Never shows a prompt itself.
 */
export type LocationPermission = "granted" | "prompt" | "denied" | "unknown";

export async function locationPermission(
  permissions: Pick<Permissions, "query"> | undefined = globalThis.navigator?.permissions,
): Promise<LocationPermission> {
  if (!permissions) return "unknown";
  try {
    const { state } = await permissions.query({ name: "geolocation" });
    return state === "granted" || state === "denied" ? state : "prompt";
  } catch {
    return "unknown";
  }
}

interface Options {
  timeoutMs: number;
  maxAgeMs: number;
}

/**
 * Ask the browser for the current position once. Call it only when the user has
 * asked for something that needs it (the locate button, or a trip request with no
 * start): the browser shows its permission prompt at that moment.
 */
export function requestPosition({ timeoutMs, maxAgeMs }: Options): Promise<LatLng> {
  if (!window.isSecureContext || !("geolocation" in navigator)) {
    return Promise.reject(new LocationError("unsupported"));
  }
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => reject(new LocationError(kindFromCode(err.code))),
      // Coarse is enough to centre the map, and faster and lighter on battery.
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: maxAgeMs },
    );
  });
}

/**
 * Follow the position while a trip is running. High accuracy, because arrival is
 * judged within tens of metres. Returns a function that stops watching. Call it
 * only from a user action (starting a trip).
 */
export function watchPosition(
  onPosition: (p: LatLng, accuracyM: number | null) => void,
  onError: (err: LocationError) => void,
  { timeoutMs, maxAgeMs }: { timeoutMs: number; maxAgeMs: number },
): () => void {
  if (!window.isSecureContext || !("geolocation" in navigator)) {
    onError(new LocationError("unsupported"));
    return () => {};
  }
  const id = navigator.geolocation.watchPosition(
    (pos) =>
      onPosition(
        { lat: pos.coords.latitude, lng: pos.coords.longitude },
        Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
      ),
    (err) => onError(new LocationError(kindFromCode(err.code))),
    { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maxAgeMs },
  );
  return () => navigator.geolocation.clearWatch(id);
}
