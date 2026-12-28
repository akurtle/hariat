// `pnpm eta:fit`: fits the ETA prototype on simulated trips and writes its parameters.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { coverage, FIT, HELD_OUT } from "./calibrate";
import { fitParams, simulateTrips } from "./simulate";

const params = fitParams(simulateTrips(FIT.trips, FIT.seed));
const out = new URL("../../../../packages/shared/src/eta/params.ts", import.meta.url);
writeFileSync(
  fileURLToPath(out),
  `// Written by \`pnpm eta:fit\` from ${FIT.trips} SIMULATED trips, seed "${FIT.seed}". Don't edit.
import type { EtaParams } from "./forecast";

export const ETA_PARAMS: EtaParams = {
  leg: {
${Object.entries(params.leg)
  .map(
    ([bucket, levels]) =>
      `    ${bucket}: { ${Object.entries(levels)
        .map(([level, s]) => `${level}: ${s}`)
        .join(", ")} },`,
  )
  .join("\n")}
  },
  trip: ${params.trip},
  visit: ${params.visit},
};
`,
);
const c = coverage(simulateTrips(HELD_OUT.trips, HELD_OUT.seed), params);
console.log(JSON.stringify(params));
console.log(
  `held out: ${(c.inside * 100).toFixed(1)}% inside p10-p90, ${(c.early * 100).toFixed(1)}% before (simulated)`,
);
