-- Credits detection now joins picture matches each neighbour shares a few seconds apart (shows
-- with a new song over every episode's credits). Check again the episodes that have no credits
-- yet: their prints are stored, so this is quick. Intros and credits set by hand or from
-- chapters are kept by the check itself.
UPDATE `media_files` SET `intro_checked_at` = NULL
WHERE `missing_since` IS NULL
  AND `credits` IS NULL
  AND `intro_checked_at` IS NOT NULL
  AND `item_id` IN (SELECT `id` FROM `items` WHERE `kind` = 'episode');
