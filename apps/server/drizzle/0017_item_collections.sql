-- The TMDB collection a film belongs to (0: checked, none), for "Up next" from one film to the next.
ALTER TABLE `items` ADD `collection_id` integer;
--> statement-breakpoint
ALTER TABLE `items` ADD `collection_name` text;
--> statement-breakpoint
CREATE INDEX `items_collection_idx` ON `items` (`collection_id`);
