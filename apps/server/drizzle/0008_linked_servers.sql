-- Linked servers. Sharing: one-time invites, and one link per friend's server (hashed token).
-- Watching: the friend's servers this server can browse (their token, kept server-side).
CREATE TABLE `share_invites` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`sharer_name` text NOT NULL,
	`library_ids` text NOT NULL,
	`code_hash` text NOT NULL,
	`created_by` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_invites_code_hash_unique` ON `share_invites` (`code_hash`);--> statement-breakpoint
CREATE TABLE `federation_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`remote_name` text,
	`library_ids` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`last_seen_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `federation_links_token_hash_unique` ON `federation_links` (`token_hash`);--> statement-breakpoint
CREATE TABLE `remote_servers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`token` text NOT NULL,
	`libraries` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`last_seen_at` text,
	`last_error` text
);
--> statement-breakpoint
ALTER TABLE `users` ADD `remote_link_id` integer REFERENCES federation_links(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `users` ADD `remote_user_key` text;--> statement-breakpoint
ALTER TABLE `users` ADD `display_name` text;--> statement-breakpoint
CREATE UNIQUE INDEX `users_remote_idx` ON `users` (`remote_link_id`,`remote_user_key`);
