import {
  DisruptionGeometry,
  DisruptionKind,
  DisruptionSeverity,
  DisruptionSource,
  type SimDisruptionRequest,
} from "@hariat/shared";
import { and, desc, eq, gt, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { disruptions } from "../db/schema";

const ActiveDisruption = z.object({
  id: z.string(),
  kind: DisruptionKind,
  severity: DisruptionSeverity,
  source: DisruptionSource,
  description: z.string().nullable(),
  geometry: DisruptionGeometry,
  activeFrom: z.date(),
  activeTo: z.date().nullable(),
});
export type ActiveDisruption = z.infer<typeof ActiveDisruption>;

export interface DisruptionStore {
  /** Everything in force now or starting within the next day. */
  current(now: Date): Promise<ActiveDisruption[]>;
  addSimulated(d: Omit<SimDisruptionRequest, "minutes"> & { minutes: number }): Promise<string>;
  /** Deletes the simulated ones; how many there were. */
  clearSimulated(): Promise<number>;
}

const DAY_MS = 86_400_000;
/** Newest first past this many, so a flood of records can't slow every refresh down. */
const MAX_ROWS = 500;

export function createDbDisruptionStore(db: Db): DisruptionStore {
  return {
    async current(now) {
      const rows = await db
        .select()
        .from(disruptions)
        .where(
          and(
            lt(disruptions.activeFrom, new Date(now.getTime() + DAY_MS)),
            or(isNull(disruptions.activeTo), gt(disruptions.activeTo, now)),
          ),
        )
        .orderBy(desc(disruptions.createdAt))
        .limit(MAX_ROWS);
      // The geometry is JSON: a bad row is skipped, not thrown.
      return rows.flatMap((r) => {
        const d = ActiveDisruption.safeParse(r);
        return d.success ? [d.data] : [];
      });
    },

    async addSimulated({ minutes, kind, severity, description, geometry }) {
      const [row] = await db
        .insert(disruptions)
        .values({
          kind,
          severity,
          geometry,
          description: description ?? null,
          source: "SIMULATED",
          activeTo: new Date(Date.now() + minutes * 60_000),
        })
        .returning({ id: disruptions.id });
      return row!.id;
    },

    async clearSimulated() {
      const gone = await db
        .delete(disruptions)
        .where(eq(disruptions.source, "SIMULATED"))
        .returning({ id: disruptions.id });
      return gone.length;
    },
  };
}
