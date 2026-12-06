-- Watchlist entries for friends' titles: the friend's item id and a copy of its card.
CREATE TABLE `remote_watchlist` (
	`user_id` integer NOT NULL,
	`server_id` integer NOT NULL,
	`item_id` integer NOT NULL,
	`summary` text NOT NULL,
	`added_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`user_id`, `server_id`, `item_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`server_id`) REFERENCES `remote_servers`(`id`) ON UPDATE no action ON DELETE cascade
);
