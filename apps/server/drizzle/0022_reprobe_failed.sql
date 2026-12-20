-- Files whose probe failed before opex explained probe errors in plain words ("a download that
-- hasn't finished", "permission denied") still show ffprobe's raw line. Read them once more:
-- the next scan queues every unchanged file left pending.
UPDATE media_files SET probe_state = 'pending', probe_error = NULL WHERE probe_state = 'failed' AND missing_since IS NULL;
