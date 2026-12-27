import type { Route } from "@hariat/shared";
import { useMemo, useReducer, useState, type Dispatch } from "react";
import type { MapRoute } from "@/features/map/routeLine";
import { directionsOptions, mapRoutesOf, type RouteOption } from "@/features/routes/options";
import { fetchRoute } from "./api";
import {
  emptyForm,
  formReducer,
  toRouteRequest,
  type DirectionsForm,
  type FormAction,
} from "./stops";

interface RouteAnswer {
  /** The form revision this answer belongs to. */
  revision: number;
  pending: boolean;
  route: Route | null;
  error: string | null;
  /** When the route was computed, for "leave now, arrive around …". */
  computedAt: Date | null;
  /** The route chosen: 0 is the recommended one, then its alternatives. */
  selected: number;
}

export interface DirectionsState {
  form: DirectionsForm;
  dispatch: Dispatch<FormAction>;
  /** The route for the form as it is now; null once any field or the mode changes. */
  route: Route | null;
  /** The recommended route and its alternatives, the one chosen, and how to choose another. */
  options: RouteOption<Route>[];
  selected: number;
  selectRoute: (index: number) => void;
  /** The options as the map draws them. */
  mapRoutes: MapRoute[];
  computedAt: Date | null;
  pending: boolean;
  error: string | null;
  getRoute: () => Promise<void>;
}

/**
 * The manual From / To form and its route. This path uses no AI at all, so it
 * keeps working when the assistant is slow or down.
 */
export function useDirections(): DirectionsState {
  const [form, dispatch] = useReducer(formReducer, undefined, () => emptyForm());
  const [answer, setAnswer] = useState<RouteAnswer | null>(null);

  // An answer for an older form is never shown: the stops it was routed for are gone.
  const current = answer?.revision === form.revision ? answer : null;

  async function getRoute() {
    const request = toRouteRequest(form);
    if (!request || current?.pending) return;
    const revision = form.revision;
    const settle = (next: Omit<RouteAnswer, "revision" | "selected">) =>
      setAnswer((a) => (a?.revision === revision ? { revision, selected: 0, ...next } : a));

    setAnswer({ revision, pending: true, route: null, error: null, computedAt: null, selected: 0 });
    try {
      // Up to two other routes, each compared with the recommended one by the server.
      const route = await fetchRoute({ ...request, alternatives: true });
      settle({ pending: false, route, error: null, computedAt: new Date() });
    } catch (err) {
      settle({ pending: false, route: null, error: (err as Error).message, computedAt: null });
    }
  }

  const route = current?.route ?? null;
  const options = useMemo(() => (route ? directionsOptions(route) : []), [route]);
  const selected = current && current.selected < options.length ? current.selected : 0;
  const mapRoutes = useMemo(() => mapRoutesOf(options, selected), [options, selected]);
  const selectRoute = (index: number) =>
    setAnswer((a) => (a && index >= 0 && index < options.length ? { ...a, selected: index } : a));

  return {
    form,
    dispatch,
    route,
    options,
    selected,
    selectRoute,
    mapRoutes,
    computedAt: current?.computedAt ?? null,
    pending: current?.pending ?? false,
    error: current?.error ?? null,
    getRoute,
  };
}
