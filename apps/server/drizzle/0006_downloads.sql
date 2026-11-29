-- Releases sent to qBittorrent from opex: what they are for (a TMDB film or show, maybe one
-- season or episode), the torrent, and where its files go in the library.
CREATE TABLE `downloads` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer REFERENCES users(id) ON DELETE set null,
	`kind` text NOT NULL,
	`tmdb_id` integer NOT NULL,
	`title` text NOT NULL,
	`year` integer,
	`season` integer,
	`episode` integer,
	`release_title` text NOT NULL,
	`indexer` text,
	`size` integer DEFAULT 0 NOT NULL,
	`hash` text NOT NULL,
	`state` text DEFAULT 'adding' NOT NULL,
	`progress` real DEFAULT 0 NOT NULL,
	`target_path` text,
	`placed` integer DEFAULT false NOT NULL,
	`files` text,
	`error` text,
	`added_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`completed_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `downloads_hash_unique` ON `downloads` (`hash`);
