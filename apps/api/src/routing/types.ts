import type { Route, RouteRequest } from "@hariat/shared";

/** Anything that can compute a route. Google today; tests and evals pass fakes. */
export type Router = (req: RouteRequest) => Promise<Route>;

export type RoutingErrorKind =
  | "no_route" // the provider found no route between the stops
  | "bad_request" // the provider rejected the request (e.g. a stop it can't use)
  | "timeout"
  | "auth" // key missing, invalid or not allowed to use the Routes API
  | "quota" // rate or quota limit hit
  | "upstream"; // anything else: network failure, 5xx, unexpected response

export class RoutingError extends Error {
  constructor(
    readonly kind: RoutingErrorKind,
    message: string = kind,
  ) {
    super(message);
    this.name = "RoutingError";
  }
}
