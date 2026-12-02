-- An age-rating limit per user (Settings → Users): null = none.
ALTER TABLE `users` ADD `max_age` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `hide_unrated` integer DEFAULT 0 NOT NULL;
