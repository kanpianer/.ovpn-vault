ALTER TABLE `nodes` ADD `region` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `nodes` ADD `city` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `nodes` ADD `geo_ip` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `nodes` ADD `geo_at` integer;
