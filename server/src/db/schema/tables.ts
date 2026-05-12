import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const restaurantTables = sqliteTable(
  "restaurant_tables",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    name: text("name").notNull(),
    seats: integer("seats").notNull().default(4),
    isActive: integer("is_active").notNull().default(1),
    floorId: integer("floor_id"),
    sectionId: integer("section_id"),
    canvasX: real("canvas_x").notNull().default(100),
    canvasY: real("canvas_y").notNull().default(100),
    shape: text("shape").notNull().default("square"),
    canvasWidth: real("canvas_width").notNull().default(120),
    canvasHeight: real("canvas_height").notNull().default(120),
    seatCount: integer("seat_count").notNull().default(4),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxFloorSection: index("idx_tables_floor_section").on(t.floorId, t.sectionId),
  })
);
