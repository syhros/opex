-- Playlist progress kept apart from the user's own watch state (watching a film on its own
-- doesn't move a playlist on, and a playlist's place survives re-watches), a logo for
-- playlists (shown over their background like a title's), and detected end-credits
-- markers per file (the credits start and any scenes during/after them).
CREATE TABLE `playlist_progress` (
	`playlist_id` integer NOT NULL,
	`item_id` integer NOT NULL,
	`position_s` real DEFAULT 0 NOT NULL,
	`duration_s` real,
	`watched` integer DEFAULT false NOT NULL,
	`last_played_at` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`playlist_id`, `item_id`),
	FOREIGN KEY (`playlist_id`) REFERENCES `playlists`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `playlists` ADD `logo_image_id` integer REFERENCES images(id);
--> statement-breakpoint
ALTER TABLE `media_files` ADD `credits` text;
--> statement-breakpoint
ALTER TABLE `media_files` ADD `credits_checked_at` text;
