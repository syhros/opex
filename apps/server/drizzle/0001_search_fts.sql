-- Typo-tolerant search index (FTS5 trigram tokenizer). Maintained by app code
-- (services/search-index.ts) whenever item/person metadata changes.
CREATE VIRTUAL TABLE IF NOT EXISTS `search_fts` USING fts5(
  `kind` UNINDEXED,
  `ref_id` UNINDEXED,
  `title`,
  `alt`,
  `people`,
  `genres`,
  tokenize = 'trigram remove_diacritics 1'
);
