-- Per-user library access: a JSON array of library ids the user may see, or NULL for all.
ALTER TABLE `users` ADD `library_ids` text;
