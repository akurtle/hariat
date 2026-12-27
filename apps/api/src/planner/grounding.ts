/**
 * Numeric grounding check for the planner's replies.
 *
 * The model writes the reply text; the numbers in it (travel times, distances,
 * clock times, prices, percentages) must come from somewhere it was given: the
 * traveller's own messages, the tool results, or the proposal the app built.
 * This finds every number-with-a-unit in a reply and checks it against those,
 * allowing for rounding and simple arithmetic (a leg plus a stop, now plus the
 * travel time, a deadline minus the arrival). A number that matches nothing is
 * treated as made up, and the caller replaces the reply.
 *
 * Numbers inside a place's name or address are not evidence: a listing called "Only 5 min
 * away!" can't vouch for a travel time (DECISIONS 46).
 *
 * Bare numbers ("2 stops", "100 Water Street") are not checked: without a unit
 * there is no claim to verify.
 */

import { CURRENCY_SYMBOLS } from "@hariat/shared";

export type Unit = "minutes" | "meters" | "clock" | "money" | "percent";

export interface Quantity {
  unit: Unit;
  /** Minutes for durations, metres for distances, minutes after midnight for clock times. */
  value: number;
  /** The top of a range ("10-15 min"); absent for a single value. */
  max?: number;
  /** Another reading of the same text: "2:30" may be 14:30, "500 m" may mean minutes. */
  alt?: { unit: Unit; value: number };
  /** The text it was read from, for tests and debugging (never logged). */
  text: string;
}

export interface Evidence {
  minutes: number[];
  meters: number[];
  clocks: number[];
  money: number[];
  percent: number[];
  /** Names and addresses seen so far: text from outside, whose numbers prove nothing. */
  placeText: string[];
}

export const emptyEvidence = (): Evidence => ({
  minutes: [],
  meters: [],
  clocks: [],
  money: [],
  percent: [],
  placeText: [],
});

const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const num = (s: string) => Number(s.replace(/,/g, ""));

/** Every way money is written on the card (formatMoney): a symbol, or an ISO 4217 code. */
const SYMBOLS = [...new Set(Object.values(CURRENCY_SYMBOLS))].join("");
const CODES = Intl.supportedValuesOf("currency").join("|");

const DURATION_UNIT = String.raw`hours?|hrs?|h|minutes?|mins?`;
const isHours = (unit: string) => /^h/i.test(unit);

const WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
  "twenty-five": 25,
  thirty: 30,
  forty: 40,
  "forty-five": 45,
  fifty: 50,
  sixty: 60,
  ninety: 90,
};

/** Spells out the common worded durations and distances as digits. */
function normalise(text: string): string {
  return text
    .replace(/\b(?:an|one) hour and a half\b/gi, "90 minutes")
    .replace(/\bhalf an hour\b/gi, "30 minutes")
    .replace(/\ba quarter (?:of an )?hour\b/gi, "15 minutes")
    .replace(/\b(?:an|a) hour\b/gi, "1 hour")
    .replace(
      new RegExp(
        String.raw`\b(${Object.keys(WORDS).join("|")})([\s-]+)(?=(?:${DURATION_UNIT}|kilomet(?:er|re)s?|km|miles?)\b)`,
        "gi",
      ),
      (_, w: string, gap: string) => `${WORDS[w.toLowerCase()]}${gap}`,
    )
    .replace(/\bnoon\b/gi, "12:00 pm")
    .replace(/\bmidnight\b/gi, "12:00 am");
}

interface Pattern {
  re: RegExp;
  read: (m: RegExpExecArray) => Omit<Quantity, "text"> | null;
}

const PATTERNS: Pattern[] = [
  // "1 hour 20 minutes", "1 h and 5 min"
  {
    re: new RegExp(
      String.raw`(${NUMBER})\s*(?:hours?|hrs?|h)\s*(?:and\s*)?(${NUMBER})\s*(?:minutes?|mins?)(?![a-z])`,
      "gi",
    ),
    read: (m) => ({ unit: "minutes", value: num(m[1]!) * 60 + num(m[2]!) }),
  },
  // "2:30 pm", "1 pm", "9 a.m."
  {
    re: /\b(\d{1,2})(?::([0-5]\d))?\s*([ap])(?:\.\s?m\.|\s?m\b)/gi,
    read: (m) => {
      const h = Number(m[1]);
      if (h < 1 || h > 12) return null;
      const pm = m[3]!.toLowerCase() === "p";
      return { unit: "clock", value: ((h % 12) + (pm ? 12 : 0)) * 60 + Number(m[2] ?? 0) };
    },
  },
  // "14:30", "2:30" (no am/pm: 2:30 could be either)
  {
    re: /\b([01]?\d|2[0-3]):([0-5]\d)\b/g,
    read: (m) => {
      const h = Number(m[1]);
      const value = h * 60 + Number(m[2]);
      return h >= 1 && h <= 11
        ? { unit: "clock", value, alt: { unit: "clock", value: value + 720 } }
        : { unit: "clock", value };
    },
  },
  // "25 min", "10-15 minutes", "1.5 hours", "a 5-minute walk"
  {
    re: new RegExp(
      String.raw`(${NUMBER})(?:\s*(?:-|–|to)\s*(${NUMBER}))?\s*-?\s*(${DURATION_UNIT})(?![a-z])`,
      "gi",
    ),
    read: (m) => {
      const k = isHours(m[3]!) ? 60 : 1;
      return {
        unit: "minutes",
        value: num(m[1]!) * k,
        ...(m[2] !== undefined && { max: num(m[2]) * k }),
      };
    },
  },
  // "3.2 km", "500 m", "2 miles"
  {
    re: new RegExp(
      String.raw`(${NUMBER})(?:\s*(?:-|–|to)\s*(${NUMBER}))?\s*-?\s*(kilomet(?:er|re)s?|km|met(?:er|re)s?|m|miles?|mi)(?![a-z])`,
      "gi",
    ),
    read: (m) => {
      const unit = m[3]!.toLowerCase();
      const k = unit.startsWith("k") ? 1000 : unit.startsWith("mi") ? 1609.34 : 1;
      return {
        unit: "meters",
        value: num(m[1]!) * k,
        ...(m[2] !== undefined && { max: num(m[2]) * k }),
        // A bare "m" is metres in travel text, but "5m" is sometimes minutes.
        ...(unit === "m" && { alt: { unit: "minutes" as const, value: num(m[1]!) } }),
      };
    },
  },
  // "$12", "£4.50", "€ 30"
  {
    re: new RegExp(String.raw`[${SYMBOLS}]\s?(${NUMBER})`, "g"),
    read: (m) => ({ unit: "money", value: num(m[1]!) }),
  },
  // "12 dollars", "30 euros"
  {
    re: new RegExp(String.raw`(${NUMBER})\s*(?:dollars?|bucks|pounds?|quid|euros?)\b`, "gi"),
    read: (m) => ({ unit: "money", value: num(m[1]!) }),
  },
  // "30 CHF"
  {
    re: new RegExp(String.raw`(${NUMBER})\s?(?:${CODES})\b`, "g"),
    read: (m) => ({ unit: "money", value: num(m[1]!) }),
  },
  // "CAD 12"
  {
    re: new RegExp(String.raw`\b(?:${CODES})\s?(${NUMBER})`, "g"),
    read: (m) => ({ unit: "money", value: num(m[1]!) }),
  },
  // "20%", "20 percent"
  {
    re: new RegExp(String.raw`(${NUMBER})\s*(?:%|per\s?cent\b)`, "gi"),
    read: (m) => ({ unit: "percent", value: num(m[1]!) }),
  },
];

/** Every number-with-a-unit in the text, in the units above. */
export function extractQuantities(raw: string): Quantity[] {
  let text = normalise(raw);
  const found: { at: number; q: Quantity }[] = [];
  for (const { re, read } of PATTERNS) {
    re.lastIndex = 0;
    let masked = text;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const q = read(m);
      if (q) found.push({ at: m.index, q: { ...q, text: m[0].trim() } });
      // Blank out what was read so a later pattern doesn't read it again.
      masked =
        masked.slice(0, m.index) + " ".repeat(m[0].length) + masked.slice(m.index + m[0].length);
    }
    text = masked;
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.q);
}

/**
 * Clock times the traveller gave without am/pm: "by 5", "at 2:30". Read from
 * their own messages only, both ways round (5:00 and 17:00).
 */
function looseClocks(text: string): number[] {
  const out: number[] = [];
  const re =
    /\b(?:by|at|before|after|around|until|till|from)\s+(\d{1,2})(?::([0-5]\d))?\b(?!\s*(?:[ap]\.?m|minutes?|mins?|hours?|hrs?|km|miles?|m\b|%|:))/gi;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const h = Number(m[1]);
    if (h < 1 || h > 12) continue;
    const value = (h % 12) * 60 + Number(m[2] ?? 0);
    out.push(value, value + 720);
  }
  return out;
}

function add(ev: Evidence, q: Pick<Quantity, "unit" | "value" | "max" | "alt">) {
  const list = (unit: Unit) =>
    unit === "minutes"
      ? ev.minutes
      : unit === "meters"
        ? ev.meters
        : unit === "clock"
          ? ev.clocks
          : unit === "money"
            ? ev.money
            : ev.percent;
  list(q.unit).push(q.value);
  if (q.max !== undefined) list(q.unit).push(q.max);
  if (q.alt) list(q.alt.unit).push(q.alt.value);
}

/** Adds the numbers in a piece of text: a message, or a string inside a tool result. */
export function addText(ev: Evidence, text: string, fromTraveller = false) {
  // A place's name turns up in other text too: the solver's reasons, a tapped option.
  const own = ev.placeText.reduce((t, name) => t.replaceAll(name, " "), text);
  for (const q of extractQuantities(own)) add(ev, q);
  if (fromTraveller) ev.clocks.push(...looseClocks(own));
}

/** Notes a place's name and address. Longest first, so "A, B Street" goes before "A". */
function addPlaceText(ev: Evidence, place: Record<string, unknown>) {
  for (const t of [place.name, place.address]) {
    if (typeof t === "string" && t.trim() && !ev.placeText.includes(t)) ev.placeText.push(t);
  }
  ev.placeText.sort((a, b) => b.length - a.length);
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const minuteOfDay = (ms: number, utcOffsetMinutes: number) =>
  (((Math.floor(ms / 60_000) + utcOffsetMinutes) % 1440) + 1440) % 1440;

/**
 * Adds the numbers in structured data (a parsed tool result, a proposal),
 * reading the unit from the key: travel_minutes, durationSeconds, distance_km,
 * distanceMeters, arriveMs. Strings are read as text. In an object with a currency (a
 * price range, a toll), low, high and amount are money.
 */
export function addData(ev: Evidence, data: unknown, utcOffsetMinutes: number, key = "") {
  if (typeof data === "string") {
    // Ids, refs and timestamps aren't anything the reply could quote, and "13:04:05Z" would
    // read as the clock time 04:05.
    if (!/(?:id|ref|At)$/.test(key) && !ISO_TIME.test(data)) addText(ev, data);
  } else if (typeof data === "number" && Number.isFinite(data)) {
    if (/seconds$/i.test(key)) ev.minutes.push(data / 60);
    else if (/minutes$|_min$|^min$/i.test(key)) ev.minutes.push(data);
    else if (/_?km$/i.test(key)) ev.meters.push(data * 1000);
    else if (/meters$|metres$/i.test(key)) ev.meters.push(data);
    else if (/[a-z]Ms$|^ms$/.test(key) && data > 1e12)
      ev.clocks.push(minuteOfDay(data, utcOffsetMinutes));
  } else if (Array.isArray(data)) {
    for (const item of data) addData(ev, item, utcOffsetMinutes, key);
  } else if (data && typeof data === "object") {
    const priced = "currency" in data;
    // A place, as the model was sent it or as a stop on the card.
    const place = key === "untrusted_text" || ("name" in data && "address" in data);
    if (place) addPlaceText(ev, data as Record<string, unknown>);
    for (const [k, v] of Object.entries(data)) {
      // A note proves a number only when the reply cites it (see the caller).
      if (k === "traveller_note") continue;
      if (place && (k === "name" || k === "address")) continue;
      if (priced && typeof v === "number" && /^(?:low|high|amount)$/.test(k)) ev.money.push(v);
      else addData(ev, v, utcOffsetMinutes, k);
    }
  }
}

const unique = (xs: number[], cap = 80) =>
  [...new Set(xs.map((x) => Math.round(x * 100) / 100))].slice(0, cap);

/** What a claim may be derived from, besides the values themselves. */
function candidates(ev: Evidence, unit: Unit): number[] {
  const minutes = unique(ev.minutes);
  const clocks = unique(ev.clocks);
  const pairSums = (xs: number[]) => xs.flatMap((a, i) => xs.slice(i + 1).map((b) => a + b));
  switch (unit) {
    case "minutes": {
      // A leg plus a stop; the gap between two times (arrival to deadline, now to arrival).
      const gaps = clocks.flatMap((a) => clocks.map((b) => (((a - b) % 1440) + 1440) % 1440));
      return [...minutes, ...pairSums(minutes), ...gaps];
    }
    case "clock":
      // Now plus the travel time; a deadline minus it.
      return [...clocks, ...clocks.flatMap((c) => minutes.flatMap((m) => [c + m, c - m]))];
    case "meters": {
      const meters = unique(ev.meters);
      return [...meters, ...pairSums(meters)];
    }
    case "money":
      return unique(ev.money);
    case "percent":
      return unique(ev.percent);
  }
}

/** How far a stated value may be from its source and still count as the same number. */
function tolerance(unit: Unit, claim: number, source: number): number {
  const big = Math.max(Math.abs(claim), Math.abs(source));
  switch (unit) {
    case "minutes":
      return Math.max(2, 0.15 * big);
    case "meters":
      return Math.max(100, 0.15 * big);
    case "clock":
      // "Around 1 pm" for 12:52 is rounding, not invention.
      return claim % 30 === 0 ? 10 : 5;
    case "money":
      return Math.max(0.5, 0.05 * big);
    case "percent":
      return 1;
  }
}

function distance(unit: Unit, a: number, b: number) {
  if (unit !== "clock") return Math.abs(a - b);
  const d = (((a - b) % 1440) + 1440) % 1440;
  return Math.min(d, 1440 - d);
}

function matches(unit: Unit, value: number, max: number | undefined, pool: number[]) {
  return pool.some((src) => {
    if (max !== undefined && src >= value && src <= max) return true;
    const near = Math.min(distance(unit, value, src), distance(unit, max ?? value, src));
    return near <= tolerance(unit, value, src);
  });
}

export interface GroundingResult {
  quantities: Quantity[];
  ungrounded: Quantity[];
}

/** Checks every number in the reply against the evidence. */
export function checkGrounding(reply: string, ev: Evidence): GroundingResult {
  const quantities = extractQuantities(reply);
  const pools = new Map<Unit, number[]>();
  const pool = (unit: Unit) => {
    if (!pools.has(unit)) pools.set(unit, candidates(ev, unit));
    return pools.get(unit)!;
  };
  const ungrounded = quantities.filter(
    (q) =>
      !matches(q.unit, q.value, q.max, pool(q.unit)) &&
      !(q.alt && matches(q.alt.unit, q.alt.value, undefined, pool(q.alt.unit))),
  );
  return { quantities, ungrounded };
}
