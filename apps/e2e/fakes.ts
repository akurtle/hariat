/**
 * Stand-ins for every outside service, on one local port: Claude, Photon and Google Routes.
 * SYNTHETIC: made-up places at made-up spots, straight roads at 40 km/h, and a scripted model
 * that reads the real tool results. Everything between them and the browser is the real app.
 */
import { createServer } from "node:http";
import {
  draftPlan,
  geocode,
  message,
  refOf,
  route,
  saveTrip,
  slot,
  text,
  toolUse,
  type Block,
  type Msg,
} from "../api/eval/script";
import { FAKES_PORT } from "./ports";
import { PLACES } from "./places";

// ---------------------------------------------------------------- Photon

function photon(query: string) {
  const q = query.toLowerCase();
  const hits = PLACES.filter((p) => p.name.toLowerCase().includes(q));
  return {
    features: hits.map((p) => ({
      geometry: { coordinates: [p.lng, p.lat] },
      properties: {
        osm_type: "N",
        osm_id: PLACES.indexOf(p) + 1,
        name: p.name,
        street: p.street,
        city: "St. John's",
      },
    })),
  };
}

// ---------------------------------------------------------------- Google Routes

type Point = { lat: number; lng: number };
interface Waypoint {
  location: { latLng: { latitude: number; longitude: number } };
  via?: boolean;
}

/** Google's encoded polyline format. */
function encode(points: Point[]): string {
  const signed = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let out = "";
    for (; n >= 32; n >>= 5) out += String.fromCharCode((32 | (n & 31)) + 63);
    return out + String.fromCharCode(n + 63);
  };
  let [lat, lng] = [0, 0];
  return points
    .map((p) => {
      const [y, x] = [Math.round(p.lat * 1e5), Math.round(p.lng * 1e5)];
      const s = signed(y - lat) + signed(x - lng);
      [lat, lng] = [y, x];
      return s;
    })
    .join("");
}

const meters = (a: Point, b: Point) =>
  Math.hypot((b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * 111_195;

function routes(body: { origin: Waypoint; intermediates?: Waypoint[]; destination: Waypoint }) {
  const at = ({ location: { latLng } }: Waypoint) => ({
    lat: latLng.latitude,
    lng: latLng.longitude,
  });
  const points = [body.origin, ...(body.intermediates ?? []), body.destination];
  const legs: Point[][] = [[at(points[0]!)]];
  points.slice(1).forEach((p, i) => {
    legs.at(-1)!.push(at(p));
    if (!p.via && i < points.length - 2) legs.push([at(p)]);
  });
  const measured = legs.map((leg) => {
    const distanceMeters = Math.round(leg.slice(1).reduce((n, p, i) => n + meters(leg[i]!, p), 0));
    const duration = `${Math.round(distanceMeters / (40 / 3.6))}s`;
    return { distanceMeters, duration, staticDuration: duration };
  });
  const total = (f: (l: (typeof measured)[number]) => number) =>
    measured.reduce((n, l) => n + f(l), 0);
  const seconds = `${total((l) => parseInt(l.duration, 10))}s`;
  return {
    routes: [
      {
        distanceMeters: total((l) => l.distanceMeters),
        duration: seconds,
        staticDuration: seconds,
        legs: measured,
        polyline: { encodedPolyline: encode(points.map(at)) },
      },
    ],
  };
}

// ---------------------------------------------------------------- Claude

const ask = (question: string, option_refs: string[], offer_location: boolean) =>
  toolUse("ask_clarification", { question, option_refs, offer_location });
const here = slot("s1", "origin", "here");
const to = (query: string) => slot("s2", "destination", "named", query);
const trip = (title: string, stop_refs: string[]) =>
  toolUse("save_trip", { title, stop_refs, mode: "drive", note: "Here's your trip." });

/** What to answer to each message, one list of calls per model call in the turn. */
const SCRIPTS: [RegExp, ((m: Msg[]) => Block[])[]][] = [
  [
    /^take me to the mall/i,
    [
      () => [draftPlan([here, to("mall")]), geocode("s2", "mall")],
      (m) => [ask("Which mall?", [refOf(m, "Avalon Mall"), refOf(m, "Village Mall")], false)],
    ],
  ],
  [
    /^avalon mall/i,
    [
      () => [draftPlan([here, to("Avalon Mall")]), geocode("s2", "Avalon Mall")],
      (m) => [route(["here", refOf(m, "Avalon Mall")])],
      (m) => [trip("To Avalon Mall", ["here", refOf(m, "Avalon Mall")])],
    ],
  ],
  [
    /^is avalon mall quiet/i,
    [
      () => [draftPlan([here, to("Avalon Mall")]), geocode("s2", "Avalon Mall")],
      // Cites the note only if the app sent it with the search result.
      (m) => [
        text(
          JSON.stringify(m).includes("Quiet before noon")
            ? "Your note says it's quiet before noon [n1]."
            : "You have no note on it.",
        ),
      ],
    ],
  ],
  [/^take me to signal hill/i, [() => [ask("Where are you starting from?", [], true)]]],
  [
    /^from the rooms/i,
    [
      () => [
        draftPlan([slot("s1", "origin", "named", "The Rooms"), to("Signal Hill")]),
        geocode("s1", "The Rooms"),
        geocode("s2", "Signal Hill"),
      ],
      (m) => [route([refOf(m, "The Rooms"), refOf(m, "Signal Hill")])],
      (m) => [saveTrip([refOf(m, "The Rooms"), refOf(m, "Signal Hill")], "drive", "All set.")],
    ],
  ],
  [
    /^i always avoid tolls/i,
    [
      () => [toolUse("offer_preference", { preference: "avoid_tolls:true" })],
      () => [text("I can keep that for every trip. Where to?")],
    ],
  ],
];

/** Null: never answer, like a model that's down. */
function claude({ messages }: { messages: Msg[] }) {
  const said = (m: Msg) =>
    m.role === "user" && typeof m.content === "string" ? m.content : undefined;
  const start = messages.findLastIndex((m) => said(m) !== undefined);
  // The app puts its own notes in brackets before what the traveller typed.
  const typed = said(messages[start]!)!.split("]\n\n").at(-1)!;
  const step = messages.slice(start).filter((m) => m.role === "assistant").length;
  const script = SCRIPTS.find(([re]) => re.test(typed))?.[1];
  if (!script) return null;
  return message(script[step]?.(messages) ?? [text("That's all I have.")]);
}

// ---------------------------------------------------------------- the server

createServer((req, res) => {
  let raw = "";
  req.on("data", (c: Buffer) => (raw += c.toString()));
  req.on("end", () => {
    const url = new URL(req.url ?? "/", "http://fakes");
    const answer = () => {
      if (url.pathname === "/health") return { ok: true };
      if (url.pathname === "/photon") return photon(url.searchParams.get("q") ?? "");
      if (url.pathname === "/routes") return routes(JSON.parse(raw));
      if (url.pathname === "/v1/messages") return claude(JSON.parse(raw));
      return undefined;
    };
    const body = answer();
    if (body === null) return; // hangs until the caller gives up
    res.statusCode = body ? 200 : 404;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(body ?? { error: `no stand-in for ${url.pathname}` }));
  });
}).listen(FAKES_PORT, "127.0.0.1");
