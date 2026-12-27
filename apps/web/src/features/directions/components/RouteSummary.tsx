import { forecastEta, type Route } from "@hariat/shared";
import { EtaRange } from "@/features/eta/EtaRange";
import type { RouteOption } from "@/features/routes/options";
import { RouteChoices } from "@/features/routes/RouteChoices";
import { formatArrival, formatDistance, formatDuration } from "@/lib/format";
import { fieldColor, fieldLetter, type StopField } from "../stops";

interface Props {
  /** The recommended route first, then its alternatives. */
  options: RouteOption<Route>[];
  selected: number;
  onSelect: (index: number) => void;
  stops: StopField[];
  computedAt: Date;
}

/**
 * Total and per-leg distance and time of the route chosen, exactly as the routing provider
 * gave them, with a plain statement of whether live traffic is included; the other routes
 * found, to choose from; and why the chosen one.
 */
export function RouteSummary({ options, selected, onSelect, stops, computedAt }: Props) {
  const route = (options[selected] ?? options[0])!.route;
  const traffic =
    route.mode !== "drive"
      ? null
      : route.trafficAware
        ? "Includes current traffic."
        : "Doesn't include live traffic.";

  const eta = forecastEta({
    legs: route.legs,
    dwellMinutes: [],
    mode: route.mode,
    departAt: computedAt.getTime(),
    utcOffsetMinutes: -computedAt.getTimezoneOffset(),
    seed: `directions:${selected}`,
  });

  return (
    <section className="route" aria-label="Route" aria-live="polite">
      <p className="route__headline">
        <strong>{formatDuration(route.durationSeconds)}</strong>
        <span>{formatDistance(route.distanceMeters)}</span>
      </p>
      <p className="route__meta">
        Leaving at {formatArrival(0, computedAt)}, arrive around{" "}
        {formatArrival(route.durationSeconds, computedAt)}. {traffic}
      </p>
      <EtaRange eta={eta} legEnds={stops.slice(1).map((s) => s.place?.name ?? "the next stop")} />

      <RouteChoices options={options} selected={selected} onSelect={onSelect} />

      {route.legs.length > 1 && (
        <ol className="legs">
          {route.legs.map((leg, i) => (
            <li key={i} className="leg">
              <span className="leg__stops">
                <Badge index={i} />
                <span className="leg__arrow" aria-hidden="true">
                  →
                </span>
                <Badge index={i + 1} />
                <span className="leg__name">{stops[i + 1]?.place?.name}</span>
              </span>
              <span className="leg__numbers">
                {formatDuration(leg.durationSeconds)} · {formatDistance(leg.distanceMeters)}
              </span>
            </li>
          ))}
        </ol>
      )}

      {route.warnings.map((w) => (
        <p key={w} className="notice">
          {w}
        </p>
      ))}

      <p className="source">
        <span className="source__dot source__dot--route" />
        Route and times from Google Routes, not estimated by this app or by AI.
      </p>
    </section>
  );
}

function Badge({ index }: { index: number }) {
  return (
    <span className="leg__badge" style={{ background: fieldColor(index) }}>
      {fieldLetter(index)}
    </span>
  );
}
