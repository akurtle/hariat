import type { Route } from "@hariat/shared";
import { useReducer, useState, type Dispatch } from "react";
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
}

export interface DirectionsState {
  form: DirectionsForm;
  dispatch: Dispatch<FormAction>;
  /** The route for the form as it is now; null once any field or the mode changes. */
  route: Route | null;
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
    const settle = (next: Omit<RouteAnswer, "revision">) =>
      setAnswer((a) => (a?.revision === revision ? { revision, ...next } : a));

    setAnswer({ revision, pending: true, route: null, error: null, computedAt: null });
    try {
      const route = await fetchRoute(request);
      settle({ pending: false, route, error: null, computedAt: new Date() });
    } catch (err) {
      settle({ pending: false, route: null, error: (err as Error).message, computedAt: null });
    }
  }

  return {
    form,
    dispatch,
    route: current?.route ?? null,
    computedAt: current?.computedAt ?? null,
    pending: current?.pending ?? false,
    error: current?.error ?? null,
    getRoute,
  };
}
