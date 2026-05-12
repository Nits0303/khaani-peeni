-- Sprint 21B Patch 2: per-floor saved Konva viewport (nullable = auto fit on load).
-- Note: numbered 0015 in this repo (0008 is already customers_known_names).
ALTER TABLE `floors` ADD `saved_zoom` real;--> statement-breakpoint
ALTER TABLE `floors` ADD `saved_pan_x` real;--> statement-breakpoint
ALTER TABLE `floors` ADD `saved_pan_y` real;
