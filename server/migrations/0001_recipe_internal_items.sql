PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `recipe_ingredients_new` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`variant_id` integer NOT NULL,
	`ingredient_id` integer,
	`internal_item_id` integer,
	`quantity` real NOT NULL,
	FOREIGN KEY (`variant_id`) REFERENCES `variants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`internal_item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "recipe_ingredients_quantity_positive" CHECK ("quantity" > 0),
	CONSTRAINT "recipe_ingredients_target_xor" CHECK (
		(`ingredient_id` IS NOT NULL AND `internal_item_id` IS NULL) OR
		(`ingredient_id` IS NULL AND `internal_item_id` IS NOT NULL)
	)
);--> statement-breakpoint
INSERT INTO `recipe_ingredients_new` (`id`, `variant_id`, `ingredient_id`, `internal_item_id`, `quantity`)
SELECT `id`, `variant_id`, `ingredient_id`, NULL, `quantity` FROM `recipe_ingredients`;--> statement-breakpoint
DROP TABLE `recipe_ingredients`;--> statement-breakpoint
ALTER TABLE `recipe_ingredients_new` RENAME TO `recipe_ingredients`;--> statement-breakpoint
CREATE UNIQUE INDEX `recipe_ingredients_variant_ingredient_unique` ON `recipe_ingredients` (`variant_id`,`ingredient_id`) WHERE `ingredient_id` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `recipe_ingredients_variant_internal_item_unique` ON `recipe_ingredients` (`variant_id`,`internal_item_id`) WHERE `internal_item_id` IS NOT NULL;--> statement-breakpoint
CREATE TABLE `modifier_ingredients_new` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`modifier_id` integer NOT NULL,
	`ingredient_id` integer,
	`internal_item_id` integer,
	`quantity` real NOT NULL,
	FOREIGN KEY (`modifier_id`) REFERENCES `modifiers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`internal_item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "modifier_ingredients_quantity_positive" CHECK ("quantity" > 0),
	CONSTRAINT "modifier_ingredients_target_xor" CHECK (
		(`ingredient_id` IS NOT NULL AND `internal_item_id` IS NULL) OR
		(`ingredient_id` IS NULL AND `internal_item_id` IS NOT NULL)
	)
);--> statement-breakpoint
INSERT INTO `modifier_ingredients_new` (`id`, `modifier_id`, `ingredient_id`, `internal_item_id`, `quantity`)
SELECT `id`, `modifier_id`, `ingredient_id`, NULL, `quantity` FROM `modifier_ingredients`;--> statement-breakpoint
DROP TABLE `modifier_ingredients`;--> statement-breakpoint
ALTER TABLE `modifier_ingredients_new` RENAME TO `modifier_ingredients`;--> statement-breakpoint
CREATE UNIQUE INDEX `modifier_ingredients_modifier_ingredient_unique` ON `modifier_ingredients` (`modifier_id`,`ingredient_id`) WHERE `ingredient_id` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `modifier_ingredients_modifier_internal_item_unique` ON `modifier_ingredients` (`modifier_id`,`internal_item_id`) WHERE `internal_item_id` IS NOT NULL;--> statement-breakpoint
PRAGMA foreign_keys=ON;
