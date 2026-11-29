-- Black bars baked into the video (letterbox/pillarbox), as fractions of the frame, found
-- from the trickplay thumbnails. Lets the player zoom a 2.39:1 film to fill a 21:9 screen.
ALTER TABLE `media_files` ADD `picture_area` text;
