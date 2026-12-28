import { ROUTE_LIMITS, type Place } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import {
  canAddStop,
  canStart,
  chosenPlaces,
  devicePlace,
  emptyForm,
  formPins,
  formReducer,
  missingHint,
  stopLabel,
  toRouteRequest,
  type DirectionsForm,
  type FormAction,
} from "./stops";

const place = (id: string, lat = 47.5, lng = -52.7): Place => ({
  id,
  name: `Place ${id}`,
  address: "",
  lat,
  lng,
});

const run = (form: DirectionsForm, ...actions: FormAction[]) => actions.reduce(formReducer, form);
const ids = (form: DirectionsForm) => form.stops.map((s) => s.id);

describe("directions form", () => {
  it("starts with an empty From and To", () => {
    const form = emptyForm();
    expect(form.stops).toHaveLength(2);
    expect(form.stops.every((s) => s.text === "" && s.place === null)).toBe(true);
    expect(toRouteRequest(form)).toBeNull();
  });

  it("can start with an empty From (from here), but not with a place left unpicked", () => {
    const f0 = emptyForm();
    const [from, to] = ids(f0);
    expect(canStart(f0)).toBe(false);
    const form = run(f0, { type: "choose", id: to!, place: place("b") });
    expect(canStart(form)).toBe(true);
    expect(canStart(run(form, { type: "type", id: from!, text: "the ro" }))).toBe(false);
  });

  it("routes only once every field has a chosen place, in order", () => {
    const f0 = emptyForm();
    const [from, to] = ids(f0);
    const form = run(
      f0,
      { type: "choose", id: from!, place: place("a", 47.1, -52.1) },
      { type: "choose", id: to!, place: place("b", 47.2, -52.2) },
      { type: "mode", mode: "walk" },
    );
    expect(toRouteRequest(form)).toEqual({
      stops: [
        { lat: 47.1, lng: -52.1 },
        { lat: 47.2, lng: -52.2 },
      ],
      mode: "walk",
    });
  });

  it("never routes typed text: editing a chosen place un-chooses it", () => {
    const f0 = emptyForm();
    const [from, to] = ids(f0);
    const form = run(
      f0,
      { type: "choose", id: from!, place: place("a") },
      { type: "choose", id: to!, place: place("b") },
      { type: "type", id: to!, text: "Place b and more" },
    );
    expect(form.stops[1]!.place).toBeNull();
    expect(toRouteRequest(form)).toBeNull();
    expect(missingHint(form)).toBe("Pick a place from the list for To.");
  });

  it("adds stops just before To, up to the routing limit", () => {
    let form = emptyForm();
    const [, to] = ids(form);
    form = run(form, { type: "add" });
    expect(form.stops).toHaveLength(3);
    expect(form.stops[2]!.id).toBe(to);
    expect(stopLabel(1, 3)).toBe("Stop 1");

    while (canAddStop(form)) form = run(form, { type: "add" });
    expect(form.stops).toHaveLength(ROUTE_LIMITS.stopsMax);
    expect(run(form, { type: "add" })).toBe(form);
  });

  it("never drops below a From and a To", () => {
    const form = emptyForm();
    expect(run(form, { type: "remove", id: form.stops[0]!.id })).toBe(form);
    const three = run(form, { type: "add" });
    expect(run(three, { type: "remove", id: three.stops[1]!.id }).stops).toHaveLength(2);
  });

  it("reverses the trip", () => {
    const form = run(emptyForm(), { type: "add" });
    expect(ids(run(form, { type: "reverse" }))).toEqual([...ids(form)].reverse());
  });

  it("bumps the revision on every change, so stale route answers can be dropped", () => {
    const f0 = emptyForm();
    const f1 = run(f0, { type: "type", id: f0.stops[0]!.id, text: "x" });
    const f2 = run(f1, { type: "mode", mode: "bicycle" });
    expect(f1.revision).toBeGreaterThan(f0.revision);
    expect(f2.revision).toBeGreaterThan(f1.revision);
    expect(run(f2, { type: "mode", mode: "bicycle" })).toBe(f2);
  });

  it("reset keeps the travel mode", () => {
    const form = run(emptyForm(), { type: "mode", mode: "walk" }, { type: "reset" });
    expect(form.mode).toBe("walk");
    expect(chosenPlaces(form)).toEqual([]);
  });

  it("explains what's missing", () => {
    const f0 = emptyForm();
    expect(missingHint(f0)).toBe("Choose where you're starting from.");
    const f1 = run(f0, {
      type: "choose",
      id: f0.stops[0]!.id,
      place: devicePlace({ lat: 1, lng: 2 }),
    });
    expect(missingHint(f1)).toBe("Choose where you're going.");
    expect(chosenPlaces(f1).map((p) => p.name)).toEqual(["Your location"]);
  });

  it("letters pins by field, so a skipped field keeps its letter", () => {
    const f0 = run(emptyForm(), { type: "add" });
    const [from, , to] = ids(f0);
    const form = run(
      f0,
      { type: "choose", id: from!, place: place("a") },
      { type: "choose", id: to!, place: place("c") },
    );
    expect(formPins(form).map((p) => [p.letter, p.place.id])).toEqual([
      ["A", "a"],
      ["C", "c"],
    ]);
  });

  it("prefill keeps From and adds the asked-for places as typed text to pick from", () => {
    const f0 = emptyForm();
    const from = run(f0, { type: "choose", id: f0.stops[0]!.id, place: place("a") });
    const form = run(from, { type: "prefill", texts: ["Signal Hill", "Quidi Vidi"] });
    expect(form.stops.map((s) => [s.text, s.place?.id ?? null])).toEqual([
      ["Place a", "a"],
      ["Signal Hill", null],
      ["Quidi Vidi", null],
    ]);
    // Typed text alone is never routed: the user still picks each place.
    expect(toRouteRequest(form)).toBeNull();
    expect(run(form, { type: "prefill", texts: [] })).toBe(form);
  });
});
