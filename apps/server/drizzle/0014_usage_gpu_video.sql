-- Usage: GPU as the video encoder and decoder (what transcoding uses), not overall 3D load.
ALTER TABLE `usage_samples` DROP COLUMN `gpu_sys`;--> statement-breakpoint
ALTER TABLE `usage_samples` DROP COLUMN `gpu_opex`;--> statement-breakpoint
ALTER TABLE `usage_samples` ADD `gpu_enc_sys` real;--> statement-breakpoint
ALTER TABLE `usage_samples` ADD `gpu_enc_opex` real;--> statement-breakpoint
ALTER TABLE `usage_samples` ADD `gpu_dec_sys` real;--> statement-breakpoint
ALTER TABLE `usage_samples` ADD `gpu_dec_opex` real;
