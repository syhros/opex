-- Stored audio fingerprints and frame hashes of each episode's start and end, so intro and
-- credits detection (and manual "find this in the other episodes") never re-read the media.
CREATE TABLE `episode_prints` (
	`file_id` integer NOT NULL,
	`part` text NOT NULL,
	`start_s` real NOT NULL,
	`audio` blob,
	`video` blob,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`file_id`, `part`),
	FOREIGN KEY (`file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
