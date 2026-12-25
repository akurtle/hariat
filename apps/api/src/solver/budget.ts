import type { Money, StopKind, Strength } from "@hariat/shared";
import type { SolveInput, Visit } from "./solve";

/**
 * What a trip costs, from Google's price ranges and the route's tolls (DECISIONS 37).
 * Only what the data can say is counted: a range is per person, so it's multiplied by
 * the party; tolls are per car. A food stop with no range makes the total unknown;
 * what someone buys at a fuel or shopping stop isn't counted, and the check says so.
 */

export interface Budget {
  amount: number;
  currency: string;
  people: number;
  strength: Strength;
}

/** Stops whose cost is a meal or a drink: no price range there means "couldn't check". */
const FOOD: readonly StopKind[] = ["coffee", "fast_food", "restaurant"];
/** Stops where the spend is whatever they buy: never counted, and named in the check. */
const SHOPPING: readonly StopKind[] = ["fuel", "ev_charging", "grocery", "pharmacy", "shopping"];

export const isShopping = (kind: StopKind | null | undefined) => !!kind && SHOPPING.includes(kind);

/** The route's tolls, once it's computed: absent means tolls weren't asked about. */
export interface RouteTolls {
  tolls?: boolean;
  tollPrice?: Money[];
}

export interface Spend {
  /** Lowest and highest the trip could cost; high is Infinity for a range with no top. */
  low: number;
  high: number;
  /** Places whose price range is counted. */
  counted: string[];
  /** Places that should have a price and don't (or are priced in another currency). */
  unknown: string[];
  /** Fuel, charging and shopping stops: what's bought there isn't counted. */
  notCounted: string[];
  /** Only once the route is known: none, a price in the budget's currency, or no price. */
  tolls?: { kind: "none" } | { kind: "priced"; amount: number } | { kind: "unpriced" };
}

export function spendOf(input: SolveInput, visits: Visit[], route?: RouteTolls): Spend | null {
  const budget = input.budget;
  if (!budget) return null;
  const spend: Spend = { low: 0, high: 0, counted: [], unknown: [], notCounted: [] };
  for (const v of visits) {
    const stop = input.stops[v.stopIndex]!;
    // They're leaving the start, not spending there.
    if (stop.role === "origin") continue;
    const kind = stop.kind ?? null;
    const name = v.candidate.name;
    if (isShopping(kind)) {
      spend.notCounted.push(name);
      continue;
    }
    const price = v.candidate.price;
    if (price && (price.currency === null || price.currency === budget.currency)) {
      spend.low += price.low * budget.people;
      spend.high += price.high === null ? Infinity : price.high * budget.people;
      spend.counted.push(name);
    } else if (price || (kind && FOOD.includes(kind))) {
      spend.unknown.push(name);
    }
    // Anywhere else with no price (a park, a lookout, a friend's place) costs nothing to visit.
  }
  if (route && route.tolls !== undefined) {
    if (!route.tolls) spend.tolls = { kind: "none" };
    else {
      const price = route.tollPrice?.find((m) => m.currency === budget.currency);
      if (price) {
        spend.tolls = { kind: "priced", amount: price.amount };
        spend.low += price.amount;
        spend.high += price.amount;
      } else spend.tolls = { kind: "unpriced" };
    }
  }
  return spend;
}

/** Over for sure (even the low end), maybe over (the high end), or unknown parts. */
export function budgetStatus(budget: Budget, s: Spend): "over" | "maybe" | "unknown" | "within" {
  if (s.low > budget.amount) return "over";
  if (s.high > budget.amount) return "maybe";
  if (s.unknown.length || s.tolls?.kind === "unpriced") return "unknown";
  return "within";
}

const SYMBOL: Record<string, string> = {
  CAD: "$",
  USD: "$",
  AUD: "$",
  NZD: "$",
  GBP: "£",
  EUR: "€",
};

/** "$30", "£12.50", "30 CHF": whole amounts without decimals. */
export function money(amount: number, currency: string): string {
  const n = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  const s = SYMBOL[currency];
  return s ? `${s}${n}` : `${n} ${currency}`;
}

/** "$12", "$12–$25", "$40+". */
export function moneyRange(low: number, high: number, currency: string): string {
  const lo = Math.round(low);
  if (high === Infinity) return `${money(lo, currency)}+`;
  const hi = Math.round(high);
  return lo === hi ? money(lo, currency) : `${money(lo, currency)}–${money(hi, currency)}`;
}
