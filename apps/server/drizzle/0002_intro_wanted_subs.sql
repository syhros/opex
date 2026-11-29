-- Intro markers (skip intro), TMDB watchlist entries for titles not in a library,
-- and the OpenSubtitles search log (so bulk downloads don't search the same file twice).
ALTER TABLE `media_files` ADD `intro` text;
--> statement-breakpoint
ALTER TABLE `media_files` ADD `intro_checked_at` text;
--> statement-breakpoint
CREATE TABLE `wanted` (
	`user_id` integer NOT NULL,
	`kind` text NOT NULL,
	`tmdb_id` integer NOT NULL,
	`title` text NOT NULL,
	`year` integer,
	`poster_path` text,
	`overview` text,
	`added_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`user_id`, `kind`, `tmdb_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `subtitle_searches` (
	`file_id` integer NOT NULL,
	`language` text NOT NULL,
	`state` text NOT NULL,
	`detail` text,
	`checked_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`file_id`, `language`),
	FOREIGN KEY (`file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
