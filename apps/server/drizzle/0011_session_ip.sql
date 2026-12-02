-- Where each sign-in was last used from (Settings → Account → Signed-in devices).
ALTER TABLE `auth_sessions` ADD `ip` text;
