import type { LatLng } from "@hariat/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { config } from "@/config/env";
import { addFix, still } from "./driving";

export interface Driving {
  /** Typing is locked: moving at driving speed, and nobody said they're a passenger. */
  locked: boolean;
  /** Unlocks typing until the car has stopped for a while. */
  imPassenger: () => void;
}

/**
 * The typing lock. It only knows the speed while a trip runs in the app: the position isn't
 * followed at any other time. A red light doesn't unlock it; config.voice.drivingHoldMs does.
 */
export function useDriving(position: LatLng | null, accuracyM: number | null): Driving {
  const motion = useRef(still);
  const [fastAt, setFastAt] = useState<number | null>(null);
  const [passenger, setPassenger] = useState(false);

  useEffect(() => {
    if (!position) {
      motion.current = still;
      return;
    }
    motion.current = addFix(motion.current, position, accuracyM, Date.now(), config.voice.motion);
    const { fastAt: at } = motion.current;
    if (at === null) return;
    // Set in a timer so it isn't state changing state within one render.
    const t = setTimeout(() => setFastAt(at), 0);
    return () => clearTimeout(t);
  }, [position, accuracyM]);

  const following = position !== null;
  useEffect(() => {
    if (fastAt === null) return;
    const left = following ? fastAt + config.voice.drivingHoldMs - Date.now() : 0;
    const t = setTimeout(
      () => {
        setFastAt(null);
        setPassenger(false);
        motion.current = { ...motion.current, fastAt: null };
      },
      Math.max(0, left),
    );
    return () => clearTimeout(t);
  }, [fastAt, following]);

  return {
    locked: fastAt !== null && !passenger,
    imPassenger: useCallback(() => setPassenger(true), []),
  };
}
