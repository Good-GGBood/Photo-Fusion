ALTER TABLE `local_asset` ADD `added_at` integer;
--> statement-breakpoint
CREATE INDEX `idx_local_asset_added` ON `local_asset` (coalesce(`added_at`, `created_at`), `id`);
--> statement-breakpoint
CREATE INDEX `idx_remote_photo_added` ON `remote_photo` (`added_on`, `id`) WHERE hidden = 0 AND in_trashcan = 0 AND removed = 0;
