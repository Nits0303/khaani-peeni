-- Sprint 14A: ingredient categories, name_key dedupe, recipe templates, kitchen outlet fields.
CREATE TABLE `ingredient_categories` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ingredient_categories_name_unique` ON `ingredient_categories` (`name`);
--> statement-breakpoint
INSERT INTO `ingredient_categories` (`name`, `sort_order`) VALUES
	('Universal', 0),
	('Produce', 10),
	('Dairy', 20),
	('Protein', 30),
	('Spices', 40),
	('Sauces & condiments', 50),
	('Dry & grocery', 60),
	('Bakery & café', 70),
	('Beverages', 80),
	('Other', 100);
--> statement-breakpoint
ALTER TABLE `ingredients` ADD `name_key` text;
--> statement-breakpoint
ALTER TABLE `ingredients` ADD `category_id` integer REFERENCES `ingredient_categories`(`id`);
--> statement-breakpoint
UPDATE `ingredients` SET `name_key` = lower(trim(`name`)) WHERE `name_key` IS NULL;
--> statement-breakpoint
UPDATE `ingredients`
SET `name_key` = `name_key` || '#' || CAST(`id` AS TEXT)
WHERE `id` NOT IN (SELECT MIN(`id`) FROM `ingredients` GROUP BY `name_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX `ingredients_name_key_unique` ON `ingredients` (`name_key`);
--> statement-breakpoint
DROP INDEX `ingredients_name_unique`;
--> statement-breakpoint
CREATE TABLE `recipe_templates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recipe_templates_name_unique` ON `recipe_templates` (`name`);
--> statement-breakpoint
CREATE TABLE `recipe_template_lines` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`template_id` integer NOT NULL,
	`ingredient_id` integer NOT NULL,
	`quantity` real NOT NULL,
	CONSTRAINT `recipe_template_lines_template_id_recipe_templates_id_fk` FOREIGN KEY (`template_id`) REFERENCES `recipe_templates`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `recipe_template_lines_ingredient_id_ingredients_id_fk` FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT `recipe_template_lines_quantity_positive` CHECK (`recipe_template_lines`.`quantity` > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recipe_template_lines_template_ingredient_unique` ON `recipe_template_lines` (`template_id`,`ingredient_id`);
--> statement-breakpoint
ALTER TABLE `outlet_config` ADD `kitchen_primary_cuisine` text;
--> statement-breakpoint
ALTER TABLE `outlet_config` ADD `kitchen_secondary_cuisine` text;
--> statement-breakpoint
ALTER TABLE `outlet_config` ADD `kitchen_veg_profile` text DEFAULT 'mixed';
--> statement-breakpoint
ALTER TABLE `outlet_config` ADD `kitchen_concept_flags` text;
--> statement-breakpoint
ALTER TABLE `outlet_config` ADD `kitchen_starter_packs_applied_at` text;
