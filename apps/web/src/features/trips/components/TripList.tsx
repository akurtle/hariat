import type { TripStatus } from "@hariat/shared";
import type { TripsState } from "../useTrips";

export const STATUS_LABEL: Partial<Record<TripStatus, string>> = {
  active: "In progress",
  completed: "Done",
  cancelled: "Cancelled",
};

export const formatSavedAt = (iso: string) =>
  new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));

export const formatDay = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(new Date(iso));

/** Every saved trip, newest first. */
export function TripList({ trips }: { trips: TripsState }) {
  const { trips: list, listError, loadingList } = trips;
  return (
    <div className="trips">
      <div className="trips__bar">
        <h2 className="trips__heading">Saved trips</h2>
        <button
          type="button"
          className="text-button"
          onClick={trips.refresh}
          disabled={loadingList}
        >
          {loadingList ? "Loading…" : "Refresh"}
        </button>
      </div>

      {listError && <p className="notice notice--error">{listError}</p>}
      {!list && !listError && <p className="trips__empty">Loading your trips…</p>}
      {list && list.length === 0 && (
        <p className="trips__empty">
          No saved trips yet. Plan one in <strong>Ask</strong>, then press{" "}
          <strong>Confirm and save</strong>.
        </p>
      )}

      {list && list.length > 0 && (
        <ul className="trips__list">
          {list.map((t) => (
            <li key={t.id}>
              <button type="button" className="trip-row" onClick={() => trips.open(t.id)}>
                <span className="trip-row__top">
                  <span className="trip-row__title">{t.title}</span>
                  {STATUS_LABEL[t.status] && (
                    <span className={`trip-status trip-status--${t.status}`}>
                      {STATUS_LABEL[t.status]}
                    </span>
                  )}
                </span>
                <span className="trip-row__stops">{t.stopNames.join(" → ")}</span>
                <span className="trip-row__when">Saved {formatSavedAt(t.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {list && list.length > 0 && (
        <button
          type="button"
          className="text-button trips__delete-all"
          disabled={trips.busy}
          onClick={() => {
            if (window.confirm("Delete all your saved trips? This can't be undone."))
              void trips.removeAll();
          }}
        >
          Delete all trips
        </button>
      )}
    </div>
  );
}
