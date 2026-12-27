import { TRAVEL_MODE_LABELS } from "@hariat/shared";
import { useState } from "react";
import { pinLetter, stopColor } from "@/features/places/pins";
import { EtaRange } from "@/features/eta/EtaRange";
import { StopNote } from "@/features/notes/components/StopNote";
import { useNotes } from "@/features/notes/useNotes";
import { formatDistance, formatDuration } from "@/lib/format";
import { googleMapsUrl } from "../googleMaps";
import type { TripsState } from "../useTrips";
import { formatDay, formatSavedAt, STATUS_LABEL } from "./TripList";

/** One saved trip: its stops, the route right now, and Start / Delete. */
export function TripDetail({
  trips,
  onStartInApp,
}: {
  trips: TripsState;
  onStartInApp: () => void;
}) {
  const { trip, route, routeError, loadingRoute, tripError, busy } = trips;
  const notes = useNotes();
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div className="trips">
      <button type="button" className="link-button trips__back" onClick={trips.back}>
        ← All trips
      </button>

      {!trip && !tripError && <p className="trips__empty">Loading the trip…</p>}
      {tripError && <p className="notice notice--error">{tripError}</p>}

      {trip && (
        <section className="proposal" aria-label={`Saved trip: ${trip.title}`}>
          <header className="proposal__header">
            <h2 className="proposal__title">{trip.title}</h2>
            <span className="proposal__mode">{TRAVEL_MODE_LABELS[trip.mode]}</span>
          </header>
          <p className="trip-detail__meta">
            Saved {formatSavedAt(trip.createdAt)}
            {STATUS_LABEL[trip.status] && (
              <>
                {" · "}
                <span className={`trip-status trip-status--${trip.status}`}>
                  {STATUS_LABEL[trip.status]}
                </span>
              </>
            )}
          </p>

          <ol className="proposal__stops">
            {trip.stops.map((s, i) => (
              <li key={i} className="proposal__stop">
                <span className="result__badge" style={{ background: stopColor(i) }}>
                  {pinLetter(i)}
                </span>
                <span className="result__text">
                  <span className="result__name">{s.name}</span>
                  {s.address && <span className="result__address">{s.address}</span>}
                  {s.isDeviceLocation && (
                    <span className="proposal__leg">
                      Where you were when you planned it (to about 100 m)
                    </span>
                  )}
                  {i > 0 && route?.legs[i - 1] && (
                    <span className="proposal__leg">
                      {formatDuration(route.legs[i - 1]!.durationSeconds)} ·{" "}
                      {formatDistance(route.legs[i - 1]!.distanceMeters)} from {pinLetter(i - 1)}
                      {s.dwellMinutes != null && ` · about ${s.dwellMinutes} min here (estimate)`}
                    </span>
                  )}
                  {s.placeId && <StopNote placeId={s.placeId} placeName={s.name} state={notes} />}
                </span>
              </li>
            ))}
          </ol>

          <p className="proposal__totals">
            {route ? (
              <>
                <strong>
                  {formatDuration(route.durationSeconds + trip.planned.dwellMinutes * 60)}
                </strong>{" "}
                total right now · {formatDistance(route.distanceMeters)}
                {trip.mode === "drive" &&
                  (route.trafficAware ? " · includes current traffic" : " · no live traffic")}
              </>
            ) : loadingRoute ? (
              "Checking the route with current traffic…"
            ) : (
              <>
                <strong>
                  {formatDuration(trip.planned.durationSeconds + trip.planned.dwellMinutes * 60)}
                </strong>{" "}
                total when you saved it · {formatDistance(trip.planned.distanceMeters)}
              </>
            )}
          </p>
          <EtaRange eta={trips.eta} legEnds={trip.stops.slice(1).map((s) => s.name)} />
          {routeError && (
            <p className="notice">{routeError} Showing the times from when you saved it.</p>
          )}

          <div className="trip-detail__actions">
            <a
              className="primary-button trip-detail__start"
              href={googleMapsUrl(trip.stops, trip.mode)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => void trips.start(false)}
            >
              Start in Google Maps
            </a>
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => {
                onStartInApp();
                void trips.start(true);
              }}
            >
              Start here
            </button>
          </div>
          <p className="trip-detail__hint">
            Google Maps gives voice turn-by-turn. <em>Start here</em> follows you on this map and
            ticks off each stop as you reach it.
          </p>

          <p className="trip-detail__hint">
            Deleted by itself on {formatDay(trip.keptUntil)}, unless you use it before then.
          </p>

          <div className="trip-detail__danger">
            {confirmDelete ? (
              <>
                <span>Delete this trip? This can't be undone.</span>
                <button
                  type="button"
                  className="text-button trip-detail__delete"
                  disabled={busy}
                  onClick={() => void trips.remove()}
                >
                  {busy ? "Deleting…" : "Delete"}
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" className="text-button" onClick={() => setConfirmDelete(true)}>
                Delete trip
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
