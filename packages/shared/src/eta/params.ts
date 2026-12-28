// Written by `pnpm eta:fit` from 20000 SIMULATED trips, seed "eta-fit-1". Don't edit.
import type { EtaParams } from "./forecast";

export const ETA_PARAMS: EtaParams = {
  leg: {
    rush: { light: 0.144, moderate: 0.173, heavy: 0.215 },
    day: { light: 0.101, moderate: 0.127, heavy: 0.215 },
    night: { light: 0.061, moderate: 0.145, heavy: 0.215 },
  },
  trip: 0.052,
  visit: 0.401,
};
