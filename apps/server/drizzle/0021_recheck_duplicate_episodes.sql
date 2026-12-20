-- Intro and credits detection compared an episode with another copy of itself when a season
-- held two releases of an episode (a Blu-ray and a WEB-DL), which put the credits at the top of
-- the tail (about 4 minutes early on Tulsa King). Check those seasons again: their prints are
-- stored, so this is quick. Intros and credits set by hand or from chapters are kept.
UPDATE `media_files` SET `intro_checked_at` = NULL
WHERE `missing_since` IS NULL
  AND `item_id` IN (
    SELECT e.`id` FROM `items` e WHERE e.`kind` = 'episode' AND e.`parent_id` IN (
      SELECT d.`parent_id` FROM `items` d JOIN `media_files` f ON f.`item_id` = d.`id`
      WHERE d.`kind` = 'episode' AND f.`missing_since` IS NULL
      GROUP BY d.`id` HAVING count(*) > 1
    )
  );
