import { z } from "zod";
import { PigPhoto } from "./common";

const Revision = z.string().regex(/^[a-f0-9]{64}$/);
export const FusionSmartRule = z.object({
  field: z.string(),
  operator: z.string(),
  value: z.json(),
  value_label: z.string().nullable(),
});
export type FusionSmartRule = z.infer<typeof FusionSmartRule>;
const Definition = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  description: z.string(),
  match: z.enum(["all", "any"]),
  rule_count: z.number().int().min(0).max(20),
  definition_revision: Revision,
  library_name: z.string(),
});
export const FusionSmartAlbumSummary = Definition.extend({
  photo_count: z.number().int().nonnegative().nullable(),
  error: z.string().min(1).nullable(),
  cover_photos: z.array(PigPhoto).max(4),
}).refine(
  (value) =>
    value.error === null
      ? value.photo_count !== null
      : value.photo_count === null,
  "Rule statistics and error state disagree",
);
export type FusionSmartAlbumSummary = z.infer<typeof FusionSmartAlbumSummary>;
export const FusionSmartAlbumsPage = z
  .object({
    results: z.array(FusionSmartAlbumSummary).max(10),
    count: z.number().int().nonnegative(),
    next_cursor: z.string().max(4096).nullable(),
    evaluated_at: z.number().int().positive(),
  })
  .refine(
    (value) =>
      new Set(value.results.map((album) => album.id)).size ===
      value.results.length,
    "Duplicate smart album ids",
  );
export type FusionSmartAlbumsPage = z.infer<typeof FusionSmartAlbumsPage>;
export const FusionSmartAlbumDefinition = Definition.extend({
  rules: z.array(FusionSmartRule).max(20),
});
export type FusionSmartAlbumDefinition = z.infer<
  typeof FusionSmartAlbumDefinition
>;
export const FusionSmartPhotosPage = z
  .object({
    album: FusionSmartAlbumDefinition,
    results: z.array(PigPhoto).max(1000),
    photo_count: z.number().int().nonnegative(),
    next_cursor: z.string().max(4096).nullable(),
    evaluated_at: z.number().int().positive(),
  })
  .refine(
    (value) =>
      value.album.rule_count > 0 &&
      value.album.rules.length === value.album.rule_count,
    "Incomplete rule definition",
  )
  .refine(
    (value) =>
      value.photo_count >= value.results.length &&
      new Set(value.results.map((photo) => photo.id)).size ===
        value.results.length,
    "Invalid smart album photo page",
  );
export type FusionSmartPhotosPage = z.infer<typeof FusionSmartPhotosPage>;
