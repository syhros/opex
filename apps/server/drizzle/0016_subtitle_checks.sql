-- Background timing checks of subtitle files: whether each one lines up with the speech, and if
-- not, the delay and speed that would fix it (offered in Needs attention, never applied unasked).
CREATE TABLE `subtitle_checks` (
	`file_id` integer NOT NULL,
	`sub_key` text NOT NULL,
	`state` text NOT NULL,
	`offset_s` real DEFAULT 0 NOT NULL,
	`speed` real DEFAULT 1 NOT NULL,
	`checked_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`file_id`, `sub_key`),
	FOREIGN KEY (`file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
