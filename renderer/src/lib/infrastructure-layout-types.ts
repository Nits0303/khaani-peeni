export type TableCanvasStatus = "available" | "occupied" | "billing" | "merged" | "locked";

export type LayoutTable = {
  id: number;
  section_id: number;
  name: string;
  canvas_x: number;
  canvas_y: number;
  canvas_width: number;
  canvas_height: number;
  shape: string;
  seat_count: number;
  is_active: boolean;
  canvas_status: TableCanvasStatus;
  merge: { merge_id: number; anchor_table_id: number; table_ids: number[] } | null;
};

export type LayoutBanquet = {
  id: number;
  section_id: number;
  name: string;
  capacity: number;
  canvas_x: number;
  canvas_y: number;
  canvas_width: number;
  canvas_height: number;
  is_active: boolean;
  status: string;
  active_booking: {
    id: number;
    status: string;
    start_time: string;
    end_time: string;
    customer_name: string;
  } | null;
};

export type LayoutSection = {
  id: number;
  floor_id: number;
  name: string;
  canvas_x: number;
  canvas_y: number;
  canvas_width: number;
  canvas_height: number;
  color: string | null;
  sort_order: number;
  is_active: boolean;
  tables: LayoutTable[];
  banquets: LayoutBanquet[];
};

export type LayoutFloor = {
  id: number;
  name: string;
  /** Branch default floor — always `Main Floor`; name cannot be changed via API. */
  is_default?: boolean;
  sort_order: number;
  is_active: boolean;
  saved_zoom?: number | null;
  saved_pan_x?: number | null;
  saved_pan_y?: number | null;
  sections: LayoutSection[];
};

export type InfrastructureLayoutResponse = {
  floors: LayoutFloor[];
  layout_edit: {
    online: boolean;
    active_orders_count: number;
    can_save_layout: boolean;
  };
};

/**
 * Sprint 25 + 26 — table canvas colour priority:
 *   Occupied (pink-red) > Billing Pending (amber) > Reserved (lavender, applied as
 *   reservation overlay in the canvas component) > Merged (soft violet) > Available
 *   (teal-green). "locked" represents inactive tables and is grey.
 */
const TABLE_FILL: Record<TableCanvasStatus, string> = {
  available: "#B2DFCF",
  occupied: "#F4B8B8",
  billing: "#F9E0A0",
  merged: "#C8B8E8",
  locked: "#DCDCDC",
};

const CHAIR_STROKE: Record<TableCanvasStatus, string> = {
  available: "#5A9A7A",
  occupied: "#C05050",
  billing: "#B07020",
  merged: "#7A60A8",
  locked: "#888888",
};

export const tableFillForStatus = (s: TableCanvasStatus): string => TABLE_FILL[s] ?? TABLE_FILL.available;
export const chairColorForStatus = (s: TableCanvasStatus): string => CHAIR_STROKE[s] ?? CHAIR_STROKE.available;
