-- Resource usage every 10 seconds for Settings → Server → Usage (kept 7 days).
CREATE TABLE `usage_samples` (
	`t` integer PRIMARY KEY NOT NULL,
	`cpu_sys` real,
	`cpu_opex` real,
	`mem_sys` integer,
	`mem_opex` integer,
	`net_in_sys` real,
	`net_out_sys` real,
	`net_in_opex` real,
	`net_out_opex` real,
	`gpu_sys` real,
	`gpu_opex` real
);
