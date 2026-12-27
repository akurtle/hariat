import type { LatLng } from "@hariat/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { driveAt, startDrive, stepDrive, type Drive } from "./drive";

export interface SimulatedDrive {
  /** Stands in for the device's position while driving; null when off. */
  position: LatLng | null;
  start: (path: LatLng[]) => void;
  stop: () => void;
  /** Turns off the route, to show trip mode finding a new one. */
  leaveRoute: () => void;
}

/** Demo tools only: pretends to drive the route, one step a second. */
export function useSimulatedDrive(route: LatLng[] | null): SimulatedDrive {
  const [drive, setDrive] = useState<Drive | null>(null);

  // A new route starts from where the drive is: carry on along that one.
  const [seen, setSeen] = useState(route);
  if (route !== seen) {
    setSeen(route);
    if (drive && route && route.length > 1) setDrive(startDrive(route));
  }

  const driving = drive !== null;
  useEffect(() => {
    if (!driving) return;
    const timer = setInterval(() => setDrive((d) => d && stepDrive(d)), 1_000);
    return () => clearInterval(timer);
  }, [driving]);

  const start = useCallback((path: LatLng[]) => setDrive(startDrive(path)), []);
  const stop = useCallback(() => setDrive(null), []);
  const leaveRoute = useCallback(() => setDrive((d) => d && { ...d, leaving: true }), []);
  const position = useMemo(() => (drive ? driveAt(drive) : null), [drive]);
  return { position, start, stop, leaveRoute };
}
