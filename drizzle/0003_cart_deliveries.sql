CREATE TABLE `cart_deliveries` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`action` text NOT NULL,
	`registered_community` text NOT NULL,
	`site_address` text NOT NULL,
	`rpc_number` text NOT NULL,
	`recorded_at` text NOT NULL,
	`recorded_by` text NOT NULL,
	`photo_storage_key` text NOT NULL,
	`photo_name` text NOT NULL,
	`photo_type` text NOT NULL,
	`photo_size` integer NOT NULL,
	`request_hash` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cart_deliveries_id_unique` ON `cart_deliveries` (`id`);