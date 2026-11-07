/** Native Photo Fusion identities and atomic tag selections. */
import { z } from "zod";

const Identity = z.string().regex(/^[a-f0-9]{32}$/);
const Revision = z.string().regex(/^(0|[1-9]\d*)$/);
const Name = z.string().trim().min(1).max(150);
export const FusionTagIdentity = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  name: z.string().min(1),
  incarnation: Identity,
});
export type FusionTagIdentity = z.infer<typeof FusionTagIdentity>;
export const FusionTagSelection = z.union([
  FusionTagIdentity.strict(),
  z.object({ name: Name }).strict(),
]);
export type FusionTagSelection = z.infer<typeof FusionTagSelection>;
export const FusionPhotoTags = z.object({
  photo_id: z.uuid(),
  incarnation: Identity,
  revision: Revision,
  tags: z.array(FusionTagIdentity).max(1000),
});
export type FusionPhotoTags = z.infer<typeof FusionPhotoTags>;
export const FusionPhotoTagsChange = z.object({
  operation_id: z.string().regex(/^[A-Za-z0-9_.:-]{20,128}$/),
  photo_id: z.uuid(),
  incarnation: Identity,
  base_revision: Revision,
  base: z.array(FusionTagIdentity).max(1000),
  tags: z.array(FusionTagSelection).max(1000),
});
export type FusionPhotoTagsChange = z.infer<typeof FusionPhotoTagsChange>;
export const FusionTagChoices = z.object({
  results: z
    .array(
      FusionTagIdentity.extend({
        group_name: z.string(),
        photo_count: z.number().int().nonnegative(),
      }),
    )
    .max(100),
  next_cursor: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .nullable(),
});
export type FusionTagChoices = z.infer<typeof FusionTagChoices>;
export const FusionPhotoTagsConflict = z.object({
  base: FusionPhotoTags,
  current: FusionPhotoTags,
  requested: z.array(FusionTagSelection).max(1000),
});
export type FusionPhotoTagsConflict = z.infer<typeof FusionPhotoTagsConflict>;
