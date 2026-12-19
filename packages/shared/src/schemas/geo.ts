import { z } from "zod";

/**
 * A WGS84 coordinate. Only the server's maps adapter produces these: the model
 * never supplies raw coordinates (it references places by place_ref instead).
 */
export const LatLng = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  })
  .strict();
export type LatLng = z.infer<typeof LatLng>;
