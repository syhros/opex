-- Shows: anime by TMDB (Animation and from Japan), and the admin's own say (null: go by TMDB).
ALTER TABLE `items` ADD `anime_auto` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `items` ADD `anime` integer;
