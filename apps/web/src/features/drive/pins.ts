import { pinLetter, stopColor, type Pin } from "@/features/places/pins";
import type { DriveSource } from "./useDrive";

/** A, B, C… for the stops of a drive, in the same colours as everywhere else. */
export function drivePins(source: DriveSource): Pin[] {
  return source.stops.map((s, i) => ({
    key: `drive:${source.key}:${i}`,
    letter: pinLetter(i),
    color: stopColor(i),
    groupIndex: i,
    place: { id: `${source.key}:${i}`, name: s.name, address: "", lat: s.lat, lng: s.lng },
  }));
}
