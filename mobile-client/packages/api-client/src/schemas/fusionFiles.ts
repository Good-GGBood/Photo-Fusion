/** Photo Fusion's authoritative file-job adapter, not a second photo catalog. */
import { z } from "zod";

const Folder = z.string().regex(/^pf-folder:[1-9]\d*$/);
const Unsigned = z.string().regex(/^\d+$/);
export const FusionFilePosition = z.object({
  name: z.string().min(1),
  folder: Folder,
  trashed: z.boolean(),
  incarnation: z.string().regex(/^[a-f0-9]{32}$/),
  stat: z.object({
    device: Unsigned,
    inode: Unsigned,
    size: Unsigned,
    mtime_ns: z.string().regex(/^-?\d+$/),
  }),
});
export type FusionFilePosition = z.infer<typeof FusionFilePosition>;
export const FusionFileSource = z.object({
  photo_id: z.uuid(),
  position: FusionFilePosition,
});
export type FusionFileSource = z.infer<typeof FusionFileSource>;
export const FusionFileFolderListing = z.object({
  path: Folder.nullable(),
  folders: z
    .array(
      z.object({ name: z.string(), path: Folder, has_subfolders: z.boolean() }),
    )
    .max(1000),
  truncated: z.boolean(),
});
export type FusionFileFolderListing = z.infer<typeof FusionFileFolderListing>;

const RequestBase = {
  operation_id: z.string().regex(/^[A-Za-z0-9_.:-]{20,128}$/),
  photo_id: z.uuid(),
  base: FusionFilePosition,
};
export const FusionFileRequest = z.discriminatedUnion("operation", [
  z.object({
    ...RequestBase,
    operation: z.literal("rename"),
    name: z.string().min(1).max(255),
  }),
  z.object({
    ...RequestBase,
    operation: z.literal("move"),
    target_folder: Folder,
    on_conflict: z.enum(["rename", "skip"]),
  }),
  z.object({
    ...RequestBase,
    operation: z.literal("delete"),
    permanent: z.literal(true),
  }),
]);
export type FusionFileRequest = z.infer<typeof FusionFileRequest>;
export const FusionFileTarget = z.object({
  name: z.string(),
  folder: Folder,
  trashed: z.boolean(),
});
export const FusionFilePreview = z.object({
  skipped: z.boolean(),
  unchanged: z.boolean(),
  position: FusionFileTarget.nullable(),
  resources: z.number().int().nonnegative(),
});
export type FusionFilePreview = z.infer<typeof FusionFilePreview>;
export const FusionFileJob = z
  .object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    operation_id: z.string(),
    operation: z.enum(["rename", "move", "delete"]),
    file_name: z.string(),
    state: z.enum([
      "queued",
      "prepared",
      "moving",
      "committed",
      "done",
      "failed",
      "cancelled",
      "needs_attention",
      "recovering",
    ]),
    finished: z.boolean(),
    result: z
      .object({
        position: FusionFileTarget.nullable().optional(),
        deleted: z.boolean().optional(),
        photo_id: z.uuid().optional(),
        resources: z.number().int().nonnegative().optional(),
        skipped: z.boolean().optional(),
        unchanged: z.boolean().optional(),
        warnings: z.array(z.string()).optional(),
      })
      .nullable(),
    error: z
      .object({
        code: z.string(),
        message: z.string(),
        status: z.number().int().optional(),
        recovery_message: z.string().optional(),
        context: z.unknown().optional(),
      })
      .nullable(),
  })
  .refine(
    (job) =>
      job.finished ===
      ["done", "failed", "cancelled", "needs_attention"].includes(job.state),
    { message: "Inconsistent file-job completion state" },
  );
export type FusionFileJob = z.infer<typeof FusionFileJob>;
export const FusionFileJobs = z.object({
  results: z.array(FusionFileJob).max(100),
});
export type FusionFileJobs = z.infer<typeof FusionFileJobs>;
