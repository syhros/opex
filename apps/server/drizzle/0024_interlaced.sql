-- Whether a video is interlaced (ffprobe's field_order), so playback can deinterlace it.
ALTER TABLE `media_streams` ADD `interlaced` integer;
--> statement-breakpoint
-- Read again the files likely to be interlaced (DVD and broadcast rips: MPEG-2, VC-1 and H.264 at
-- 25 or 29.97 fps, up to 1080 lines). Everything else stays unknown, so plays as before.
UPDATE media_files SET probe_state = 'pending' WHERE missing_since IS NULL AND probe_state = 'done' AND id IN (
  SELECT file_id FROM media_streams WHERE type = 'video' AND codec IN ('mpeg2video', 'vc1', 'h264', 'mpeg4', 'mpeg1video')
    AND height <= 1088 AND fps BETWEEN 24.5 AND 30.5
);
