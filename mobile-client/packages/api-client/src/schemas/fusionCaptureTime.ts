import { z } from "zod";

/** Computer-local wall clock, with a UTC instant for ordering. */
export const FusionCaptureTime = z.object({
  epoch_ms: z.number().int().nullable(),
  wall_clock: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/).nullable(),
  utc_offset: z.string().regex(/^[+-]\d{2}:\d{2}$/).nullable(),
  manual: z.boolean(),
  source_epoch_ms: z.number().int().nullable(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  catalog_revision: z.string().regex(/^\d+$/).optional(),
});
export type FusionCaptureTime = z.infer<typeof FusionCaptureTime>;
const Identity = z.object({
  operation_id: z.string().regex(/^[A-Za-z0-9_.:-]{20,128}$/),
  base_revision: FusionCaptureTime.shape.revision,
});
export const FusionCaptureTimeChange = z.discriminatedUnion("action", [
  Identity.extend({
    action: z.literal("set"),
    wall_clock: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/),
    utc_offset: z.string().regex(/^[+-]\d{2}:\d{2}$/).optional(),
  }).strict(),
  Identity.extend({ action: z.literal("reset") }).strict(),
]);
export type FusionCaptureTimeChange = z.infer<typeof FusionCaptureTimeChange>;
