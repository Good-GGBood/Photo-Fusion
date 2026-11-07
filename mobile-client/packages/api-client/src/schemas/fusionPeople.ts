import { z } from "zod";
import { PigPhoto } from "./common";
import { Person } from "./persons";

export const FusionPerson = Person.extend({
  fusion_revision: z.string().regex(/^[a-f0-9]{64}$/),
  fusion_library: z.string(),
});
export type FusionPerson = z.infer<typeof FusionPerson>;
export const FusionPersonPhotosPage = z.object({
  person: FusionPerson,
  results: z.array(PigPhoto).max(100),
  photo_count: z.number().int().nonnegative(),
  next_cursor: z.string().max(4096).nullable(),
  evaluated_at: z.number().int().positive(),
}).refine(value => value.photo_count >= value.results.length && new Set(value.results.map(photo => photo.id)).size === value.results.length, "Invalid person photo page");
export type FusionPersonPhotosPage = z.infer<typeof FusionPersonPhotosPage>;

/** Send the stamps displayed by the review UI, never refetch-and-overwrite. */
export type FusionPeopleReview = {
  fusion_operation_id?: string;
  fusion_preconditions?: {
    faces?: Record<string, string>;
    persons?: Record<string, string>;
  };
};
