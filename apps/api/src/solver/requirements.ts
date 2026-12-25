import type { EvConnector, FuelType, TripConstraints } from "@hariat/shared";
import type { PlaceRequirement } from "./solve";

/**
 * Facts a place has to have, from the plan's constraints: wheelchair-accessible
 * parking, a fuel, an EV plug. Each says where it applies and how to read a place's
 * data: true, false, or undefined when the provider didn't say. The solver, the
 * card's checks and the relax options all work from this list (DECISIONS 36).
 */

export const FUEL_LABEL: Record<FuelType, string> = {
  regular: "regular gas",
  midgrade: "mid-grade gas",
  premium: "premium gas",
  diesel: "diesel",
  e85: "E85",
  lpg: "propane (LPG)",
};

export const PLUG_LABEL: Record<EvConnector, string> = {
  ccs1: "CCS1",
  ccs2: "CCS2",
  chademo: "CHAdeMO",
  j1772: "J1772",
  type_2: "Type 2",
  nacs: "NACS (Tesla)",
};

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function requirementsOf(c: TripConstraints): PlaceRequirement[] {
  const out: PlaceRequirement[] = [];
  if (c.wheelchair_parking !== "ignore") {
    out.push({
      id: "wheelchair_parking",
      strength: c.wheelchair_parking,
      label: "Wheelchair-accessible parking",
      noun: "wheelchair-accessible parking",
      // Everywhere they get out: the stops and the destination.
      appliesTo: (stop) => stop.role !== "origin",
      has: (p) => p.wheelchairParking,
      relax: {
        label: "Go even without accessible parking",
        message: "It's fine if a place has no wheelchair-accessible parking; plan it anyway.",
      },
    });
  }
  if (c.fuel_type) {
    const fuel = c.fuel_type.type;
    const name = FUEL_LABEL[fuel];
    out.push({
      id: "fuel_type",
      strength: c.fuel_type.strength,
      label: `Sells ${name}`,
      noun: name,
      appliesTo: (stop) => stop.role === "stop" && stop.kind === "fuel",
      has: (p) => p.fuelTypes?.includes(fuel),
      relax: {
        label: "Any fuel station",
        message: `Any fuel station is fine, even one without ${name}.`,
      },
    });
  }
  if (c.ev_connector) {
    const plug = c.ev_connector.type;
    const name = `${PLUG_LABEL[plug]} charging`;
    out.push({
      id: "ev_connector",
      strength: c.ev_connector.strength,
      label: cap(name),
      noun: name,
      appliesTo: (stop) => stop.role === "stop" && stop.kind === "ev_charging",
      has: (p) => p.evConnectors?.includes(plug),
      relax: {
        label: "Any charger",
        message: `Any charging station is fine, even one without ${name}.`,
      },
    });
  }
  return out;
}
