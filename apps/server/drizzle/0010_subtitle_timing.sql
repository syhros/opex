-- Subtitle timing per file and subtitle source (delay and frame-rate speed), shared by every
-- viewer and device. Keyed by the subtitle file's name or the embedded track's index, which
-- survive a re-probe (stream ids don't).
CREATE TABLE `subtitle_timing` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`file_id` integer NOT NULL,
	`sub_key` text NOT NULL,
	`offset_s` real DEFAULT 0 NOT NULL,
	`speed` real DEFAULT 1 NOT NULL,
	`sub_fps` real,
	`source` text DEFAULT 'manual' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subtitle_timing_key_idx` ON `subtitle_timing` (`file_id`,`sub_key`);
