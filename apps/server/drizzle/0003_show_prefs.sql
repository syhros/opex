-- Per-user, per-series subtitle choice (overrides the user's default for that show's episodes).
CREATE TABLE `show_prefs` (
	`user_id` integer NOT NULL,
	`show_id` integer NOT NULL,
	`subtitle_mode` text NOT NULL,
	`subtitle_language` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`user_id`, `show_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`show_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade
);
