-- The opt-in "Check files" scan (D15): one row per checked video file.
CREATE TABLE `file_checks` (
	`file_id` integer PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`detail` text,
	`size` integer NOT NULL,
	`checked_at` text NOT NULL,
	FOREIGN KEY (`file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
