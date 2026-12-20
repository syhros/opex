-- A "previously on" before the intro, with its own Skip (D9).
ALTER TABLE `media_files` ADD `recap` text;
--> statement-breakpoint
-- Look again, from the prints already stored, at episodes whose found intro starts at the very
-- top: that's where a recap sits. Hand-set, chapter and template intros are left alone.
UPDATE media_files SET intro_checked_at = NULL
 WHERE json_extract(intro, '$.start') < 5 AND json_extract(intro, '$.source') NOT IN ('chapter', 'manual', 'template');
